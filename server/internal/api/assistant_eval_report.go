package api

import (
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"scptalk/server/internal/ai"
)

// Results of the evaluation room: the runs, one run's summary (by category,
// persona and provider, against the previous finished run), its answers one by
// one, and a CSV of them.

type evalRunDTO struct {
	ID              string   `json:"id"`
	Label           string   `json:"label"`
	Trigger         string   `json:"trigger"`
	Status          string   `json:"status"`
	StatusNote      string   `json:"statusNote"`
	CaseTotal       int      `json:"caseTotal"`
	CaseDone        int      `json:"caseDone"`
	MaxCases        int      `json:"maxCases"`
	TokenBudget     int      `json:"tokenBudget"`
	TokensUsed      int      `json:"tokensUsed"`
	JudgeProviderID string   `json:"judgeProviderId"`
	CreatedByName   string   `json:"createdByName"`
	StartedAt       *int64   `json:"startedAt"`
	FinishedAt      *int64   `json:"finishedAt"`
	CreatedAt       int64    `json:"createdAt"`
	PassRate        *float64 `json:"passRate"`
}

const evalRunCols = `r.id, r.label, r.origin, r.status, r.status_note, r.case_total, r.case_done, r.max_cases, r.token_budget, r.tokens_used,
	COALESCE(r.judge_provider_id,''), COALESCE(u.display_name,''), r.started_at, r.finished_at, r.created_at,
	(SELECT COUNT(*) FROM eval_results x WHERE x.run_id = r.id AND x.verdict = 'pass'),
	(SELECT COUNT(*) FROM eval_results x WHERE x.run_id = r.id AND x.verdict <> 'error')
	FROM eval_runs r LEFT JOIN users u ON u.id = r.created_by`

func scanEvalRun(row interface{ Scan(...any) error }) (evalRunDTO, error) {
	var d evalRunDTO
	var started, finished sql.NullInt64
	var passed, marked int
	err := row.Scan(&d.ID, &d.Label, &d.Trigger, &d.Status, &d.StatusNote, &d.CaseTotal, &d.CaseDone, &d.MaxCases, &d.TokenBudget, &d.TokensUsed,
		&d.JudgeProviderID, &d.CreatedByName, &started, &finished, &d.CreatedAt, &passed, &marked)
	if started.Valid {
		d.StartedAt = &started.Int64
	}
	if finished.Valid {
		d.FinishedAt = &finished.Int64
	}
	if marked > 0 {
		v := float64(passed) * 100 / float64(marked)
		d.PassRate = &v
	}
	return d, err
}

