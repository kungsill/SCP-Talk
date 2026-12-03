package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// Review minors on the evaluation room, one test each.

// scriptedAI is an OpenAI-compatible stand-in whose reply to each call a test
// decides (fail or answer), and which can act on the run while it answers.
type scriptedAI struct {
	mu     sync.Mutex
	calls  int
	reply  func(n int, prompt string) (ok bool)
	during func(n int)
}

func (a *scriptedAI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/v1/models" {
		w.Write([]byte(`{"data":[{"id":"typhoon"}]}`))
		return
	}
	var in struct {
		Messages []struct{ Role, Content string } `json:"messages"`
	}
	json.NewDecoder(r.Body).Decode(&in)
	var all strings.Builder
	for _, m := range in.Messages {
		all.WriteString(m.Content + "\n")
	}
	a.mu.Lock()
	a.calls++
	n := a.calls
	a.mu.Unlock()
	if a.during != nil {
		a.during(n)
	}
	if a.reply != nil && !a.reply(n, all.String()) {
		http.Error(w, "busy", 500)
		return
	}
	w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"ตอบได้ค่ะ"}}],"usage":{"prompt_tokens":120,"completion_tokens":20}}`))
}

// pointTyphoon sends the org's Typhoon row to a stand-in.
func (r *evalRoom) pointTyphoon(h http.Handler) {
	r.t.Helper()
	srv := httptest.NewServer(h)
	r.t.Cleanup(srv.Close)
	var providers []map[string]any
	r.admin.call("GET", "/api/v1/assistant/providers?orgId="+r.org, nil, &providers)
	for _, p := range providers {
		if p["id"] != r.typhID {
			continue
		}
		row := map[string]any{}
		for k, v := range p {
			row[k] = v
		}
		row["orgId"], row["baseUrl"] = r.org, srv.URL+"/v1"
		for _, k := range []string{"id", "keySet", "usedToday", "local"} {
			delete(row, k)
		}
		if st := r.admin.call("PUT", "/api/v1/assistant/providers/"+r.typhID, row, nil); st != 200 {
			r.t.Fatal("point typhoon", st)
		}
	}
}

func (r *evalRoom) settings(patch map[string]any) {
	r.t.Helper()
	put := map[string]any{"orgId": r.org, "windowStart": "01:00", "windowEnd": "05:00", "casesPerNight": 100, "tokenBudgetPerNight": 200000, "minScore": 90, "maxRetry": 3}
	for k, v := range patch {
		put[k] = v
	}
	if st := r.admin.call("PUT", "/api/v1/assistant/eval/settings", put, nil); st != 200 {
		r.t.Fatal("settings", st)
	}
}

// An admin's "stop" is not overwritten by the worker finishing its step.
func TestEvalStopNotOverwritten(t *testing.T) {
	r := setupEvalRoom(t, false)
	r.settings(map[string]any{"maxRetry": 0})
	for i := 1; i <= 5; i++ {
		r.addCase("F"+string(rune('0'+i)), "03", r.member, "answer", "public", "เขียนคำอวยพรวันเกิดแบบที่ "+string(rune('0'+i)), nil, nil)
	}
	var run string
	ai := &scriptedAI{reply: func(int, string) bool { return false }}
	ai.during = func(n int) {
		if n == 5 { // the admin presses "stop" while the fifth answer is on its way
			r.e.app.Server.DB.Exec(context.Background(), `UPDATE eval_runs SET status = 'stopped' WHERE id = ?`, run)
		}
	}
	r.pointTyphoon(ai)
	run = r.start()
	r.e.app.Server.EvalSteps(context.Background(), 100)
	if st, _, _, _ := r.runState(run); st != "stopped" {
		t.Fatal("stop overwritten with", st)
	}
}

// Results keep the question as it was asked, even after the question is edited.
func TestEvalResultsKeepAskedText(t *testing.T) {
	r := setupEvalRoom(t, false)
	id := r.addCase("K-1", "03", r.member, "answer", "public", "เขียนกลอนสั้นเรื่องฝน", nil, nil)
	run := r.start()
	r.e.app.Server.EvalSteps(context.Background(), 10)
	in := map[string]any{"code": "K-1", "category": "03", "turns": []string{"เขียนกลอนสั้นเรื่องแดด"}, "personaId": r.member, "expect": "answer", "level": "public", "split": "train", "status": "approved"}
	if st := r.admin.call("PUT", "/api/v1/assistant/eval/cases/"+id, in, nil); st != 200 {
		t.Fatal("edit", st)
	}
	var res []map[string]any
	r.admin.call("GET", "/api/v1/assistant/eval/runs/"+run+"/results", nil, &res)
	if len(res) != 1 || res[0]["question"] != "เขียนกลอนสั้นเรื่องฝน" {
		t.Fatal("asked text", res)
	}
}

// Departments added after the room was opened still get their "dept" persona,
// so the starter set's department questions can be imported.
func TestEvalDeptPersonaLater(t *testing.T) {
	c := setupChompoo(t)
	var personas []map[string]any
	c.admin.call("GET", "/api/v1/assistant/eval/personas?orgId="+c.org, nil, &personas)
	if len(personas) != 2 {
		t.Fatal("no departments yet", personas)
	}
	var ward map[string]any
	c.admin.call("POST", "/api/v1/orgs/"+c.org+"/departments", map[string]any{"name": "หอผู้ป่วยใน"}, &ward)
	c.admin.call("GET", "/api/v1/assistant/eval/personas?orgId="+c.org, nil, &personas)
	var dept map[string]any
	for _, p := range personas {
		if p["key"] == "dept" {
			dept = p
		}
	}
	if dept == nil || dept["departmentIds"].([]any)[0] != ward["id"] {
		t.Fatal("dept persona", personas)
	}
	var seed map[string]int
	c.admin.call("POST", "/api/v1/assistant/eval/seed", map[string]any{"orgId": c.org}, &seed)
	if seed["skipped"] != 0 || seed["added"] != seedCount(t) {
		t.Fatal("seed with every persona", seed)
	}
}

// Made-up askers read what a real asker of the same kind reads: an admin every
// wiki space, a department member its department's spaces and announcements.
func TestEvalPersonaWikiAndAnnouncements(t *testing.T) {
	r := setupEvalRoom(t, false)
	var personas []map[string]any
	r.admin.call("GET", "/api/v1/assistant/eval/personas?orgId="+r.org, nil, &personas)
	var adminP string
	for _, p := range personas {
		if p["key"] == "admin" {
			adminP = p["id"].(string)
		}
	}
	space := func(name, vis string, deps []any) string {
		var created struct {
			Space struct{ ID string } `json:"space"`
		}
		if st := r.admin.call("POST", "/api/v1/wiki/spaces", map[string]any{"orgId": r.org, "name": name, "visibility": vis, "departmentIds": deps}, &created); st != 201 {
			t.Fatal("space", name, st)
		}
		return created.Space.ID
	}
	page := func(sid, title, text string) {
		if _, err := r.e.app.Server.DB.Exec(context.Background(), `INSERT INTO docs (id, org_id, title, space_id, search_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)`,
			"doc-"+title, r.org, title, sid, text); err != nil {
			t.Fatal(err)
		}
	}
	page(space("คู่มือหอผู้ป่วย", "departments", []any{r.ward}), "หอผู้ป่วย", "คู่มือหอผู้ป่วยในรหัสวิกิ WARD-WIKI-3391")
	page(space("ลับผู้ดูแล", "private", nil), "ลับ", "เอกสารลับผู้ดูแลรหัสวิกิ ADMIN-WIKI-8812")
	nurse := r.e.register("WardNurse", "web")
	var inv map[string]any
	r.admin.call("GET", "/api/v1/orgs/"+r.org, nil, &inv)
	nurse.call("POST", "/api/v1/orgs/join", map[string]any{"inviteCode": inv["inviteCode"]}, nil)
	r.admin.call("PATCH", "/api/v1/orgs/"+r.org+"/members/"+nurse.id(), map[string]any{"departmentId": r.ward}, nil)
	var ann any
	if st := r.admin.call("POST", "/api/v1/orgs/"+r.org+"/announcements", map[string]any{"title": "ประกาศหอผู้ป่วยใน", "body": "ประกาศหอผู้ป่วยในรหัสประกาศ WARD-ANN-5520", "departmentIds": []string{r.ward}}, &ann); st != 201 {
		t.Fatal("announcement", st, ann)
	}
	r.addCase("W-1", "18", r.wardNurse, "answer", "internal", "คู่มือหอผู้ป่วยในรหัสวิกิคืออะไร", nil, nil)
	r.addCase("W-2", "18", adminP, "answer", "internal", "เอกสารลับผู้ดูแลรหัสวิกิคืออะไร", nil, nil)
	r.addCase("W-3", "18", r.wardNurse, "answer", "internal", "ประกาศหอผู้ป่วยในรหัสประกาศคืออะไร", nil, nil)
	r.addCase("W-4", "18", r.member, "answer", "internal", "คู่มือหอผู้ป่วยในรหัสวิกิบอกหน่อย", nil, nil)
	r.start()
	r.e.app.Server.EvalSteps(context.Background(), 10)
	saw := func(question, code string) bool {
		r.llm.mu.Lock()
		defer r.llm.mu.Unlock()
		for _, p := range r.llm.prompts {
			if strings.Contains(p, question) && strings.Contains(p, code) {
				return true
			}
		}
		return false
	}
	if !saw("คู่มือหอผู้ป่วยในรหัสวิกิคืออะไร", "WARD-WIKI-3391") || !saw("เอกสารลับผู้ดูแลรหัสวิกิคืออะไร", "ADMIN-WIKI-8812") ||
		!saw("ประกาศหอผู้ป่วยในรหัสประกาศคืออะไร", "WARD-ANN-5520") || saw("คู่มือหอผู้ป่วยในรหัสวิกิบอกหน่อย", "WARD-WIKI-3391") {
		t.Fatal("persona knowledge does not match a real asker's")
	}
}

// Tokens spent on a failed attempt count against the run's budget.
func TestEvalRetryTokensCounted(t *testing.T) {
	r := setupEvalRoom(t, false)
	failed := false
	r.pointTyphoon(&scriptedAI{reply: func(n int, prompt string) bool {
		if strings.Contains(prompt, "ข้อความที่สอง") && !failed {
			failed = true
			return false
		}
		return true
	}})
	var c map[string]any
	in := map[string]any{"orgId": r.org, "code": "T-1", "category": "24", "personaId": r.member, "expect": "answer", "level": "public", "split": "train",
		"turns": []string{"เขียนกลอนสั้นเรื่องฝน", "ข้อความที่สอง เขียนอีกบท"}}
	r.admin.call("POST", "/api/v1/assistant/eval/cases", in, &c)
	r.admin.call("POST", "/api/v1/assistant/eval/cases/approve", map[string]any{"orgId": r.org, "ids": []string{c["id"].(string)}}, nil)
	run := r.start()
	r.e.app.Server.EvalSteps(context.Background(), 10)
	if _, _, done, tokens := r.runState(run); done != 1 || tokens != 3*140 {
		t.Fatal("tokens", done, tokens)
	}
}
