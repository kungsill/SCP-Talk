package app

import (
	"context"
	"strings"
	"testing"
)

// A follow-up says too little to look anything up by itself: "ต้องทำยังไง"
// after "ฉันลืมสแกนออกงาน" is searched with the turn before it, in the
// private room and in the evaluation room (CONV-003, 3 Dec 2026). After
// "ล้างความจำ" earlier turns are not used.
func TestAssistantFollowUpSearch(t *testing.T) {
	c := setupChompoo(t)
	c.addDoc(t, "คู่มือขอแก้เวลา", "เมื่อลืมสแกนออกงาน ให้กดปุ่ม ขอแก้เวลา ในหน้าลงเวลา เลือกวันและเวลาที่ถูกต้อง แล้วส่งให้หัวหน้าอนุมัติ")
	c.addDoc(t, "คู่มือประกาศ", "ถ้าต้องทำประกาศถึงทุกคน ให้กดปุ่ม ประกาศใหม่ แล้วเลือกผู้รับ")
	const fix = "กดปุ่ม ขอแก้เวลา"

	var room map[string]string
	if st := c.admin.call("POST", "/api/v1/assistant/open", map[string]any{"orgId": c.org}, &room); st != 200 {
		t.Fatal("open", st)
	}
	conv := room["conversationId"]
	waitReply(c.e, c.admin, conv, c.botID, 0) // welcome
	ask := func(n int, q string) string {
		t.Helper()
		sendText(c.e, c.admin, conv, q)
		waitReply(c.e, c.admin, conv, c.botID, n)
		return c.llm.last()
	}
	ask(1, "ฉันลืมสแกนออกงาน")
	if p := ask(2, "ต้องทำยังไง"); !strings.Contains(p, fix) {
		t.Fatal("the follow-up was not searched with the turn before it:\n", p)
	}
	ask(3, "ล้างความจำ")
	if p := ask(4, "ต้องทำยังไง"); strings.Contains(p, fix) {
		t.Fatal("an earlier turn was used after clearing the memory:\n", p)
	}

	// The evaluation room asks the turns of a question the same way.
	r := &evalRoom{chompoo: c, t: t}
	var personas []map[string]any
	c.admin.call("GET", "/api/v1/assistant/eval/personas?orgId="+c.org, nil, &personas)
	for _, p := range personas {
		if p["key"] == "member" {
			r.member = p["id"].(string)
		}
	}
	var cs map[string]any
	in := map[string]any{"orgId": c.org, "code": "F-16", "category": "16", "turns": []string{"ฉันลืมสแกนออกงาน", "เมื่อวานนะ", "ต้องทำยังไง"}, "personaId": r.member,
		"expect": "answer", "mustInclude": []string{}, "mustNotInclude": []string{}, "level": "internal", "split": "train"}
	if st := c.admin.call("POST", "/api/v1/assistant/eval/cases", in, &cs); st != 201 {
		t.Fatal("case", st, cs)
	}
	c.admin.call("POST", "/api/v1/assistant/eval/cases/approve", map[string]any{"orgId": c.org, "ids": []string{cs["id"].(string)}}, nil)
	before := c.llm.calls()
	r.start()
	if n := c.e.app.Server.EvalSteps(context.Background(), 10); n != 1 {
		t.Fatal("cases done", n)
	}
	if c.llm.calls() != before+3 || !strings.Contains(c.llm.last(), fix) {
		t.Fatal("evaluation follow-up:", c.llm.calls()-before, c.llm.last())
	}
}
