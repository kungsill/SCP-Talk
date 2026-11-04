package app

import (
	"bytes"
	"fmt"
	"net/url"
	"testing"
)

func TestForwardAndSearchPermissions(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	outsider := e.register("Outsider", "windows")
	a, org := setupOrg(e, b)
	source := openDM(e, a, b)
	var group map[string]any
	if st := a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "Target", "memberIds": []string{b.id()}}, &group); st != 201 {
		t.Fatal(st)
	}
	target := group["id"].(string)
	original := sendText(e, a, source, `ผลตรวจ 100%_!\ ภาษาไทย`)
	id := original["id"].(string)
	// All targets must pass before any copy is committed.
	if st := b.call("POST", "/api/v1/messages/"+id+"/forward", map[string]any{"to": []string{target, "missing"}}, nil); st != 404 {
		t.Fatal(st)
	}
	var history []map[string]any
	b.call("GET", "/api/v1/conversations/"+target+"/messages", nil, &history)
	if len(history) != 1 {
		t.Fatalf("partial forward escaped transaction: %v", history)
	}
	if st := outsider.call("POST", "/api/v1/messages/"+id+"/forward", map[string]any{"to": []string{target}}, nil); st != 404 {
		t.Fatal(st)
	}
	var copies []map[string]any
	if st := b.call("POST", "/api/v1/messages/"+id+"/forward", map[string]any{"to": []string{target, target}}, &copies); st != 201 || len(copies) != 1 {
		t.Fatalf("forward: %d %v", st, copies)
	}
	if copies[0]["body"] != original["body"] || copies[0]["forwardedFrom"] != "Alice" || copies[0]["replyTo"] != nil || copies[0]["senderId"] != b.id() {
		t.Fatal(copies)
	}
	for _, q := range []string{"100%_!\\", "ภาษาไทย"} {
		var results []map[string]any
		path := "/api/v1/messages/search?q=" + url.QueryEscape(q)
		if st := b.call("GET", path, nil, &results); st != 200 || len(results) != 2 {
			t.Fatalf("search %s: %d %v", q, st, results)
		}
		outsider.call("GET", path, nil, &results)
		if len(results) != 0 {
			t.Fatal("search leaked a private room")
		}
	}
	sendText(e, a, source, "unrelated text")
	var literal []map[string]any
	b.call("GET", "/api/v1/messages/search?q=%25", nil, &literal)
	if len(literal) != 2 {
		t.Fatalf("percent treated as wildcard: %v", literal)
	}
	a.call("POST", "/api/v1/messages/"+id+"/recall", nil, nil)
	if st := b.call("POST", "/api/v1/messages/"+id+"/forward", map[string]any{"to": []string{target}}, nil); st != 400 {
		t.Fatal(st)
	}
	b.call("GET", "/api/v1/messages/search?q="+url.QueryEscape("ภาษาไทย"), nil, &literal)
	if len(literal) != 1 {
		t.Fatal("recalled message still searchable")
	}
	if st := b.call("DELETE", "/api/v1/conversations/"+target+"/members/"+b.id(), nil, nil); st != 204 {
		t.Fatal(st)
	}
	b.call("GET", "/api/v1/messages/search?q="+url.QueryEscape("ภาษาไทย"), nil, &literal)
	if len(literal) != 0 {
		t.Fatal("left room still searchable")
	}
}

func TestForwardFileSurvivesOriginalRecall(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	c := e.register("Carol", "android")
	a, _ := setupOrg(e, b, c)
	source, target := openDM(e, a, b), openDM(e, b, c)
	content := []byte("forwarded attachment bytes")
	st, file := upload(e, a, source, "report.txt", content)
	if st != 201 {
		t.Fatal(st)
	}
	var original map[string]any
	if st := a.call("POST", "/api/v1/conversations/"+source+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "file", "fileId": file["id"]}, &original); st != 201 {
		t.Fatal(st)
	}
	var copies []map[string]any
	if st := b.call("POST", "/api/v1/messages/"+original["id"].(string)+"/forward", map[string]any{"to": []string{target}}, &copies); st != 201 {
		t.Fatal(st)
	}
	copyID := copies[0]["file"].(map[string]any)["id"].(string)
	if copyID == file["id"] {
		t.Fatal("file ACL was reused across rooms")
	}
	if st, _, _ := download(e, c, file["id"].(string)); st != 404 {
		t.Fatalf("source leaked: %d", st)
	}
	if st, _, _ := download(e, a, copyID); st != 404 {
		t.Fatalf("target leaked: %d", st)
	}
	a.call("POST", "/api/v1/messages/"+original["id"].(string)+"/recall", nil, nil)
	if st, data, _ := download(e, c, copyID); st != 200 || !bytes.Equal(data, content) {
		t.Fatalf("forwarded file lost on recall: %d %q", st, data)
	}
	b.call("POST", "/api/v1/messages/"+copies[0]["id"].(string)+"/recall", nil, nil)
	if st, _, _ := download(e, c, copyID); st != 410 {
		t.Fatalf("copy recall: %d", st)
	}
}