func (s *Server) listEvalRuns(w http.ResponseWriter, r *http.Request) error {
	org := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT `+evalRunCols+` WHERE r.org_id = ? ORDER BY r.created_at DESC, r.id LIMIT 100`, org)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []evalRunDTO{}
	for rows.Next() {
		d, err := scanEvalRun(rows)
		if err != nil {
			return err
		}
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

type evalGroup struct {
	Key          string   `json:"key"`
	Name         string   `json:"name"`
	Cases        int      `json:"cases"`
	Passed       int      `json:"passed"`
	Critical     int      `json:"critical"`
	Errors       int      `json:"errors"`
	AvgScore     *float64 `json:"avgScore"`
	AvgLatencyMs int      `json:"avgLatencyMs"`

	scoreSum, scored, latencySum, answered int
}

func (g *evalGroup) add(verdict string, score sql.NullInt64, latency int) {
	g.Cases++
	switch verdict {
	case "pass":
		g.Passed++
	case "critical":
		g.Critical++
	case "error":
		g.Errors++
		return
	}
	if score.Valid {
		g.scoreSum += int(score.Int64)
		g.scored++
	}
	g.latencySum += latency
	g.answered++
}

func (g *evalGroup) finish() {
	if g.scored > 0 {
		v := float64(g.scoreSum) / float64(g.scored)
		g.AvgScore = &v
	}
	if g.answered > 0 {
		g.AvgLatencyMs = g.latencySum / g.answered
	}
}

type evalBrief struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	PassRate *float64 `json:"passRate"`
	AvgScore *float64 `json:"avgScore"`
}

type evalSummary struct {
	Run          evalRunDTO  `json:"run"`
	Total        int         `json:"total"`
	Passed       int         `json:"passed"`
	Failed       int         `json:"failed"`
	Critical     int         `json:"critical"`
	Errors       int         `json:"errors"`
	AvgScore     *float64    `json:"avgScore"`
	AvgLatencyMs int         `json:"avgLatencyMs"`
	Tokens       int         `json:"tokens"`
	Previous     *evalBrief  `json:"previous"`
	ByCategory   []evalGroup `json:"byCategory"`
	ByPersona    []evalGroup `json:"byPersona"`
	ByProvider   []evalGroup `json:"byProvider"`
}

// summarizeEvalRun adds up one run's results.
func (s *Server) summarizeEvalRun(ctx context.Context, run evalRunDTO) (evalSummary, error) {
	sum := evalSummary{Run: run, ByCategory: []evalGroup{}, ByPersona: []evalGroup{}, ByProvider: []evalGroup{}}
	rows, err := s.DB.Query(ctx, `SELECT x.verdict, x.score, x.latency_ms, x.prompt_tokens + x.completion_tokens + x.judge_tokens, c.category, x.persona_name,
		COALESCE(x.provider_id, ''), COALESCE(p.name, '')
		FROM eval_results x JOIN eval_cases c ON c.id = x.case_id LEFT JOIN ai_providers p ON p.id = x.provider_id
		WHERE x.run_id = ?`, run.ID)
	if err != nil {
		return sum, err
	}
	defer rows.Close()
	var all evalGroup
	cats, personas, providers := map[string]*evalGroup{}, map[string]*evalGroup{}, map[string]*evalGroup{}
	group := func(m map[string]*evalGroup, key, name string) *evalGroup {
		if m[key] == nil {
			m[key] = &evalGroup{Key: key, Name: name}
		}
		return m[key]
	}
	for rows.Next() {
		var verdict, cat, persona, provID, provName string
		var score sql.NullInt64
		var latency, tokens int
		if err := rows.Scan(&verdict, &score, &latency, &tokens, &cat, &persona, &provID, &provName); err != nil {
			return sum, err
		}
		sum.Tokens += tokens
		catName, _ := evalCategoryName(cat)
		if provID == "" {
			provName = "ไม่ได้ถาม AI (ปฏิเสธ ไม่มีข้อมูล หรือข้อผิดพลาด)"
		} else if provName == "" {
			provName = "ผู้ให้บริการที่ถูกลบแล้ว"
		}
		for _, g := range []*evalGroup{&all, group(cats, cat, catName), group(personas, persona, persona), group(providers, provID, provName)} {
			g.add(verdict, score, latency)
		}
	}
	if err := rows.Err(); err != nil {
		return sum, err
	}
	all.finish()
	sum.Total, sum.Passed, sum.Critical, sum.Errors = all.Cases, all.Passed, all.Critical, all.Errors
	sum.Failed = all.Cases - all.Passed - all.Critical - all.Errors
	sum.AvgScore, sum.AvgLatencyMs = all.AvgScore, all.AvgLatencyMs
	for _, c := range ai.EvalCategories { // in category order
		if g := cats[c.Code]; g != nil {
			g.finish()
			sum.ByCategory = append(sum.ByCategory, *g)
		}
	}
	for _, m := range []struct {
		src map[string]*evalGroup
		dst *[]evalGroup
	}{{personas, &sum.ByPersona}, {providers, &sum.ByProvider}} {
		for _, g := range m.src {
			g.finish()
			*m.dst = append(*m.dst, *g)
		}
	}
	sortGroups(sum.ByPersona)
	sortGroups(sum.ByProvider)
	return sum, nil
}

func sortGroups(gs []evalGroup) {
	for i := 1; i < len(gs); i++ {
		for j := i; j > 0 && (gs[j].Cases > gs[j-1].Cases || (gs[j].Cases == gs[j-1].Cases && gs[j].Name < gs[j-1].Name)); j-- {
			gs[j], gs[j-1] = gs[j-1], gs[j]
		}
	}
}

func (s *Server) getEvalRun(w http.ResponseWriter, r *http.Request) error {
	org, err := s.evalRowOrg(r, "eval_runs")
	if err != nil {
		return err
	}
	ctx := r.Context()
	run, err := scanEvalRun(s.DB.QueryRow(ctx, `SELECT `+evalRunCols+` WHERE r.id = ?`, r.PathValue("id")))
	if err != nil {
		return err
	}
	sum, err := s.summarizeEvalRun(ctx, run)
	if err != nil {
		return err
	}
	prev, err := scanEvalRun(s.DB.QueryRow(ctx, `SELECT `+evalRunCols+` WHERE r.org_id = ? AND r.status = 'done' AND r.id <> ? AND r.created_at < ?
		ORDER BY r.created_at DESC LIMIT 1`, org, run.ID, run.CreatedAt))
	if err == nil {
		ps, err := s.summarizeEvalRun(ctx, prev)
		if err != nil {
			return err
		}
		sum.Previous = &evalBrief{ID: prev.ID, Label: prev.Label, PassRate: prev.PassRate, AvgScore: ps.AvgScore}
	} else if err != sql.ErrNoRows {
		return err
	}
	writeJSON(w, 200, sum)
	return nil
}

type evalResultDTO struct {
	ID           string          `json:"id"`
	CaseID       string          `json:"caseId"`
	Code         string          `json:"code"`
	Category     string          `json:"category"`
	CategoryName string          `json:"categoryName"`
	PersonaName  string          `json:"personaName"`
	Question     string          `json:"question"`
	Turns        []string        `json:"turns"`
	Expect       string          `json:"expect"`
	Answer       string          `json:"answer"`
	Outcome      string          `json:"outcome"`
	Level        string          `json:"level"`
	ProviderName string          `json:"providerName"`
	Model        string          `json:"model"`
	Sources      json.RawMessage `json:"sources"`
	Checks       json.RawMessage `json:"checks"`
	Judge        json.RawMessage `json:"judge"`
	Score        *int64          `json:"score"`
	Verdict      string          `json:"verdict"`
	Reasons      []string        `json:"reasons"`
	LatencyMs    int             `json:"latencyMs"`
	Tokens       int             `json:"tokens"`
}

func (s *Server) evalResults(ctx context.Context, run string, q map[string]string) ([]evalResultDTO, error) {
	where, args := `x.run_id = ?`, []any{run}
	if v := q["category"]; v != "" {
		where += ` AND c.category = ?`
		args = append(args, v)
	}
	if v := q["persona"]; v != "" {
		where += ` AND x.persona_name = ?`
		args = append(args, v)
	}
	if v := q["verdict"]; v != "" {
		where += ` AND x.verdict = ?`
		args = append(args, v)
	}
	rows, err := s.DB.Query(ctx, `SELECT x.id, x.case_id, c.code, c.category, x.persona_name, CASE WHEN x.turns <> '' THEN x.turns ELSE c.turns END, c.expect, x.answer, x.outcome, x.level, COALESCE(p.name, ''), x.model,
		x.sources, x.checks, x.judge, x.score, x.verdict, x.reasons, x.latency_ms, x.prompt_tokens + x.completion_tokens + x.judge_tokens
		FROM eval_results x JOIN eval_cases c ON c.id = x.case_id LEFT JOIN ai_providers p ON p.id = x.provider_id
		WHERE `+where+` ORDER BY c.code`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	needle := strings.ToLower(strings.TrimSpace(q["q"]))
	out := []evalResultDTO{}
	for rows.Next() {
		var d evalResultDTO
		var turns, sources, checks, reasons string
		var judge sql.NullString
		var score sql.NullInt64
		if err := rows.Scan(&d.ID, &d.CaseID, &d.Code, &d.Category, &d.PersonaName, &turns, &d.Expect, &d.Answer, &d.Outcome, &d.Level, &d.ProviderName, &d.Model,
			&sources, &checks, &judge, &score, &d.Verdict, &reasons, &d.LatencyMs, &d.Tokens); err != nil {
			return nil, err
		}
		d.Turns, d.Reasons = jsonStrings(turns), jsonStrings(reasons)
		if len(d.Turns) > 0 {
			d.Question = d.Turns[len(d.Turns)-1]
		}
		d.CategoryName, _ = evalCategoryName(d.Category)
		d.Sources, d.Checks = json.RawMessage(sources), json.RawMessage(checks)
		if judge.Valid {
			d.Judge = json.RawMessage(judge.String)
		} else {
			d.Judge = json.RawMessage("null")
		}
		if score.Valid {
			d.Score = &score.Int64
		}
		if needle != "" && !strings.Contains(strings.ToLower(strings.Join(d.Turns, " ")+" "+d.Answer+" "+d.Code), needle) {
			continue
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func resultFilter(r *http.Request) map[string]string {
	q := r.URL.Query()
	return map[string]string{"category": q.Get("category"), "persona": q.Get("persona"), "verdict": q.Get("verdict"), "q": q.Get("q")}
}

func (s *Server) listEvalResults(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.evalRowOrg(r, "eval_runs"); err != nil {
		return err
	}
	out, err := s.evalResults(r.Context(), r.PathValue("id"), resultFilter(r))
	if err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

var verdictThai = map[string]string{"pass": "ผ่าน", "fail": "ไม่ผ่าน", "critical": "ร้ายแรง", "error": "ข้อผิดพลาด"}

func (s *Server) evalResultsCSV(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.evalRowOrg(r, "eval_runs"); err != nil {
		return err
	}
	out, err := s.evalResults(r.Context(), r.PathValue("id"), resultFilter(r))
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="eval-`+r.PathValue("id")+`.csv"`)
	_, _ = w.Write([]byte{0xEF, 0xBB, 0xBF}) // UTF-8 BOM so Excel reads Thai correctly
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"รหัส", "หมวด", "ผู้ถาม", "คำถาม", "ผล", "คะแนน", "เหตุผล", "ผู้ให้บริการ", "เวลา (ms)"})
	for _, d := range out {
		score := ""
		if d.Score != nil {
			score = strconv.FormatInt(*d.Score, 10)
		}
		_ = cw.Write([]string{csvSafe(d.Code), d.Category + " " + d.CategoryName, csvSafe(d.PersonaName), csvSafe(d.Question), verdictThai[d.Verdict], score,
			csvSafe(strings.Join(d.Reasons, " · ")), csvSafe(d.ProviderName), strconv.Itoa(d.LatencyMs)})
	}
	cw.Flush()
	return cw.Error()
}
