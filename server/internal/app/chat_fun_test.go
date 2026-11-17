package app

import "testing"

func reactionsOf(m map[string]any) map[string][]string {
	out := map[string][]string{}
	rs, _ := m["reactions"].([]any)
	for _, r := range rs {
		row := r.(map[string]any)
		for _, u := range row["userIds"].([]any) {
			out[row["emoji"].(string)] = append(out[row["emoji"].(string)], u.(string))
		}
	}
	return out
}

func latestMessage(t *testing.T, c *client, conv string) map[string]any {
	t.Helper()
	var history []map[string]any
	if st := c.call("GET", "/api/v1/conversations/"+conv+"/messages", nil, &history); st != 200 || len(history) == 0 {
		t.Fatalf("history %d %v", st, history)
	}
	return history[len(history)-1]
}

// One reaction per person, like LINE: picking another emoji replaces it,
// and the room sees the change live.
func TestMessageReactions(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	outsider := e.register("Eve", "web")
	a, _ := setupOrg(e, b)
	conv := openDM(e, a, b)
	id := sendText(e, a, conv, "ส่งเวรแล้ว")["id"].(string)
	path := "/api/v1/messages/" + id + "/reaction"

	ws := a.connectWS()
	var m map[string]any
	if st := b.call("PUT", path, map[string]any{"emoji": "👍"}, &m); st != 200 {
		t.Fatalf("react %d %v", st, m)
	}
	if got := reactionsOf(m); len(got["👍"]) != 1 || got["👍"][0] != b.id() {
		t.Fatalf("reactions %v", m["reactions"])
	}
	ev := ws.waitFor("message.updated", nil)
	if got := reactionsOf(ev); len(got["👍"]) != 1 {
		t.Fatalf("live update %v", ev)
	}
	a.call("PUT", path, map[string]any{"emoji": "👍"}, nil)
	b.call("PUT", path, map[string]any{"emoji": "❤️"}, nil) // replaces Bob's 👍
	got := reactionsOf(latestMessage(t, a, conv))
	if len(got["👍"]) != 1 || got["👍"][0] != a.id() || len(got["❤️"]) != 1 {
		t.Fatalf("after change %v", got)
	}
	if st := b.call("DELETE", path, nil, nil); st != 204 {
		t.Fatalf("unreact %d", st)
	}
	if got := reactionsOf(latestMessage(t, a, conv)); len(got["❤️"]) != 0 || len(got["👍"]) != 1 {
		t.Fatalf("after delete %v", got)
	}
	if st := b.call("PUT", path, map[string]any{"emoji": "💩"}, nil); st != 400 {
		t.Fatalf("emoji outside the set: %d", st)
	}
	if st := outsider.call("PUT", path, map[string]any{"emoji": "👍"}, nil); st != 404 {
		t.Fatalf("outsider reacted: %d", st)
	}
	a.call("POST", "/api/v1/messages/"+id+"/recall", nil, nil)
	if st := b.call("PUT", path, map[string]any{"emoji": "👍"}, nil); st != 400 {
		t.Fatalf("reacted to a recalled message: %d", st)
	}
	if got := reactionsOf(latestMessage(t, a, conv)); len(got) != 0 {
		t.Fatalf("recalled message kept reactions %v", got)
	}
}

func TestStickerMessages(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	a, org := setupOrg(e, b)
	conv := openDM(e, a, b)
	send := func(body string) (int, map[string]any) {
		var m map[string]any
		st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "sticker", "body": body}, &m)
		return st, m
	}
	st, m := send("noto/1f602")
	if st != 201 || m["type"] != "sticker" || m["body"] != "noto/1f602" {
		t.Fatalf("sticker %d %v", st, m)
	}
	for _, bad := range []string{"", "1f602", "../etc/passwd", "noto/../x", "Noto/1F602", "noto/1f602/extra", "noto/" + string(make([]byte, 60))} {
		if st, _ := send(bad); st != 400 {
			t.Fatalf("bad sticker %q accepted: %d", bad, st)
		}
	}
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "sticker", "body": "noto/1f602", "ding": true}, nil); st != 400 {
		t.Fatalf("sticker DING accepted: %d", st)
	}
	var group map[string]any
	a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "เวรดึก", "memberIds": []string{b.id()}}, &group)
	var copies []map[string]any
	if st := b.call("POST", "/api/v1/messages/"+m["id"].(string)+"/forward", map[string]any{"to": []string{group["id"].(string)}}, &copies); st != 201 || copies[0]["type"] != "sticker" || copies[0]["body"] != "noto/1f602" {
		t.Fatalf("forward sticker %d %v", st, copies)
	}
}

// A Drive file can be sent into chats the sender belongs to, as a copy that
// people in the chat can open without access to the Drive folder.
func TestSendDriveFileToChat(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	outsider := e.register("Eve", "web")
	carol := e.register("Carol", "web")
	a, org := setupOrg(e, b, carol)
	conv := openDM(e, a, b)
	st, f := driveUpload(e, a, "orgId="+org+"&folderId=", "รายงาน.pdf", "%PDF-1.4 report")
	if st != 201 {
		t.Fatalf("upload %d %v", st, f)
	}
	path := "/api/v1/files/" + f["id"].(string) + "/send"
	var sent []map[string]any
	if st := a.call("POST", path, map[string]any{"to": []string{conv}}, &sent); st != 201 || len(sent) != 1 {
		t.Fatalf("send %d %v", st, sent)
	}
	msg := latestMessage(t, b, conv)
	file, _ := msg["file"].(map[string]any)
	if msg["type"] != "file" || file == nil || file["name"] != "รายงาน.pdf" || file["id"] == f["id"] {
		t.Fatalf("chat copy %v", msg)
	}
	status, body, _ := b.raw("GET", "/api/v1/files/"+file["id"].(string), "", nil)
	if status != 200 || string(body) != "%PDF-1.4 report" {
		t.Fatalf("Bob opens the copy: %d %q", status, body)
	}
	if st := outsider.call("POST", path, map[string]any{"to": []string{conv}}, nil); st != 404 {
		t.Fatalf("outsider sent someone's Drive file: %d", st)
	}
	other := openDM(e, carol, b)
	if st := a.call("POST", path, map[string]any{"to": []string{other}}, nil); st != 404 {
		t.Fatalf("sent into a chat Alice is not in: %d", st)
	}
	if st := a.call("POST", path, map[string]any{"to": []string{}}, nil); st != 400 {
		t.Fatalf("no targets: %d", st)
	}
}