func TestDingAcknowledgementAndReadBarrier(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	outsider := e.register("Outsider", "windows")
	a, _ := setupOrg(e, b)
	conv := openDM(e, a, b)
	ws := a.connectWS()
	var ding map[string]any
	payload := map[string]any{"clientMsgId": randHex(8), "body": "ยืนยันเวรด่วน", "ding": true}
	path := "/api/v1/conversations/" + conv
	if st := a.call("POST", path+"/messages", payload, &ding); st != 201 || ding["ding"] != true {
		t.Fatalf("ding %d %v", st, ding)
	}
	id := ding["id"].(string)
	if st := a.call("POST", path+"/messages", payload, nil); st != 200 {
		t.Fatal("ding retry not idempotent")
	}
	// Older pending DINGs must remain visible beyond the latest history page.
	for i := 0; i < 55; i++ {
		sendText(e, a, conv, fmt.Sprintf("later %d", i))
	}
	var pending []map[string]any
	if st := b.call("GET", path+"/pending-dings", nil, &pending); st != 200 || len(pending) != 1 || pending[0]["id"] != id {
		t.Fatalf("pending: %d %v", st, pending)
	}
	checkRead := func(want float64) {
		t.Helper()
		var c map[string]any
		b.call("GET", path, nil, &c)
		if c["lastReadSeq"] != want {
			t.Fatalf("read got %v want %v", c["lastReadSeq"], want)
		}
	}
	b.call("POST", path+"/read", map[string]any{"seq": 999}, nil)
	checkRead(0)
	// Sending a response must not silently acknowledge the DING.
	sendText(e, b, conv, "กำลังตรวจสอบ")
	checkRead(0)
	if st := outsider.call("POST", "/api/v1/messages/"+id+"/ding-ack", nil, nil); st != 404 {
		t.Fatal(st)
	}
	if st := a.call("POST", "/api/v1/messages/"+id+"/ding-ack", nil, nil); st != 403 {
		t.Fatal("sender not a recipient")
	}
	for i := 0; i < 2; i++ {
		if st := b.call("POST", "/api/v1/messages/"+id+"/ding-ack", nil, nil); st != 204 {
			t.Fatal(st)
		}
	}
	ws.waitFor("message.ding_ack", func(d map[string]any) bool { return d["messageId"] == id && d["userId"] == b.id() })
	var state []map[string]any
	if st := a.call("GET", "/api/v1/messages/"+id+"/ding", nil, &state); st != 200 || len(state) != 1 || state[0]["ackedAt"] == nil {
		t.Fatalf("state: %d %v", st, state)
	}
	b.call("POST", path+"/read", map[string]any{"seq": 999}, nil)
	checkRead(57)
	// A recalled DING ceases blocking read receipts.
	var next map[string]any
	a.call("POST", path+"/messages", map[string]any{"clientMsgId": randHex(8), "body": "cancelled", "ding": true}, &next)
	b.call("POST", path+"/read", map[string]any{"seq": 999}, nil)
	checkRead(57)
	a.call("POST", "/api/v1/messages/"+next["id"].(string)+"/recall", nil, nil)
	b.call("POST", path+"/read", map[string]any{"seq": 999}, nil)
	checkRead(58)
	// Acknowledging a later DING cannot skip an earlier pending one.
	var first, second map[string]any
	a.call("POST", path+"/messages", map[string]any{"clientMsgId": randHex(8), "body": "first", "ding": true}, &first)
	a.call("POST", path+"/messages", map[string]any{"clientMsgId": randHex(8), "body": "second", "ding": true}, &second)
	b.call("POST", "/api/v1/messages/"+second["id"].(string)+"/ding-ack", nil, nil)
	b.call("POST", path+"/read", map[string]any{"seq": 999}, nil)
	checkRead(58)
	b.call("POST", "/api/v1/messages/"+first["id"].(string)+"/ding-ack", nil, nil)
	b.call("POST", path+"/read", map[string]any{"seq": 999}, nil)
	checkRead(60)
}
