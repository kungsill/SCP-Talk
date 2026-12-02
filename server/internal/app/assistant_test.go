package app

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeLLM is an OpenAI-compatible service standing in for Typhoon.
type fakeLLM struct {
	mu      sync.Mutex
	prompts []string
	down    bool
}

func (f *fakeLLM) calls() int { f.mu.Lock(); defer f.mu.Unlock(); return len(f.prompts) }
func (f *fakeLLM) last() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.prompts) == 0 {
		return ""
	}
	return f.prompts[len(f.prompts)-1]
}

func (f *fakeLLM) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/v1/models" {
		w.Write([]byte(`{"data":[{"id":"typhoon"}]}`))
		return
	}
	var in struct {
		Messages []struct{ Role, Content string } `json:"messages"`
	}
	json.NewDecoder(r.Body).Decode(&in)
	f.mu.Lock()
	var all strings.Builder
	for _, m := range in.Messages {
		all.WriteString(m.Content + "\n")
	}
	f.prompts = append(f.prompts, all.String())
	down := f.down
	f.mu.Unlock()
	if down {
		http.Error(w, "busy", 500)
		return
	}
	w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"<think>ignored</think>ยื่นใบลาล่วงหน้า 3 วันทำการค่ะ [1]"}}],"usage":{"prompt_tokens":120,"completion_tokens":20}}`))
}

func uploadFor(e *env, c *client, query, name string, content []byte) map[string]any {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write(content)
	mw.Close()
	req, _ := http.NewRequest("POST", e.url+"/api/v1/files?"+query, &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	if resp.StatusCode >= 300 {
		e.t.Fatalf("upload %s: %d %v", name, resp.StatusCode, out)
	}
	return out
}

// waitReply waits for น้องชมพู's next message in a conversation after `after` messages.
func waitReply(e *env, c *client, conv, botID string, after int) map[string]any {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var msgs []map[string]any
		c.call("GET", "/api/v1/conversations/"+conv+"/messages?limit=200", nil, &msgs)
		n := 0
		for _, m := range msgs {
			if m["senderId"] == botID {
				n++
				if n > after {
					return m
				}
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	e.t.Fatal("no reply from the assistant")
	return nil
}

func docx(text ...string) []byte {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("word/document.xml")
	var body strings.Builder
	for _, t := range text {
		body.WriteString(`<w:p><w:r><w:t>` + t + `</w:t></w:r></w:p>`)
	}
	w.Write([]byte(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` + body.String() + `</w:body></w:document>`))
	zw.Close()
	return buf.Bytes()
}

