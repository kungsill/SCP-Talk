package app

import (
	"context"
	"strings"
	"testing"
)

// In the private room a follow-up is sent with the asker's earlier turns, and
// knowledge an earlier answer used keeps the conversation at its level (read
// back from the usage log); "ล้างความจำ" starts afresh.
func TestAssistantFollowUpContext(t *testing.T) {
	c := setupChompoo(t)
	var room map[string]string
	if st := c.admin.call("POST", "/api/v1/assistant/open", map[string]any{"orgId": c.org}, &room); st != 200 {
		t.Fatal("open", st)
	}
	conv := room["conversationId"]
	waitReply(c.e, c.admin, conv, c.botID, 0)
	level := func() (out []string) {
		rows, _ := c.e.app.Server.DB.Query(context.Background(), `SELECT level FROM ai_usage WHERE user_id = ? AND place = 'direct' ORDER BY created_at, rowid`, c.admin.id())
		defer rows.Close()
		for rows.Next() {
			var l string
			rows.Scan(&l)
			out = append(out, l)
		}
		return
	}

	c.addDoc(t, "ประกาศย้ายห้องประชุม", "ห้องประชุมใหญ่ย้ายไปชั้น 5 อาคารอำนวยการ ตั้งแต่เดือนมกราคม")
	sendText(c.e, c.admin, conv, "ห้องประชุมใหญ่ย้ายไปชั้นไหน")
	waitReply(c.e, c.admin, conv, c.botID, 1)
	sendText(c.e, c.admin, conv, "แล้วเริ่มเมื่อไหร่ล่ะ")
	waitReply(c.e, c.admin, conv, c.botID, 2)
	if p := c.llm.last(); !strings.Contains(p, "<ข้อความก่อนหน้า>") || !strings.Contains(p, "ห้องประชุมใหญ่ย้ายไปชั้นไหน") {
		t.Fatal("earlier turn not sent with the follow-up", p)
	}
	if got := level(); len(got) != 2 || got[0] != "internal" || got[1] != "internal" {
		t.Fatal("the follow-up should stay internal", got)
	}

	sendText(c.e, c.admin, conv, "ล้างความจำ")
	waitReply(c.e, c.admin, conv, c.botID, 3)
	sendText(c.e, c.admin, conv, "เขียนกลอนสั้นเรื่องฝน")
	waitReply(c.e, c.admin, conv, c.botID, 4)
	if p := c.llm.last(); strings.Contains(p, "<ข้อความก่อนหน้า>") {
		t.Fatal("context kept after clearing the memory", p)
	}
	if got := level(); len(got) != 3 || got[2] != "public" {
		t.Fatal("after clearing the memory a public question is public again", got)
	}
}
