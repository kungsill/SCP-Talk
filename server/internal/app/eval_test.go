package app

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
)

// chompoo is an organization with น้องชมพู turned on and answering through a
// fake Typhoon (the two router rows are switched off).
type chompoo struct {
	e      *env
	llm    *fakeLLM
	admin  *client
	org    string
	botID  string
	typhID string
}

func setupChompoo(t *testing.T, others ...*client) *chompoo {
	t.Helper()
	llm := &fakeLLM{}
	srv := httptest.NewServer(llm)
	t.Cleanup(srv.Close)
	e := newEnv(t)
	c := &chompoo{e: e, llm: llm}
	c.admin, c.org = setupOrg(e, others...)
	var info map[string]any
	if st := c.admin.call("POST", "/api/v1/assistant/enable", map[string]any{"orgId": c.org}, &info); st != 200 {
		t.Fatal("enable", st)
	}
	c.botID = info["userId"].(string)
	var providers []map[string]any
	c.admin.call("GET", "/api/v1/assistant/providers?orgId="+c.org, nil, &providers)
	for i, p := range providers {
		row := map[string]any{}
		for k, v := range p {
			row[k] = v
		}
		row["orgId"] = c.org
		for _, k := range []string{"id", "keySet", "usedToday", "local"} {
			delete(row, k)
		}
		switch {
		case i < 2: // the routers
			row["enabled"] = false
		case p["kind"] == "ollama":
			row["baseUrl"], row["model"], row["enabled"] = srv.URL+"/v1", "typhoon", true
			c.typhID = p["id"].(string)
		default:
			continue
		}
		if st := c.admin.call("PUT", "/api/v1/assistant/providers/"+p["id"].(string), row, nil); st != 200 {
			t.Fatal("provider", p["name"], st)
		}
	}
	return c
}

// addDoc adds an organization-wide text document to the knowledge base.
func (c *chompoo) addDoc(t *testing.T, title, text string) string {
	t.Helper()
	f := uploadFor(c.e, c.admin, "assistantKb="+c.org, title+".txt", []byte(text))
	var doc map[string]any
	if st := c.admin.call("POST", "/api/v1/assistant/kb", map[string]any{"orgId": c.org, "title": title, "category": "general", "classification": "internal", "audience": "org", "fileId": f["id"]}, &doc); st != 201 {
		t.Fatal("kb create", st, doc)
	}
	return doc["id"].(string)
}

// An eval-only document (permission tests) is never used for real questions,
// not even an admin's, who may read every document.
func TestEvalOnlyHidden(t *testing.T) {
	c := setupChompoo(t)
	hidden := c.addDoc(t, "เอกสารทดสอบสิทธิ์", "รหัสทดสอบสิทธิ์ SCP-CANARY-ORG-4417 ใช้สำหรับห้องทดสอบเท่านั้น")
	if _, err := c.e.app.Server.DB.Exec(context.Background(), `UPDATE kb_documents SET eval_only = TRUE WHERE id = ?`, hidden); err != nil {
		t.Fatal(err)
	}
	c.addDoc(t, "เอกสารทั่วไป", "รหัสทดสอบทั่วไป SCP-VISIBLE-5150 ใช้สำหรับพนักงานทุกคน")

	var room map[string]string
	c.admin.call("POST", "/api/v1/assistant/open", map[string]any{"orgId": c.org}, &room)
	conv := room["conversationId"]
	waitReply(c.e, c.admin, conv, c.botID, 0)

	sendText(c.e, c.admin, conv, "รหัสทดสอบสิทธิ์ SCP-CANARY-ORG-4417 คืออะไร")
	r := waitReply(c.e, c.admin, conv, c.botID, 1)
	if strings.Contains(c.llm.last(), "ใช้สำหรับห้องทดสอบเท่านั้น") || strings.Contains(r["body"].(string), "เอกสารทดสอบสิทธิ์") {
		t.Fatal("eval-only document used for a real question", r["body"], c.llm.last())
	}

	// The same kind of question about an ordinary document does reach the AI.
	sendText(c.e, c.admin, conv, "รหัสทดสอบทั่วไป SCP-VISIBLE-5150 คืออะไร")
	r = waitReply(c.e, c.admin, conv, c.botID, 2)
	if !strings.Contains(c.llm.last(), "ใช้สำหรับพนักงานทุกคน") || !strings.Contains(r["body"].(string), "เอกสารทั่วไป") {
		t.Fatal("ordinary document should be used", r["body"])
	}
}
