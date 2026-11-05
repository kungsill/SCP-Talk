package app

import (
	"testing"
)

func send(t *testing.T, c *client, conv string, body map[string]any) map[string]any {
	t.Helper()
	if body["clientMsgId"] == nil {
		body["clientMsgId"] = randHex(8)
	}
	var m map[string]any
	if st := c.call("POST", "/api/v1/conversations/"+conv+"/messages", body, &m); st != 201 {
		t.Fatalf("send %d %v", st, m)
	}
	return m
}

func TestMentionsEditPinsAndReads(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	outsider := e.register("Eve", "web")
	a, org := setupOrg(e, b, c, outsider)
	var g map[string]any
	if st := a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "Ward", "memberIds": []string{b.id(), c.id()}}, &g); st != 201 {
		t.Fatal(st, g)
	}
	conv := g["id"].(string)
	bws := b.connectWS()

	// Mentions keep only members, notify them, and "all" needs owner/admin.
	m := send(t, a, conv, map[string]any{"body": "@Bob ช่วยดูด้วย", "mentions": []string{b.id(), outsider.id(), a.id()}})
	if ms := m["mentions"].([]any); len(ms) != 1 || ms[0] != b.id() {
		t.Fatal("mentions", ms)
	}
	bws.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "message.mention" })
	var bad map[string]any
	if st := b.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "body": "@ทุกคน", "mentions": []string{"all"}}, &bad); st != 403 {
		t.Fatal("member used @all", st)
	}
	all := send(t, a, conv, map[string]any{"body": "@ทุกคน ประชุมบ่ายนี้", "mentions": []string{"all"}})
	if all["mentions"].([]any)[0] != "all" {
		t.Fatal(all["mentions"])
	}

	// Editing: only the sender, text only, broadcast to members.
	id := m["id"].(string)
	if st := b.call("PATCH", "/api/v1/messages/"+id, map[string]any{"body": "hijack"}, nil); st != 403 {
		t.Fatal("non-sender edited", st)
	}
	if st := outsider.call("PATCH", "/api/v1/messages/"+id, map[string]any{"body": "x"}, nil); st != 404 {
		t.Fatal("outsider edited", st)
	}
	if st := a.call("PATCH", "/api/v1/messages/"+id, map[string]any{"body": "  "}, nil); st != 400 {
		t.Fatal("empty edit", st)
	}
	var edited map[string]any
	if st := a.call("PATCH", "/api/v1/messages/"+id, map[string]any{"body": "@Bob ช่วยดูเตียง 3"}, &edited); st != 200 || edited["editedAt"] == nil || edited["body"] != "@Bob ช่วยดูเตียง 3" {
		t.Fatal(st, edited)
	}
	bws.waitFor("message.updated", func(d map[string]any) bool { return d["id"] == id && d["body"] == "@Bob ช่วยดูเตียง 3" })
	if st := a.call("POST", "/api/v1/messages/"+id+"/recall", nil, nil); st != 204 {
		t.Fatal(st)
	}
	if st := a.call("PATCH", "/api/v1/messages/"+id, map[string]any{"body": "again"}, nil); st != 400 {
		t.Fatal("edited recalled message", st)
	}

	// Pins: any member, shared, recalled ones disappear, outsiders blocked.
	pin := send(t, c, conv, map[string]any{"body": "เบอร์เวรคืนนี้ 1234"})["id"].(string)
	if st := outsider.call("PUT", "/api/v1/conversations/"+conv+"/pins/"+pin, nil, nil); st != 404 {
		t.Fatal("outsider pinned", st)
	}
	if st := b.call("PUT", "/api/v1/conversations/"+conv+"/pins/"+pin, nil, nil); st != 204 {
		t.Fatal(st)
	}
	b.call("PUT", "/api/v1/conversations/"+conv+"/pins/"+pin, nil, nil) // idempotent
	if st := b.call("PUT", "/api/v1/conversations/"+conv+"/pins/"+id, nil, nil); st != 404 {
		t.Fatal("pinned recalled message", st)
	}
	var pins []map[string]any
	if st := a.call("GET", "/api/v1/conversations/"+conv+"/pins", nil, &pins); st != 200 || len(pins) != 1 || pins[0]["id"] != pin {
		t.Fatal(st, pins)
	}
	if st := a.call("DELETE", "/api/v1/conversations/"+conv+"/pins/"+pin, nil, nil); st != 204 {
		t.Fatal(st)
	}
	a.call("GET", "/api/v1/conversations/"+conv+"/pins", nil, &pins)
	if len(pins) != 0 {
		t.Fatal("unpin failed", pins)
	}

	// Read status per member.
	last := send(t, a, conv, map[string]any{"body": "อ่านแล้วตอบด้วย"})
	b.call("POST", "/api/v1/conversations/"+conv+"/read", map[string]any{"seq": last["seq"]}, nil)
	var reads []map[string]any
	if st := a.call("GET", "/api/v1/messages/"+last["id"].(string)+"/reads", nil, &reads); st != 200 || len(reads) != 2 {
		t.Fatal(st, reads)
	}
	for _, r := range reads {
		if (r["userId"] == b.id()) != (r["read"] == true) {
			t.Fatal("read status", reads)
		}
	}
	if st := outsider.call("GET", "/api/v1/messages/"+last["id"].(string)+"/reads", nil, nil); st != 404 {
		t.Fatal("outsider saw reads", st)
	}
}