func TestNongChompoo(t *testing.T) {
	llm := &fakeLLM{}
	srv := httptest.NewServer(llm)
	defer srv.Close()
	e := newEnv(t)
	nurse := e.register("Nurse", "web")
	clerk := e.register("Clerk", "web")
	admin, org := setupOrg(e, nurse, clerk)

	var ward, office map[string]any
	admin.call("POST", "/api/v1/orgs/"+org+"/departments", map[string]any{"name": "งานการพยาบาล"}, &ward)
	admin.call("POST", "/api/v1/orgs/"+org+"/departments", map[string]any{"name": "งานธุรการ"}, &office)
	admin.call("PATCH", "/api/v1/orgs/"+org+"/members/"+nurse.id(), map[string]any{"departmentId": ward["id"]}, nil)
	admin.call("PATCH", "/api/v1/orgs/"+org+"/members/"+clerk.id(), map[string]any{"departmentId": office["id"]}, nil)

	// Off until an admin turns it on; members cannot.
	var info map[string]any
	nurse.call("GET", "/api/v1/assistant?orgId="+org, nil, &info)
	if info["enabled"] != false {
		t.Fatal("assistant should start off", info)
	}
	if st := nurse.call("POST", "/api/v1/assistant/enable", map[string]any{"orgId": org}, nil); st != 403 {
		t.Fatal("member enabled the assistant", st)
	}
	if st := admin.call("POST", "/api/v1/assistant/enable", map[string]any{"orgId": org}, &info); st != 200 || info["enabled"] != true {
		t.Fatal("enable", st, info)
	}
	botID := info["userId"].(string)
	// น้องชมพู has its own picture, which members of the organization can see.
	if st, body, h := nurse.raw("GET", "/api/v1/users/"+botID+"/avatar", "", nil); st != 200 || h.Get("Content-Type") != "image/webp" || len(body) < 1000 {
		t.Fatal("assistant picture", st, h.Get("Content-Type"), len(body))
	}

	// Default providers: Typhoon local (internal), KKU outside (public, off without a key), Copilot stand-in off.
	var providers []map[string]any
	admin.call("GET", "/api/v1/assistant/providers?orgId="+org, nil, &providers)
	// The router (KKU Cloud + web search, and its own Typhoon) comes first; the
	// direct services stay behind it as fallback.
	if len(providers) != 7 || providers[0]["kind"] != "router" || providers[0]["local"] != false || providers[0]["maxLevel"] != "public" ||
		providers[1]["kind"] != "router" || providers[1]["local"] != true || providers[1]["maxLevel"] != "internal" {
		t.Fatal("default providers", providers)
	}
	// This test talks to a fake Typhoon: switch the router rows off (and check a bad router mode is refused).
	for _, p := range providers[:2] {
		row := map[string]any{}
		for k, v := range p {
			row[k] = v
		}
		row["orgId"], row["enabled"] = org, false
		for _, k := range []string{"id", "keySet", "usedToday", "local"} {
			delete(row, k)
		}
		if st := admin.call("PUT", "/api/v1/assistant/providers/"+p["id"].(string), row, nil); st != 200 {
			t.Fatal("switch router off", st)
		}
		row["model"] = "search"
		if st := admin.call("PUT", "/api/v1/assistant/providers/"+p["id"].(string), row, nil); st != 400 {
			t.Fatal("router row with a bad mode accepted", st)
		}
	}
	providers = providers[2:]
	if providers[0]["kind"] != "ollama" || providers[0]["local"] != true || providers[0]["maxLevel"] != "internal" {
		t.Fatal("direct Typhoon fallback", providers)
	}
	for _, p := range providers {
		if strings.HasPrefix(p["name"].(string), "KKU") && p["maxLevel"] != "public" {
			t.Fatal("outside AI must default to public data only", p)
		}
		if p["kind"] == "copilot" && p["enabled"] != false {
			t.Fatal("copilot stand-in must be off", p)
		}
	}
	typhoon := providers[0]
	typhoon["orgId"], typhoon["baseUrl"], typhoon["model"] = org, srv.URL+"/v1", "typhoon"
	pid := typhoon["id"].(string)
	for _, k := range []string{"id", "keySet", "usedToday", "local"} {
		delete(typhoon, k) // read-only fields
	}
	var perr any
	if st := admin.call("PUT", "/api/v1/assistant/providers/"+pid, typhoon, &perr); st != 200 {
		t.Fatal("point Typhoon at the fake", st, perr)
	}
	var test map[string]any
	admin.call("POST", "/api/v1/assistant/providers/"+pid+"/test", nil, &test)
	if test["ok"] != true {
		t.Fatal("provider test", test)
	}
	// A key variable may only be one of SCP_AI_KEY_*: never another server secret.
	bad := map[string]any{"orgId": org, "kind": "openai", "name": "x", "baseUrl": "https://evil.example/v1", "model": "m", "keyEnv": "SCP_JWT_SECRET", "maxLevel": "public", "roles": "general"}
	if st := admin.call("POST", "/api/v1/assistant/providers", bad, nil); st != 400 {
		t.Fatal("key variable outside SCP_AI_KEY_* accepted", st)
	}
	bad["kind"], bad["keyEnv"], bad["enabled"] = "copilot", "", true
	if st := admin.call("POST", "/api/v1/assistant/providers", bad, nil); st != 400 {
		t.Fatal("copilot enabled without a licence", st)
	}

	// The nurse's private room.
	var room map[string]string
	if st := nurse.call("POST", "/api/v1/assistant/open", map[string]any{"orgId": org}, &room); st != 200 {
		t.Fatal("open", st)
	}
	conv := room["conversationId"]
	waitReply(e, nurse, conv, botID, 0) // welcome
	var c map[string]any
	nurse.call("GET", "/api/v1/conversations/"+conv, nil, &c)
	if c["assistant"] != true {
		t.Fatal("conversation should say it is the assistant's room", c)
	}
	if st := nurse.call("POST", "/api/v1/conversations/"+conv+"/calls", map[string]any{"kind": "audio"}, nil); st != 400 {
		t.Fatal("calling the assistant", st)
	}

	// A hospital-rule question with nothing in the knowledge base: "not found", no AI call.
	sendText(e, nurse, conv, "ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน")
	r := waitReply(e, nurse, conv, botID, 1)
	if !strings.Contains(r["body"].(string), "ไม่พบข้อมูล") || llm.calls() != 0 {
		t.Fatal("no-source answer", r["body"], llm.calls())
	}

	// HR adds the leave rules (Word file) for the whole organization.
	f := uploadFor(e, admin, "assistantKb="+org, "ระเบียบการลา.docx", docx("ระเบียบการลาพักผ่อนประจำปี", "การลาพักผ่อนให้ยื่นใบลาล่วงหน้าไม่น้อยกว่า 3 วันทำการ ผ่านหัวหน้างาน"))
	var doc map[string]any
	if st := admin.call("POST", "/api/v1/assistant/kb", map[string]any{"orgId": org, "title": "ระเบียบการลา", "category": "hr", "classification": "internal", "audience": "org", "version": "2", "fileId": f["id"]}, &doc); st != 201 || doc["chunks"].(float64) < 1 {
		t.Fatal("kb create", st, doc)
	}
	sendText(e, nurse, conv, "ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน")
	r = waitReply(e, nurse, conv, botID, 2)
	body := r["body"].(string)
	if !strings.Contains(body, "3 วันทำการ") || !strings.Contains(body, "📚 แหล่งข้อมูล\n1. ระเบียบการลา · ฉบับ 2") || strings.Contains(body, "<think>") {
		t.Fatal("answer from the knowledge base", body)
	}
	if !strings.Contains(llm.last(), "ยื่นใบลาล่วงหน้าไม่น้อยกว่า 3 วันทำการ") || !strings.Contains(llm.last(), "<ข้อมูลอ้างอิง>") {
		t.Fatal("the source went into the prompt as data", llm.last())
	}
	if r["replyTo"] == nil {
		t.Fatal("the answer replies to the question")
	}
	// The original file opens for readers.
	if st, _, _ := download(e, clerk, f["id"].(string)); st != 200 {
		t.Fatal("org-wide document file", st)
	}

	// A nursing-only guideline: the nurse finds it, the clerk does not.
	g := uploadFor(e, admin, "assistantKb="+org, "cpg.txt", []byte("แนวทางการพยาบาลผู้ป่วยเบาหวาน ตรวจน้ำตาลปลายนิ้วก่อนอาหารทุกมื้อ"))
	admin.call("POST", "/api/v1/assistant/kb", map[string]any{"orgId": org, "title": "CPG เบาหวาน", "category": "medical", "classification": "internal", "audience": "departments", "departmentIds": []any{ward["id"]}, "fileId": g["id"]}, nil)
	sendText(e, nurse, conv, "แนวทางการพยาบาลผู้ป่วยเบาหวาน ตรวจน้ำตาลปลายนิ้วเมื่อไร")
	r = waitReply(e, nurse, conv, botID, 3)
	if !strings.Contains(r["body"].(string), "CPG เบาหวาน") || !strings.Contains(r["body"].(string), "ไม่ใช่การวินิจฉัย") {
		t.Fatal("department document for its department", r["body"])
	}
	var clerkRoom map[string]string
	clerk.call("POST", "/api/v1/assistant/open", map[string]any{"orgId": org}, &clerkRoom)
	waitReply(e, clerk, clerkRoom["conversationId"], botID, 0)
	sendText(e, clerk, clerkRoom["conversationId"], "แนวทางการพยาบาลผู้ป่วยเบาหวาน ตรวจน้ำตาลปลายนิ้วเมื่อไร")
	r = waitReply(e, clerk, clerkRoom["conversationId"], botID, 1)
	if strings.Contains(r["body"].(string), "CPG เบาหวาน") || !strings.Contains(r["body"].(string), "ไม่พบข้อมูล") {
		t.Fatal("cross-permission retrieval", r["body"])
	}
	if st, _, _ := download(e, clerk, g["id"].(string)); st != 404 {
		t.Fatal("clerk opened a nursing-only file", st)
	}

	// Patient data is refused before any AI sees it.
	before := llm.calls()
	sendText(e, nurse, conv, "คนไข้ชื่อสมศรี HN 1234567 แพ้ยาอะไร")
	r = waitReply(e, nurse, conv, botID, 4)
	if !strings.Contains(r["body"].(string), "ยังไม่รับข้อมูลระบุตัวบุคคล") || llm.calls() != before {
		t.Fatal("restricted question", r["body"])
	}

	// @น้องชมพู in a group: answered there, with organization-wide knowledge only.
	var grp map[string]any
	admin.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ห้องรวม", "memberIds": []string{nurse.id(), clerk.id()}}, &grp)
	gid := grp["id"].(string)
	sendText(e, nurse, gid, "@น้องชมพู ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน")
	r = waitReply(e, clerk, gid, botID, 0)
	if !strings.Contains(r["body"].(string), "ระเบียบการลา") || !strings.Contains(r["body"].(string), "ห้องส่วนตัว") {
		t.Fatal("group answer", r["body"])
	}
	sendText(e, nurse, gid, "@น้องชมพู แนวทางการพยาบาลผู้ป่วยเบาหวาน ตรวจน้ำตาลปลายนิ้วเมื่อไร")
	r = waitReply(e, clerk, gid, botID, 1)
	if strings.Contains(r["body"].(string), "CPG เบาหวาน") {
		t.Fatal("a department-only document was used in a group everyone reads", r["body"])
	}
	sendText(e, nurse, gid, "ไม่ได้เรียกใคร") // plain group chat is untouched
	time.Sleep(200 * time.Millisecond)
	var msgs []map[string]any
	clerk.call("GET", "/api/v1/conversations/"+gid+"/messages", nil, &msgs)
	if last := msgs[len(msgs)-1]; last["senderId"] == botID {
		t.Fatal("answered a message that did not mention it")
	}

	// The AI is down: a polite answer, and chat keeps working.
	llm.mu.Lock()
	llm.down = true
	llm.mu.Unlock()
	sendText(e, nurse, conv, "ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน")
	r = waitReply(e, nurse, conv, botID, 5)
	if !strings.Contains(r["body"].(string), "ระบบ AI ไม่ตอบ") {
		t.Fatal("down answer", r["body"])
	}
	sendText(e, nurse, gid, "แชตปกติยังส่งได้")

	// Dual AI: members are not allowed by default.
	if st := nurse.call("PUT", "/api/v1/assistant/mode", map[string]any{"orgId": org, "mode": "dual"}, nil); st != 403 {
		t.Fatal("member switched to dual", st)
	}
	if st := nurse.call("PUT", "/api/v1/assistant/mode", map[string]any{"orgId": org, "mode": "local_only"}, &info); st != 200 || info["mode"] != "local_only" {
		t.Fatal("local only", st, info)
	}

	// Statistics: counts only.
	var stats map[string]any
	admin.call("GET", "/api/v1/assistant/stats?orgId="+org, nil, &stats)
	out := stats["byOutcome"].(map[string]any)
	if out["answered"].(float64) < 3 || out["no_source"].(float64) < 1 || out["refused"].(float64) < 1 || out["error"].(float64) < 1 || stats["documents"].(float64) != 2 {
		t.Fatal("stats", stats)
	}
	// Admin search test shows what would be found (no AI call).
	var hits map[string]any
	admin.call("POST", "/api/v1/assistant/kb/search", map[string]any{"orgId": org, "q": "ลาพักผ่อนยื่นล่วงหน้า"}, &hits)
	if len(hits["hits"].([]any)) == 0 {
		t.Fatal("search test", hits)
	}
	// Archive: no longer used.
	admin.call("DELETE", "/api/v1/assistant/kb/"+doc["id"].(string), nil, nil)
	llm.mu.Lock()
	llm.down = false
	llm.mu.Unlock()
	sendText(e, nurse, conv, "ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน")
	r = waitReply(e, nurse, conv, botID, 6)
	if strings.Contains(r["body"].(string), "ระเบียบการลา") {
		t.Fatal("archived document still used", r["body"])
	}
}
