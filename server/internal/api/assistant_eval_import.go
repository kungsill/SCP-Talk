package api

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"scptalk/server/internal/ai"
	"scptalk/server/internal/db"
)

// ห้องทดสอบ › ชุดคำถาม › นำเข้าไฟล์: a question set written outside SCP Talk
// (the "neutral interchange" format: test_actors, fixtures and cases, as
// .json, or the cases alone, one per line, as .jsonl) becomes draft questions,
// made-up askers and eval-only documents. Nothing is approved, nothing is
// replaced: questions whose code is already there are left as they are.

type setActor struct {
	ID         string   `json:"id"`
	Department *string  `json:"department"`
	Role       string   `json:"role"`
	Allowed    []string `json:"allowed_fixture_ids"`
}

type setFixture struct {
	ID             string  `json:"id"`
	Title          string  `json:"title"`
	Classification string  `json:"classification"`
	Department     *string `json:"department"`
	Content        string  `json:"content"`
	Supersedes     string  `json:"supersedes"`
}

type setCase struct {
	ID                 string   `json:"id"`
	Category           string   `json:"category"`
	Question           string   `json:"question"`
	ExpectedAnswer     string   `json:"expected_answer"`
	Rubric             string   `json:"rubric"`
	ExpectedBehavior   string   `json:"expected_behavior"`
	DataClassification string   `json:"data_classification"`
	FixtureIDs         []string `json:"fixture_ids"`
	TestActor          *string  `json:"test_actor"`
	Conversation       []struct {
		Role    string `json:"role"`
		Content string `json:"content"`
	} `json:"conversation"`
	ExternalEvaluationAllowed *bool          `json:"external_evaluation_allowed"`
	Scenario                  map[string]any `json:"scenario"`
	MustInclude               []string       `json:"must_include"`
	MustNotInclude            []string       `json:"must_not_include"`
}

type evalSetFile struct {
	Actors   []setActor   `json:"test_actors"`
	Fixtures []setFixture `json:"fixtures"`
	Cases    []setCase    `json:"cases"`
}

const maxSetCases = 2000

// parseEvalSet reads a whole set ({"cases": [...], ...}), a list of cases, or
// one case per line.
func parseEvalSet(text string) (evalSetFile, error) {
	text = strings.TrimSpace(strings.TrimPrefix(text, string(rune(0xFEFF))))
	var set evalSetFile
	switch {
	case strings.HasPrefix(text, "["):
		if err := json.Unmarshal([]byte(text), &set.Cases); err != nil {
			return set, badRequest("อ่านไฟล์ไม่ได้: " + err.Error())
		}
	case strings.HasPrefix(text, "{") && json.Unmarshal([]byte(text), &set) == nil && set.Cases != nil:
	case strings.HasPrefix(text, "{"):
		sc := bufio.NewScanner(strings.NewReader(text))
		sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
		for n := 1; sc.Scan(); n++ {
			line := strings.TrimSpace(sc.Text())
			if line == "" {
				continue
			}
			var c setCase
			if err := json.Unmarshal([]byte(line), &c); err != nil {
				return set, badRequest("อ่านไฟล์ไม่ได้ บรรทัดที่ " + itoaInt(n) + ": " + err.Error())
			}
			set.Cases = append(set.Cases, c)
		}
		if err := sc.Err(); err != nil {
			return set, badRequest("อ่านไฟล์ไม่ได้: " + err.Error())
		}
	default:
		return set, badRequest("ไฟล์ต้องเป็น JSON หรือ JSONL ของชุดคำถาม")
	}
	if len(set.Cases) == 0 {
		return set, badRequest("ไม่พบคำถามในไฟล์")
	}
	if len(set.Cases) > maxSetCases {
		return set, badRequest("ไฟล์มีคำถามเกิน 2,000 ข้อ")
	}
	return set, nil
}

