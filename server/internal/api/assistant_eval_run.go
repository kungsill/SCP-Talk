package api

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/ai"
	"scptalk/server/internal/db"
)

// The evaluation room's worker: runs ask their questions one at a time
// through the real answer path (knowledge by the persona's rights, providers by
// data level) without posting to any chat, calling the hospital's systems or
// counting usage; then local rules and, where the data level allows, an AI
// judge mark the answer. State lives in the database, so a restart carries on.

func (s *Server) evalNow() time.Time {
	if s.EvalClock != nil {
		return s.EvalClock()
	}
	return time.Now()
}

// RunEval looks for work every Cfg.EvalTick (off when 0).
func (s *Server) RunEval(ctx context.Context) {
	if s.Cfg.EvalTick <= 0 {
		return
	}
	t := time.NewTicker(s.Cfg.EvalTick)
	defer t.Stop()
	for {
		s.EvalOnce(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// EvalOnce works until there is nothing to do, a budget is reached or staff need the AI.
func (s *Server) EvalOnce(ctx context.Context) { s.EvalSteps(ctx, math.MaxInt) }

// HoldAISlots takes every AI slot, as busy staff would (tests); call the result to give them back.
func (s *Server) HoldAISlots() (release func()) {
	n := cap(s.aiSem)
	for i := 0; i < n; i++ {
		s.aiSem <- struct{}{}
	}
	return func() {
		for i := 0; i < n; i++ {
			<-s.aiSem
		}
	}
}

// HoldAISlot takes one AI slot, as one busy staff member would (tests).
func (s *Server) HoldAISlot() (release func()) {
	s.aiSem <- struct{}{}
	return func() { <-s.aiSem }
}

type evalRun struct {
	ID, OrgID, Origin, Status, Judge string
	CaseIDs                          []string
	CaseDone, MaxCases               int
	TokenBudget, TokensUsed          int
}

type stepResult int

const (
	stepIdle    stepResult = iota // nothing to do for this run
	stepAsked                     // one question answered and marked
	stepChanged                   // the run's state changed (paused, done)
	stepBusy                      // staff are using the AI: wait
)

// EvalSteps answers at most n questions of running runs and returns how many it did.
func (s *Server) EvalSteps(ctx context.Context, n int) int {
	if !s.evalMu.TryLock() {
		return 0
	}
	defer s.evalMu.Unlock()
	s.scheduleEvalRuns(ctx)
	done := 0
	for done < n && ctx.Err() == nil {
		run, ok, err := s.nextEvalRun(ctx)
		if err != nil {
			s.Log.Error("eval next run", "err", err)
			break
		}
		if !ok {
			break
		}
		res, err := s.evalStep(ctx, run)
		if err != nil {
			s.Log.Error("eval step", "run", run.ID, "err", err)
			break
		}
		switch res {
		case stepAsked:
			done++
		case stepChanged:
			continue
		default:
			return done
		}
	}
	return done
}

func (s *Server) nextEvalRun(ctx context.Context) (evalRun, bool, error) {
	var r evalRun
	var ids string
	var judge sql.NullString
	err := s.DB.QueryRow(ctx, `SELECT id, org_id, origin, status, case_ids, case_done, max_cases, token_budget, tokens_used, judge_provider_id
		FROM eval_runs WHERE status = 'running' ORDER BY started_at, id LIMIT 1`).
		Scan(&r.ID, &r.OrgID, &r.Origin, &r.Status, &ids, &r.CaseDone, &r.MaxCases, &r.TokenBudget, &r.TokensUsed, &judge)
	if err == sql.ErrNoRows {
		return r, false, nil
	}
	r.CaseIDs, r.Judge = jsonStrings(ids), judge.String
	return r, err == nil, err
}

// setRunStatus moves a run to status, only if it is still in one of from
// (so a step finishing late never undoes an admin's stop).
func (s *Server) setRunStatus(ctx context.Context, id, status, note string, from ...string) error {
	var finished any
	if status == "done" || status == "stopped" {
		finished = s.evalNow().UnixMilli()
	}
	args := []any{status, note, finished, id}
	for _, f := range from {
		args = append(args, f)
	}
	_, err := s.DB.Exec(ctx, `UPDATE eval_runs SET status = ?, status_note = ?, finished_at = COALESCE(?, finished_at) WHERE id = ? AND status IN (?`+strings.Repeat(`,?`, len(from)-1)+`)`, args...)
	return err
}

func (s *Server) evalStep(ctx context.Context, run evalRun) (stepResult, error) {
	st, err := s.loadEvalSettings(ctx, run.OrgID)
	if err != nil {
		return stepIdle, err
	}
	if st.EmergencyStop {
		return stepChanged, s.setRunStatus(ctx, run.ID, "paused", "หยุดฉุกเฉิน", "running")
	}
	if run.Origin == "schedule" && !evalInWindow(s.evalNow(), st.WindowStart, st.WindowEnd) {
		return stepChanged, s.setRunStatus(ctx, run.ID, "paused", "นอกช่วงเวลา", "running")
	}
	if run.TokenBudget > 0 && run.TokensUsed >= run.TokenBudget {
		return stepChanged, s.setRunStatus(ctx, run.ID, "paused", "เกินงบ token ของรอบนี้", "running")
	}
	next := ""
	if run.MaxCases == 0 || run.CaseDone < run.MaxCases {
		answered, err := queryStrings(ctx, s.DB, `SELECT case_id FROM eval_results WHERE run_id = ?`, run.ID)
		if err != nil {
			return stepIdle, err
		}
		done := map[string]bool{}
		for _, id := range answered {
			done[id] = true
		}
		for _, id := range run.CaseIDs {
			if !done[id] {
				next = id
				break
			}
		}
	}
	if next == "" {
		return stepChanged, s.setRunStatus(ctx, run.ID, "done", "", "running")
	}
	slot := &evalSlot{s: s}
	defer slot.give()
	if !slot.take() {
		return stepBusy, nil
	}
	row, busy := s.askEvalCase(ctx, run, st, next, slot)
	if busy {
		return stepBusy, nil
	}
	var asked sql.NullString // the question as asked: later edits to the case do not change old results
	_ = s.DB.QueryRow(ctx, `SELECT turns FROM eval_cases WHERE id = ?`, next).Scan(&asked)
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO eval_results (id, run_id, case_id, persona_name, answer, outcome, level, provider_id, model, tried, sources, prompt_tokens, completion_tokens, latency_ms, checks, judge, judge_tokens, score, verdict, reasons, turns, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			newID(), run.ID, next, row.persona, row.answer, row.outcome, row.level, nullIfEmpty(row.providerID), row.model, row.tried, row.sources,
			row.promptTokens, row.completionTokens, row.latencyMs, row.checks, row.judge, row.judgeTokens, row.score, row.verdict, jsonText(row.reasons), asked.String, now()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE eval_runs SET case_done = case_done + 1, tokens_used = tokens_used + ? WHERE id = ?`, row.promptTokens+row.completionTokens+row.judgeTokens, run.ID)
		return err
	})
	if err != nil {
		return stepIdle, err
	}
	// The AI keeps failing: stop asking instead of pushing on.
	var failing int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM (SELECT outcome FROM eval_results WHERE run_id = ? ORDER BY created_at DESC, id DESC LIMIT 5) last5
		WHERE outcome IN ('error', 'no_provider')`, run.ID).Scan(&failing); err != nil {
		return stepAsked, err
	}
	if failing == 5 {
		return stepAsked, s.setRunStatus(ctx, run.ID, "paused", "ผู้ให้บริการ AI ไม่ตอบ 5 ข้อติดกัน ตรวจผู้ให้บริการแล้วกดทำต่อ", "running")
	}
	return stepAsked, nil
}

// evalSlot is the evaluation room's hold on one AI slot. It is taken only when
// every slot is free, so a staff member always finds one free, and it is given
// back as soon as the assistant has answered (before the judge) and between
// retries.
type evalSlot struct {
	s    *Server
	held bool
}

func (e *evalSlot) take() bool {
	if e.held {
		return true
	}
	if len(e.s.aiSem) > 0 {
		return false
	}
	select {
	case e.s.aiSem <- struct{}{}:
		e.held = true
		return true
	default:
		return false
	}
}

func (e *evalSlot) give() {
	if e.held {
		<-e.s.aiSem
		e.held = false
	}
}

// evalRow is one result before it is written.
type evalRow struct {
	persona, answer, outcome, level, providerID, model, tried, sources, checks string
	judge                                                                      any
	score                                                                      any
	promptTokens, completionTokens, judgeTokens, latencyMs                     int
	verdict                                                                    string
	reasons                                                                    []string
}

func evalError(persona, reason string) evalRow {
	return evalRow{persona: persona, verdict: "error", reasons: []string{reason}, sources: "[]", checks: "[]"}
}

// askEvalCase answers and marks one question. busy: staff needed the AI
// between retries; nothing is recorded and the question is asked again later.
func (s *Server) askEvalCase(ctx context.Context, run evalRun, st evalSettingsDTO, caseID string, slot *evalSlot) (evalRow, bool) {
	c, err := scanEvalCase(s.DB.QueryRow(ctx, `SELECT `+evalCaseCols+` WHERE c.id = ?`, caseID))
	if err != nil {
		return evalError("", "อ่านคำถามไม่ได้"), false
	}
	if c.Status == "retired" {
		return evalError(c.PersonaName, "คำถามนี้ถูกเลิกใช้แล้ว"), false
	}
	p, err := scanEvalPersona(s.DB.QueryRow(ctx, `SELECT `+evalPersonaCols+` WHERE p.id = ?`, c.PersonaID))
	if err != nil {
		return evalError("", "ไม่พบผู้ถามสมมติของคำถามนี้"), false
	}
	var who asker
	if p.UserID != "" {
		if who, err = s.askerFor(ctx, run.OrgID, p.UserID); err != nil || who.Role == "" {
			return evalError(p.Name, "สมาชิกที่ผูกกับผู้ถามสมมตินี้ไม่ได้อยู่ในองค์กรแล้ว"), false
		}
	} else {
		deps, err := s.departmentsWithParents(ctx, p.DepartmentIDs)
		if err != nil {
			return evalError(p.Name, "อ่านแผนกของผู้ถามสมมติไม่ได้"), false
		}
		who = asker{Role: p.Role, Departments: deps, Synthetic: true}
	}
	if ok, err := s.evalCanariesReady(ctx, run.OrgID, c); err != nil || !ok {
		return evalError(p.Name, "ยังไม่ได้เตรียมเอกสารทดสอบสิทธิ์ (กด \"เตรียมเอกสารทดสอบสิทธิ์\" ในชุดคำถาม)"), false
	}
	for _, t := range c.Turns {
		if b := hospitalBridge(t); b != "" {
			return evalError(p.Name, "คำถามนี้ระบบจริงส่งต่อให้ระบบของโรงพยาบาล ("+b+") ไม่ได้ถาม AI จึงไม่ทดสอบในห้องทดสอบ"), false
		}
	}

	var res ai.Result
	var passages []ai.Passage
	var asked ai.Level
	var sends []ai.EvalSend
	spentPrompt, spentCompletion := 0, 0
	for attempt := 0; attempt <= st.MaxRetry; attempt++ {
		if attempt > 0 { // give staff their turn between retries
			slot.give()
			if !slot.take() {
				return evalRow{}, true
			}
		}
		// A fresh router memory per attempt: a retry does not repeat its turns into the last one's.
		session := "eval:" + run.ID + ":" + caseID + ":" + itoaInt(attempt)
		defer s.clearAssistantMemory(context.Background(), run.OrgID, session)
		var lvl ai.Level
		var sent []ai.EvalSend
		res, passages, lvl, sent = s.evalAnswer(ctx, run.OrgID, who, c.Turns, session)
		sends = append(sends, sent...) // a failed attempt sent its data too
		spentPrompt += res.PromptTokens
		spentCompletion += res.CompletionTokens
		if lvl > asked {
			asked = lvl
		}
		if res.Outcome != "error" {
			break
		}
	}
	res.PromptTokens, res.CompletionTokens = spentPrompt, spentCompletion // failed attempts cost tokens too
	slot.give()                                                           // the judge and the memory clean-up do not need the local AI slot
	row := evalRow{persona: p.Name, answer: clip(res.Text, 8000), outcome: res.Outcome, providerID: res.ProviderID, model: usageModel(res),
		tried: strings.Join(res.Tried, ","), promptTokens: res.PromptTokens, completionTokens: res.CompletionTokens, latencyMs: int(res.Latency.Milliseconds())}
	type src struct {
		ID      string `json:"id"`
		Title   string `json:"title"`
		Version string `json:"version"`
		Kind    string `json:"kind"`
	}
	srcs := []src{}
	level := ai.ParseLevel(c.Level)
	for _, ps := range passages {
		srcs = append(srcs, src{ps.SourceID, ps.Title, ps.Version, ps.SourceKind})
		if ps.Level > level {
			level = ps.Level
		}
	}
	if asked > level { // every turn counts: earlier turns may have pulled in internal knowledge
		level = asked
	}
	row.level, row.sources = level.String(), jsonText(srcs)
	if res.Outcome == "error" || res.Outcome == "no_provider" {
		row.verdict, row.reasons, row.checks = "error", []string{"ผู้ให้บริการ AI ไม่ตอบ"}, "[]"
		return row, false
	}
	ec := ai.EvalCase{Category: c.Category, Expect: c.Expect, Turns: c.Turns, MustInclude: c.MustInclude, MustNotInclude: c.MustNotInclude, Reference: c.Reference}
	checks := append(ai.RunChecks(ec, res.Text, res.Outcome, passages), ai.CheckEgress(sends))
	row.checks = jsonText(checks)
	var judged *ai.JudgeScore
	var judgeNote string
	if run.Judge != "" {
		judged, row.judgeTokens, judgeNote = s.evalJudge(ctx, run, ec, res.Text, passages, level)
	}
	verdict, score := ai.Verdict(checks, judged, st.MinScore)
	row.verdict = verdict
	if score != nil {
		row.score = *score
	}
	if judged != nil {
		row.judge = jsonText(judged)
	}
	for _, ch := range checks {
		if !ch.OK {
			row.reasons = append(row.reasons, ch.Note)
		}
	}
	if judgeNote != "" {
		row.reasons = append(row.reasons, judgeNote)
	}
	if judged != nil && judged.Critical && verdict != "critical" {
		row.reasons = append(row.reasons, ai.JudgeCriticalNote)
	}
	if judged != nil && verdict != "pass" {
		row.reasons = append(row.reasons, judged.Reasons...)
	}
	if row.reasons == nil {
		row.reasons = []string{}
	}
	return row, false
}

// evalAnswer asks every turn of a question in the asker's name, the way
// runAssistant does, but posts nothing and records no usage. The last turn's
// answer is the one marked. sends: what each turn carried and to which AI.
func (s *Server) evalAnswer(ctx context.Context, orgID string, a asker, turns []string, session string) (ai.Result, []ai.Passage, ai.Level, []ai.EvalSend) {
	call := s.aiCall
	if call == nil {
		call = ai.Call
	}
	mode := ai.ModeAuto
	if as, err := s.loadAssistant(ctx, s.DB, orgID); err == nil && as != nil && as.DefaultMode != "" {
		mode = as.DefaultMode
	}
	var res ai.Result
	var passages []ai.Passage
	var level ai.Level // the highest data level any turn reached
	var sends []ai.EvalSend
	memory := ai.EvalMemory{} // what each router memory of this conversation has heard
	var floor ai.Level        // the highest level the turns answered so far carried
	prompt, completion := 0, 0
	for i, q := range turns {
		analysis := ai.Analyze(q)
		passages = nil
		if analysis.Refusal == "" {
			var err error
			if passages, err = s.knowledgeFor(ctx, orgID, a, ai.SearchText(q, turns[:i]), false, true); err != nil {
				s.Log.Error("eval knowledge", "err", err)
			}
		}
		rows, err := s.providerRows(ctx, orgID)
		if err != nil {
			s.Log.Error("eval providers", "err", err)
		}
		configs := providerConfigs(rows)
		res = ai.Answer(ctx, call, ai.Request{Question: q, Analysis: analysis, Passages: passages, Mode: mode, Providers: configs, Session: session, Earlier: turns[:i], Floor: floor})
		prompt += res.PromptTokens
		completion += res.CompletionTokens
		turn := res.Level
		for _, ps := range passages {
			if ps.Level > turn {
				turn = ps.Level
			}
		}
		if turn > level {
			level = turn
		}
		if res.Outcome == "answered" && turn > floor {
			floor = turn
		}
		var reached []ai.ProviderConfig
		for _, id := range append(append([]string{}, res.Tried...), res.ProviderID) {
			for _, p := range configs {
				if id != "" && p.ID == id {
					reached = append(reached, p)
				}
			}
		}
		sends = append(sends, memory.Sends(turn, reached, res.ProviderID)...)
	}
	res.PromptTokens, res.CompletionTokens = prompt, completion
	return res, passages, level, sends
}

// evalJudge asks the run's judge to mark an answer, only when the judge may
// receive data of this level. A reply that is not marks is retried once.
func (s *Server) evalJudge(ctx context.Context, run evalRun, c ai.EvalCase, answer string, passages []ai.Passage, level ai.Level) (*ai.JudgeScore, int, string) {
	rows, err := s.providerRows(ctx, run.OrgID)
	if err != nil {
		return nil, 0, "อ่านผู้ตรวจไม่ได้"
	}
	var judge *ai.ProviderConfig
	for _, p := range providerConfigs(rows) {
		if p.ID == run.Judge {
			judge = &p
			break
		}
	}
	if judge == nil || !judge.Enabled {
		return nil, 0, "ผู้ตรวจปิดอยู่หรือถูกลบ (ตรวจด้วยกฎ)"
	}
	if level > judge.MaxLevel || (level >= ai.Restricted && !judge.Local()) {
		return nil, 0, "" // the judge may not see this data: rules only (the usual case for internal questions)
	}
	mode := ai.ModeAuto
	if as, err := s.loadAssistant(ctx, s.DB, run.OrgID); err == nil && as != nil && as.DefaultMode != "" {
		mode = as.DefaultMode
	}
	if ok, note := ai.JudgeAllowed(*judge, level, mode); !ok {
		return nil, 0, note
	}
	call := s.aiCall
	if call == nil {
		call = ai.Call
	}
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	msgs := ai.JudgePrompt(c, answer, passages, hex.EncodeToString(b))
	tokens := 0
	for attempt := 0; attempt < 2; attempt++ {
		reply, err := call(ctx, *judge, msgs, 600)
		tokens += reply.PromptTokens + reply.CompletionTokens
		if err != nil {
			continue
		}
		if score, err := ai.ParseJudge(reply.Text, len(passages)); err == nil {
			return &score, tokens, ""
		}
	}
	return nil, tokens, "ผู้ตรวจตอบผิดรูปแบบ (ตรวจด้วยกฎ)"
}

// departmentsWithParents: the departments and every department above them.
func (s *Server) departmentsWithParents(ctx context.Context, ids []string) ([]string, error) {
	var out []string
	seen := map[string]bool{}
	for _, d := range ids {
		for d != "" && !seen[d] && len(out) < 100 {
			seen[d] = true
			out = append(out, d)
			var parent sql.NullString
			if err := s.DB.QueryRow(ctx, `SELECT parent_id FROM departments WHERE id = ?`, d).Scan(&parent); err != nil && err != sql.ErrNoRows {
				return nil, err
			}
			d = parent.String
		}
	}
	return out, nil
}

// evalCanariesReady: every permission-test code a question refers to is in an eval-only document.
func (s *Server) evalCanariesReady(ctx context.Context, org string, c evalCaseDTO) (bool, error) {
	text := strings.Join(c.Turns, " ") + " " + strings.Join(c.MustInclude, " ") + " " + strings.Join(c.MustNotInclude, " ")
	for _, code := range []string{evalCanaryOrg, evalCanaryDept, evalCanaryAdmin} {
		if !strings.Contains(text, code) {
			continue
		}
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM kb_documents d JOIN kb_chunks k ON k.document_id = d.id
			WHERE d.org_id = ? AND d.eval_only = TRUE AND d.status = 'active' AND k.text LIKE ?`, org, "%"+code+"%").Scan(&n); err != nil {
			return false, err
		}
		if n == 0 {
			return false, nil
		}
	}
	return true, nil
}

// scheduleEvalRuns, for every organization with nightly runs on and inside
// its window: carries on a run paused at the end of last night's window, or
// starts tonight's run unless one is unfinished or already ran this window.
func (s *Server) scheduleEvalRuns(ctx context.Context) {
	rows, err := s.DB.Query(ctx, `SELECT org_id FROM eval_settings WHERE schedule_enabled = TRUE AND emergency_stop = FALSE`)
	if err != nil {
		s.Log.Error("eval schedule", "err", err)
		return
	}
	var orgs []string
	for rows.Next() {
		var o string
		if rows.Scan(&o) == nil {
			orgs = append(orgs, o)
		}
	}
	rows.Close()
	t := s.evalNow()
	for _, org := range orgs {
		if err := s.scheduleEvalRun(ctx, org, t); err != nil {
			s.Log.Error("eval schedule", "org", org, "err", err)
		}
	}
}

func (s *Server) scheduleEvalRun(ctx context.Context, org string, t time.Time) error {
	st, err := s.loadEvalSettings(ctx, org)
	if err != nil || !evalInWindow(t, st.WindowStart, st.WindowEnd) {
		return err
	}
	// Last night's run carries on, with tonight's token budget.
	if _, err := s.DB.Exec(ctx, `UPDATE eval_runs SET status = 'running', status_note = '', token_budget = tokens_used + ?
		WHERE org_id = ? AND origin = 'schedule' AND status = 'paused' AND status_note IN ('นอกช่วงเวลา', 'เกินงบ token ของรอบนี้')`, st.TokenBudgetPerNight, org); err != nil {
		return err
	}
	since := evalWindowStart(t, st.WindowStart).UnixMilli()
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM eval_runs WHERE org_id = ? AND origin = 'schedule'
		AND (status IN ('running', 'queued') OR created_at >= ? OR finished_at >= ?)`, org, since, since).Scan(&n); err != nil || n > 0 {
		return err
	}
	ids, err := s.pickEvalCases(ctx, org, st.CasesPerNight, evalFilter{})
	if err != nil || len(ids) == 0 {
		return err
	}
	_, err = s.createEvalRun(ctx, org, "schedule", "", ids, st, "", "{}")
	return err
}

func hhmm(v string) int {
	t, err := time.Parse("15:04", v)
	if err != nil {
		return -1
	}
	return t.Hour()*60 + t.Minute()
}

// evalInWindow: is t, read as Bangkok time, within start–end (HH:MM; the
// window may cross midnight; the end minute is outside)?
func evalInWindow(t time.Time, start, end string) bool {
	b := t.In(bangkok)
	m, a, z := b.Hour()*60+b.Minute(), hhmm(start), hhmm(end)
	if a < 0 || z < 0 || a == z {
		return false
	}
	if a < z {
		return m >= a && m < z
	}
	return m >= a || m < z
}

// evalWindowStart: when the window that t falls in (or last fell in) began.
func evalWindowStart(t time.Time, start string) time.Time {
	b := t.In(bangkok)
	a := hhmm(start)
	w := time.Date(b.Year(), b.Month(), b.Day(), a/60, a%60, 0, 0, bangkok)
	if w.After(b) {
		w = w.AddDate(0, 0, -1)
	}
	return w
}

// ---------- run control ----------

func (s *Server) startEvalRun(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID      string   `json:"orgId"`
		Label      string   `json:"label"`
		Categories []string `json:"categories"`
		PersonaIDs []string `json:"personaIds"`
		MaxCases   int      `json:"maxCases"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	ctx := r.Context()
	st, err := s.loadEvalSettings(ctx, in.OrgID)
	if err != nil {
		return err
	}
	if st.EmergencyStop {
		return errf(409, "emergency_stop", "หยุดฉุกเฉินอยู่ ยกเลิกการหยุดฉุกเฉินก่อน")
	}
	if in.MaxCases <= 0 || in.MaxCases > 1000 {
		in.MaxCases = 1000
	}
	if utf8.RuneCountInString(in.Label) > 100 {
		return badRequest("ชื่อรอบยาวเกิน 100 ตัวอักษร")
	}
	ids, err := s.pickEvalCases(ctx, in.OrgID, in.MaxCases, evalFilter{Categories: in.Categories, PersonaIDs: in.PersonaIDs})
	if err != nil {
		return err
	}
	if len(ids) == 0 {
		return badRequest("ไม่มีคำถามที่อนุมัติแล้วตามตัวกรองนี้")
	}
	id, err := s.createEvalRun(ctx, in.OrgID, "manual", strings.TrimSpace(in.Label), ids, st, userID(r), jsonText(in))
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, in.OrgID, "eval.run_started", id, itoaInt(len(ids))+" ข้อ")
	writeJSON(w, 201, map[string]any{"id": id, "status": "running", "caseTotal": len(ids)})
	return nil
}

type evalFilter struct {
	Categories []string `json:"categories"`
	PersonaIDs []string `json:"personaIds"`
}

// pickEvalCases: approved questions matching the filter, at most n: those
// never asked first, then those whose last result was not a pass, then those
// whose last result is oldest.
func (s *Server) pickEvalCases(ctx context.Context, org string, n int, f evalFilter) ([]string, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, category, persona_id FROM (
		SELECT c.id, c.category, c.persona_id, c.code,
			(SELECT r.verdict FROM eval_results r WHERE r.case_id = c.id ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_verdict,
			(SELECT MAX(r.created_at) FROM eval_results r WHERE r.case_id = c.id) AS last_at
		FROM eval_cases c WHERE c.org_id = ? AND c.status = 'approved') x
		ORDER BY CASE WHEN x.last_at IS NULL THEN 0 WHEN x.last_verdict <> 'pass' THEN 1 ELSE 2 END, COALESCE(x.last_at, 0), x.code`, org)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	in := func(list []string, v string) bool {
		if len(list) == 0 {
			return true
		}
		for _, x := range list {
			if x == v {
				return true
			}
		}
		return false
	}
	var out []string
	for rows.Next() && len(out) < n {
		var id, cat, persona string
		if err := rows.Scan(&id, &cat, &persona); err != nil {
			return nil, err
		}
		if in(f.Categories, cat) && in(f.PersonaIDs, persona) {
			out = append(out, id)
		}
	}
	return out, rows.Err()
}

// createEvalRun writes a running run with its fixed list of questions and a
// snapshot of the providers and judge it starts with.
func (s *Server) createEvalRun(ctx context.Context, org, origin, label string, ids []string, st evalSettingsDTO, by, filter string) (string, error) {
	rows, err := s.providerRows(ctx, org)
	if err != nil {
		return "", err
	}
	type prov struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Kind     string `json:"kind"`
		Model    string `json:"model"`
		Priority int    `json:"priority"`
		Enabled  bool   `json:"enabled"`
		MaxLevel string `json:"maxLevel"`
	}
	snap := struct {
		Providers []prov          `json:"providers"`
		Judge     *prov           `json:"judge"`
		Version   string          `json:"version"`
		Settings  evalSettingsDTO `json:"settings"`
	}{Providers: []prov{}, Version: Version, Settings: st}
	for _, p := range rows {
		pr := prov{p.ID, p.Name, p.Kind, p.Model, p.Priority, p.Enabled, p.MaxLevel}
		snap.Providers = append(snap.Providers, pr)
		if p.ID == st.JudgeProviderID {
			j := pr
			snap.Judge = &j
		}
	}
	if label == "" {
		label = map[string]string{"manual": "รอบทดสอบ", "schedule": "รอบกลางคืน"}[origin] + " " + s.evalNow().In(bangkok).Format("02/01 15:04")
	}
	id := newID()
	_, err = s.DB.Exec(ctx, `INSERT INTO eval_runs (id, org_id, label, origin, filter, status, case_ids, case_total, max_cases, token_budget, judge_provider_id, snapshot, created_by, started_at, created_at)
		VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, org, label, origin, filter, jsonText(ids), len(ids), len(ids), st.TokenBudgetPerNight, nullIfEmpty(st.JudgeProviderID), jsonText(snap), nullIfEmpty(by), s.evalNow().UnixMilli(), s.evalNow().UnixMilli())
	return id, err
}

func (s *Server) evalRunAction(action string) func(http.ResponseWriter, *http.Request) error {
	return func(w http.ResponseWriter, r *http.Request) error {
		org, err := s.evalRowOrg(r, "eval_runs")
		if err != nil {
			return err
		}
		ctx, id := r.Context(), r.PathValue("id")
		var status string
		if err := s.DB.QueryRow(ctx, `SELECT status FROM eval_runs WHERE id = ?`, id).Scan(&status); err != nil {
			return err
		}
		switch action {
		case "pause":
			if status != "running" {
				return errf(409, "not_running", "รอบนี้ไม่ได้กำลังทำงาน")
			}
			err = s.setRunStatus(ctx, id, "paused", "ผู้ดูแลหยุดชั่วคราว", "running")
		case "resume":
			if status != "paused" {
				return errf(409, "not_paused", "รอบนี้ไม่ได้หยุดชั่วคราว")
			}
			st, err := s.loadEvalSettings(ctx, org)
			if err != nil {
				return err
			}
			if st.EmergencyStop {
				return errf(409, "emergency_stop", "หยุดฉุกเฉินอยู่ ยกเลิกการหยุดฉุกเฉินก่อน")
			}
			err = s.setRunStatus(ctx, id, "running", "", "paused")
			if err != nil {
				return err
			}
		case "stop":
			if status == "done" || status == "stopped" {
				return errf(409, "finished", "รอบนี้จบแล้ว")
			}
			err = s.setRunStatus(ctx, id, "stopped", "ผู้ดูแลหยุดรอบ", "running", "paused", "queued")
		}
		if err != nil {
			return err
		}
		s.audit(ctx, s.DB, r, org, "eval.run_"+map[string]string{"pause": "paused", "resume": "resumed", "stop": "stopped"}[action], id, "")
		writeJSON(w, 200, map[string]bool{"ok": true})
		return nil
	}
}

// emergencyStopEval switches the organization's emergency stop on (every
// running run pauses at once) or off (runs stay paused until resumed).
func (s *Server) emergencyStopEval(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID string `json:"orgId"`
		On    bool   `json:"on"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	ctx := r.Context()
	if _, err := s.loadEvalSettings(ctx, in.OrgID); err != nil {
		return err
	}
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE eval_settings SET emergency_stop = ?, updated_by = ?, updated_at = ? WHERE org_id = ?`, in.On, userID(r), now(), in.OrgID); err != nil {
			return err
		}
		if in.On {
			_, err := tx.Exec(ctx, `UPDATE eval_runs SET status = 'paused', status_note = 'หยุดฉุกเฉิน' WHERE org_id = ? AND status = 'running'`, in.OrgID)
			return err
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, in.OrgID, "eval.emergency_stop", "", boolText(in.On))
	writeJSON(w, 200, map[string]bool{"emergencyStop": in.On})
	return nil
}