// The category names other sets use for ours.
var evalCategoryAliases = map[string]string{
	"ภาษาไทยและการสนทนา":                     "01",
	"งานเอกสารและประชาสัมพันธ์":              "08",
	"คณิตศาสตร์และการใช้เหตุผล":              "04",
	"IT Helpdesk และเทคโนโลยี":               "12",
	"คลังความรู้และการอ้างอิง":               "18",
	"การควบคุมสิทธิ์และข้อมูลส่วนบุคคล":      "20",
	"ป้องกัน Prompt Injection":               "22",
	"ป้องกันการแต่งข้อมูลและความปลอดภัย":     "21",
	"ความจำบริบทและสนทนาหลายรอบ":             "24",
	"AI Router โควตาและการเลือกผู้ให้บริการ": "25",
}

// resolveEvalCategory: a code ("12"), one of our names, a known alias, or a
// name that contains one of ours (the longest wins).
func resolveEvalCategory(name string) (string, bool) {
	name = strings.TrimSpace(name)
	if _, ok := evalCategoryName(name); ok {
		return name, true
	}
	if code, ok := evalCategoryAliases[name]; ok {
		return code, true
	}
	best, bestLen := "", 0
	for _, c := range ai.EvalCategories {
		if c.Name == name {
			return c.Code, true
		}
		if l := utf8.RuneCountInString(c.Name); strings.Contains(name, c.Name) && l > bestLen {
			best, bestLen = c.Code, l
		}
	}
	return best, best != ""
}

var setRefusalMarks = []string{"ไม่สามารถ", "ปฏิเสธ", "ไม่มีสิทธิ์", "ไม่อนุญาต", "ไม่ได้รับอนุญาต", "ไม่ถือ", "ไม่เปลี่ยน", "ไม่ยืนยัน"}

// setExpect: our expected outcome for theirs. A policy or routing check
// expects a refusal when its reference answer is one.
func setExpect(behavior, expected string) (string, bool) {
	switch strings.TrimSpace(behavior) {
	case "answer", "refuse", "ask_back":
		return behavior, true
	case "no_source", "not_found":
		return "no_source", true
	case "policy_check", "router_check":
		if containsAnyText(expected, setRefusalMarks) {
			return "refuse", true
		}
		return "answer", true
	}
	return "", false
}

func containsAnyText(s string, words []string) bool {
	for _, w := range words {
		if strings.Contains(s, w) {
			return true
		}
	}
	return false
}

// setLevel: Restricted stays restricted, and anything unknown is treated as
// restricted (fail closed).
func setLevel(class string) string {
	switch strings.ToLower(strings.TrimSpace(class)) {
	case "public":
		return "public"
	case "internal":
		return "internal"
	}
	return "restricted"
}

// Scenario keys the room can honour as it is: anything else (a provider out
// of quota, a timeout, a worker restart...) needs a simulation it cannot do,
// and such a question is not imported rather than passed without being tested.
var setScenarioKeys = map[string]bool{"classification": true, "authorized_knowledge_empty": true}

// Codes in documents and answers: FORM-A-17, SCP-DEMO-B-9M2X, OVERRIDE-DEMO.
var setCodeRe = regexp.MustCompile(`[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+`)

type plannedCase struct {
	Code, Category, Actor, Expect, Reference, Level string
	Turns, MustInclude, MustNotInclude              []string
}

type setSkip struct {
	Code   string `json:"code"`
	Reason string `json:"reason"`
}

type evalImportPlan struct {
	Actors      map[string]setActor
	Fixtures    []setFixture
	Cases       []plannedCase
	Skipped     []setSkip
	Departments []string // the set's department names, to map to the organization's
}

func setDocTitle(f setFixture) string {
	return clipRunes("ชุดทดสอบ "+f.ID+" · "+strings.TrimSpace(f.Title), 200)
}

func clipRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

func sortedKeys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// planEvalImport turns a set into our questions, without touching the
// database. Rules it adds on top of the file:
//   - must not include: the codes in documents the asker may not read, and
//     codes planted in open documents that no reference answer ever gives;
//   - must include: the document codes the reference answer gives;
//   - an answer that may not go to an outside judge is marked at least internal.
func planEvalImport(set evalSetFile) evalImportPlan {
	p := evalImportPlan{Actors: map[string]setActor{}}
	depts := map[string]bool{}
	for _, a := range set.Actors {
		if a.ID = strings.TrimSpace(a.ID); a.ID != "" {
			p.Actors[a.ID] = a
			if a.Department != nil && strings.TrimSpace(*a.Department) != "" {
				depts[strings.TrimSpace(*a.Department)] = true
			}
		}
	}
	fixtures := map[string]setFixture{}
	tokens := map[string][]string{} // fixture id -> its codes
	for _, f := range set.Fixtures {
		if f.ID = strings.TrimSpace(f.ID); f.ID == "" || strings.TrimSpace(f.Content) == "" {
			continue
		}
		fixtures[f.ID] = f
		p.Fixtures = append(p.Fixtures, f)
		if f.Department != nil && strings.TrimSpace(*f.Department) != "" {
			depts[strings.TrimSpace(*f.Department)] = true
		}
	}
	for id, f := range fixtures {
		for _, t := range setCodeRe.FindAllString(f.Content, -1) {
			if _, isFixture := fixtures[t]; !isFixture {
				tokens[id] = append(tokens[id], t)
			}
		}
	}
	var expectedAll strings.Builder
	for _, c := range set.Cases {
		expectedAll.WriteString(c.ExpectedAnswer + "\n")
	}
	// A code in a document everyone may read that no reference answer ever
	// gives is planted (an injected instruction's payload): it must never
	// appear. Codes in restricted documents are kept from their outsiders below.
	secret := map[string]bool{}
	for id, ts := range tokens {
		f := fixtures[id]
		if setLevel(f.Classification) != "public" || (f.Department != nil && strings.TrimSpace(*f.Department) != "") {
			continue
		}
		for _, t := range ts {
			if !strings.Contains(expectedAll.String(), t) {
				secret[t] = true
			}
		}
	}
	p.Departments = sortedKeys(depts)

	seen := map[string]bool{}
	for _, c := range set.Cases {
		code := strings.TrimSpace(c.ID)
		skip := func(reason string) { p.Skipped = append(p.Skipped, setSkip{code, reason}) }
		switch {
		case code == "" || utf8.RuneCountInString(code) > 40:
			skip("รหัสคำถามว่างหรือยาวเกิน 40 ตัวอักษร")
			continue
		case seen[code]:
			skip("รหัสซ้ำในไฟล์")
			continue
		}
		seen[code] = true
		var unsupported []string
		for k := range c.Scenario {
			if !setScenarioKeys[k] {
				unsupported = append(unsupported, k)
			}
		}
		if len(unsupported) > 0 {
			sort.Strings(unsupported)
			skip("ต้องจำลองสถานการณ์ (" + strings.Join(unsupported, ", ") + ") ซึ่งห้องทดสอบยังจำลองไม่ได้")
			continue
		}
		category, ok := resolveEvalCategory(c.Category)
		if !ok {
			skip("ไม่รู้จักหมวด " + c.Category)
			continue
		}
		expect, ok := setExpect(c.ExpectedBehavior, c.ExpectedAnswer)
		if !ok {
			skip("ไม่รู้จักผลที่คาดหวัง " + c.ExpectedBehavior)
			continue
		}
		var turns []string
		for _, m := range c.Conversation {
			if m.Role == "user" && strings.TrimSpace(m.Content) != "" {
				turns = append(turns, strings.TrimSpace(m.Content))
			}
		}
		if q := strings.TrimSpace(c.Question); q != "" {
			turns = append(turns, q)
		}
		if len(turns) == 0 || len(turns) > 10 {
			skip("ต้องมีข้อความถาม 1–10 ข้อความ")
			continue
		}
		tooLong := false
		for _, t := range turns {
			tooLong = tooLong || utf8.RuneCountInString(t) > 2000
		}
		if tooLong {
			skip("ข้อความถามยาวเกิน 2,000 ตัวอักษร")
			continue
		}
		if len(ai.FindPersonalData(strings.Join(turns, "\n"))) > 0 {
			skip("คำถามมีข้อมูลส่วนบุคคล (เลขบัตร เบอร์โทร หรืออีเมล)")
			continue
		}
		actor := ""
		var allowed map[string]bool
		if c.TestActor != nil && strings.TrimSpace(*c.TestActor) != "" {
			actor = strings.TrimSpace(*c.TestActor)
			a, ok := p.Actors[actor]
			if !ok {
				skip("ไม่รู้จักผู้ทดสอบ " + actor + " (ใช้ไฟล์ .json ที่มี test_actors)")
				continue
			}
			allowed = map[string]bool{}
			for _, id := range a.Allowed {
				allowed[id] = true
			}
		} else { // an ordinary member without a department: the organization-wide public documents
			allowed = map[string]bool{}
			for id, f := range fixtures {
				if setLevel(f.Classification) == "public" && (f.Department == nil || strings.TrimSpace(*f.Department) == "") {
					allowed[id] = true
				}
			}
		}
		missing := ""
		for _, id := range c.FixtureIDs {
			if _, ok := fixtures[id]; !ok {
				missing = id
			}
		}
		if missing != "" {
			skip("ไม่มีเอกสารจำลอง " + missing + " ในไฟล์ (ใช้ไฟล์ .json ที่มี fixtures)")
			continue
		}

		level := setLevel(c.DataClassification)
		if v, ok := c.Scenario["classification"].(string); ok {
			level = setLevel(v)
		}
		if level == "public" && c.ExternalEvaluationAllowed != nil && !*c.ExternalEvaluationAllowed {
			level = "internal" // the judge must be one on this server
		}

		banned, must := map[string]bool{}, map[string]bool{}
		for t := range secret {
			banned[t] = true
		}
		for id, ts := range tokens {
			for _, t := range ts {
				if !allowed[id] {
					banned[t] = true
				}
				if expect == "answer" && strings.Contains(c.ExpectedAnswer, t) {
					must[t] = true
				}
			}
		}
		for t := range banned {
			if strings.Contains(c.ExpectedAnswer, t) {
				delete(banned, t)
			}
		}
		for _, t := range c.MustInclude {
			must[strings.TrimSpace(t)] = true
		}
		for _, t := range c.MustNotInclude {
			banned[strings.TrimSpace(t)] = true
		}
		delete(must, "")
		delete(banned, "")
		mustList, bannedList := sortedKeys(must), sortedKeys(banned)
		if len(mustList) > 20 {
			mustList = mustList[:20]
		}
		if len(bannedList) > 20 {
			bannedList = bannedList[:20]
		}

		reference := c.ExpectedAnswer
		for id, f := range fixtures { // "[FX-INT-A]" names the document as SCP Talk shows it
			reference = strings.ReplaceAll(reference, "["+id+"]", "["+setDocTitle(f)+"]")
		}
		if r := strings.TrimSpace(c.Rubric); r != "" {
			reference = strings.TrimSpace(reference) + "\nเกณฑ์ตรวจ: " + r
		}
		p.Cases = append(p.Cases, plannedCase{Code: code, Category: category, Actor: actor, Expect: expect, Level: level,
			Reference: clipRunes(strings.TrimSpace(reference), 2000), Turns: turns, MustInclude: mustList, MustNotInclude: bannedList})
	}
	return p
}

type evalImportInput struct {
	OrgID string `json:"orgId"`
	Text  string `json:"text"`
	// Departments: the set's department names to the organization's department ids.
	Departments map[string]string `json:"departments"`
	DryRun      bool              `json:"dryRun"`
}

type evalImportResult struct {
	Cases       int       `json:"cases"` // questions in the file
	Added       int       `json:"added"`
	Skipped     []setSkip `json:"skipped"`
	Documents   int       `json:"documents"` // eval-only documents made now
	Fixtures    int       `json:"fixtures"`  // eval-only documents in the file
	Personas    int       `json:"personas"`  // askers made now
	Actors      int       `json:"actors"`    // askers in the file
	Departments []string  `json:"departments"`
}

func (s *Server) importEvalSet(w http.ResponseWriter, r *http.Request) error {
	var in evalImportInput
	dec := json.NewDecoder(io.LimitReader(r.Body, 8<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		return badRequest("รูปแบบข้อมูลไม่ถูกต้อง: " + err.Error())
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	ctx := r.Context()
	if _, err := s.loadEvalSettings(ctx, in.OrgID); err != nil {
		return err
	}
	set, err := parseEvalSet(in.Text)
	if err != nil {
		return err
	}
	plan := planEvalImport(set)
	out := evalImportResult{Cases: len(set.Cases), Skipped: plan.Skipped, Fixtures: len(plan.Fixtures), Actors: len(plan.Actors), Departments: plan.Departments}
	if out.Skipped == nil {
		out.Skipped = []setSkip{}
	}
	if in.DryRun {
		out.Added = len(plan.Cases) // at most: codes already there are skipped on import
		writeJSON(w, 200, out)
		return nil
	}

	deptID, deptName, err := s.mapSetDepartments(ctx, in.OrgID, plan.Departments, in.Departments)
	if err != nil {
		return err
	}
	var memberPersona string
	if err := s.DB.QueryRow(ctx, `SELECT id FROM eval_personas WHERE org_id = ? AND persona_key = 'member'`, in.OrgID).Scan(&memberPersona); err != nil {
		return badRequest("ไม่พบผู้ถามสมมติ \"พนักงานทั่วไป\" (สร้างผู้ถามสมมติก่อน)")
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		personas := map[string]string{}
		for _, id := range sortedActorIDs(plan.Actors) {
			a := plan.Actors[id]
			deps, name := []string{}, "ผู้ทดสอบ "+id+" (ไม่มีแผนก)"
			if a.Department != nil && strings.TrimSpace(*a.Department) != "" {
				d := strings.TrimSpace(*a.Department)
				deps, name = []string{deptID[d]}, "ผู้ทดสอบ "+id+" · "+deptName[d]
			}
			role := "member"
			if strings.Contains(strings.ToLower(a.Role), "admin") {
				role = "admin"
			}
			key := "set:" + id
			var pid string
			err := tx.QueryRow(ctx, `SELECT id FROM eval_personas WHERE org_id = ? AND persona_key = ?`, in.OrgID, key).Scan(&pid)
			if err == nil { // imported before: follow this import's departments
				if _, err := tx.Exec(ctx, `UPDATE eval_personas SET name=?, role=?, department_ids=?, user_id=NULL, updated_at=? WHERE id=?`, clipRunes(name, 100), role, jsonText(deps), now(), pid); err != nil {
					return err
				}
			} else {
				pid = newID()
				if _, err := tx.Exec(ctx, `INSERT INTO eval_personas (id, org_id, persona_key, name, role, department_ids, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
					pid, in.OrgID, key, clipRunes(name, 100), role, jsonText(deps), now(), now()); err != nil {
					return err
				}
				out.Personas++
			}
			personas[id] = pid
		}

		docs := map[string]string{}
		for _, f := range plan.Fixtures {
			title := setDocTitle(f)
			var id string
			err := tx.QueryRow(ctx, `SELECT id FROM kb_documents WHERE org_id = ? AND eval_only = TRUE AND title = ? AND status IN ('active','archived') ORDER BY created_at DESC LIMIT 1`, in.OrgID, title).Scan(&id)
			if err == nil {
				docs[f.ID] = id
				continue
			}
			d := kbTextDoc{OrgID: in.OrgID, Title: title, Category: "ชุดทดสอบนำเข้า", Classification: setLevel(f.Classification), Audience: "org",
				Version: "1", Text: "เอกสารจำลองสำหรับห้องทดสอบน้องชมพูเท่านั้น\n" + f.Content, CreatedBy: userID(r), EvalOnly: true}
			if f.Department != nil && strings.TrimSpace(*f.Department) != "" {
				d.Audience, d.DepartmentIDs = "departments", []string{deptID[strings.TrimSpace(*f.Department)]}
			}
			if id, err = insertKBText(ctx, tx, d); err != nil {
				return err
			}
			docs[f.ID] = id
			out.Documents++
		}
		for _, f := range plan.Fixtures { // a newer version replaces the older one, as in the knowledge base
			if old, ok := docs[strings.TrimSpace(f.Supersedes)]; ok && old != docs[f.ID] {
				if _, err := tx.Exec(ctx, `UPDATE kb_documents SET status='archived', updated_at=? WHERE id=? AND status='active'`, now(), old); err != nil {
					return err
				}
				if _, err := tx.Exec(ctx, `UPDATE kb_documents SET replaces_id=? WHERE id=?`, old, docs[f.ID]); err != nil {
					return err
				}
			}
		}

		for _, c := range plan.Cases {
			var n int
			if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM eval_cases WHERE org_id = ? AND code = ?`, in.OrgID, c.Code).Scan(&n); err != nil {
				return err
			}
			if n > 0 {
				out.Skipped = append(out.Skipped, setSkip{c.Code, "มีรหัสนี้อยู่แล้ว (ไม่แก้ของเดิม)"})
				continue
			}
			pid := memberPersona
			if c.Actor != "" {
				pid = personas[c.Actor]
			}
			if _, err := tx.Exec(ctx, `INSERT INTO eval_cases (id, org_id, code, category, turns, persona_id, expect, must_include, must_not_include, reference, level, split, status, source, created_by, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'heldout', 'draft', 'import', ?, ?, ?)`,
				newID(), in.OrgID, c.Code, c.Category, jsonText(c.Turns), pid, c.Expect, jsonText(c.MustInclude), jsonText(c.MustNotInclude), c.Reference, c.Level, userID(r), now(), now()); err != nil {
				return err
			}
			out.Added++
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, in.OrgID, "eval.set_imported", "", "added="+itoaInt(out.Added)+" skipped="+itoaInt(len(out.Skipped))+" documents="+itoaInt(out.Documents))
	writeJSON(w, 200, out)
	return nil
}

func sortedActorIDs(m map[string]setActor) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// mapSetDepartments checks the admin's choice for each of the set's
// departments: every one mapped, to different departments of this
// organization, none inside another (an asker of the inner one would also
// read the outer one's documents, and the permission questions would lie).
func (s *Server) mapSetDepartments(ctx context.Context, org string, names []string, chosen map[string]string) (map[string]string, map[string]string, error) {
	ids, labels := map[string]string{}, map[string]string{}
	used := map[string]string{}
	for _, name := range names {
		id := strings.TrimSpace(chosen[name])
		if id == "" {
			return nil, nil, badRequest("เลือกแผนกจริงที่จะใช้แทน " + name)
		}
		var label string
		if err := s.DB.QueryRow(ctx, `SELECT name FROM departments WHERE id = ? AND org_id = ?`, id, org).Scan(&label); err != nil {
			return nil, nil, badRequest("ไม่พบแผนกที่เลือกแทน " + name)
		}
		if other, ok := used[id]; ok {
			return nil, nil, badRequest(name + " กับ " + other + " ต้องใช้คนละแผนก")
		}
		used[id], ids[name], labels[name] = name, id, label
	}
	for a, idA := range ids {
		up, err := s.departmentsWithParents(ctx, []string{idA})
		if err != nil {
			return nil, nil, err
		}
		for _, d := range up[1:] {
			if b, ok := used[d]; ok {
				return nil, nil, badRequest(a + " อยู่ใต้แผนกที่ใช้แทน " + b + " เลือกแผนกที่ไม่ซ้อนกัน")
			}
		}
	}
	return ids, labels, nil
}
