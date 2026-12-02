package app

import (
	"context"
	"testing"
)

func TestPresenceAndOffDutySilence(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	owner, org := setupOrg(e, bob, carol)
	settings(t, owner, org, nil, 200) // all day, every day: clocking out is open
	bobID, carolID := bob.user["id"].(string), carol.user["id"].(string)
	presence := func() map[string]map[string]any {
		var out map[string]map[string]any
		bob.call("GET", "/api/v1/presence?ids="+carolID+","+bobID, nil, &out)
		return out
	}
	if st := presence()[carolID]["status"]; st != "online" && st != "offline" {
		t.Fatal("before clocking in, app presence", st)
	}
	clockAt(t, carol, org, "in", nil, 200)
	if st := presence()[carolID]["status"]; st != "on_duty" {
		t.Fatal("clocked in", st)
	}
	clockAt(t, carol, org, "out", nil, 200)
	if st := presence()[carolID]["status"]; st != "off_duty" {
		t.Fatal("clocked out", st)
	}

	// Carol can be notified (a browser subscription); she is off duty now.
	sub := map[string]any{"endpoint": "https://push.example.test/carol", "keys": map[string]string{"p256dh": "BOrx4tNT0jKpEsDgCaEV1mFw2KpEEa0yZt8wqXTjvT_9b8Yx2s4kx8nA8U0Xg2xR2KkOt1i8vQfO7u3b1sFz3Hs", "auth": "AAAAAAAAAAAAAAAAAAAAAA"}}
	if st := carol.call("POST", "/api/v1/push/web", sub, nil); st != 204 {
		t.Fatal("subscribe", st)
	}
	var group, direct map[string]any
	bob.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ทีม", "memberIds": []string{carolID}}, &group)
	bob.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": carolID}, &direct)
	jobs := func() int {
		var n int
		_ = e.app.Server.DB.QueryRow(context.Background(), `SELECT COUNT(*) FROM push_jobs WHERE user_id = ? AND data LIKE '%conversationId%'`, carolID).Scan(&n)
		return n
	}
	clear := func() { _, _ = e.app.Server.DB.Exec(context.Background(), `DELETE FROM push_jobs`) }
	clear()
	bob.call("POST", "/api/v1/conversations/"+group["id"].(string)+"/messages", map[string]any{"type": "text", "body": "ในกลุ่ม", "clientMsgId": "g1"}, nil)
	if jobs() != 0 {
		t.Fatal("off duty: group message notified")
	}
	bob.call("POST", "/api/v1/conversations/"+group["id"].(string)+"/messages", map[string]any{"type": "text", "body": "ด่วน", "ding": true, "clientMsgId": "g2"}, nil)
	if jobs() != 1 {
		t.Fatal("off duty: DING in a group must notify")
	}
	clear()
	bob.call("POST", "/api/v1/conversations/"+direct["id"].(string)+"/messages", map[string]any{"type": "text", "body": "ส่วนตัว", "clientMsgId": "d1"}, nil)
	if jobs() != 1 {
		t.Fatal("off duty: direct message must notify")
	}

	// Chat look follows the account.
	if st := bob.call("PUT", "/api/v1/me/chat-prefs", map[string]any{"all": map[string]any{"bg": "mint"}}, nil); st != 200 {
		t.Fatal("save prefs", st)
	}
	var prefs map[string]map[string]any
	bob.call("GET", "/api/v1/me/chat-prefs", nil, &prefs)
	if prefs["all"]["bg"] != "mint" {
		t.Fatal("prefs", prefs)
	}
	st, body, _ := bob.raw("POST", "/api/v1/me/chat-background", "image/jpeg", jpegBytes(t))
	if st != 201 {
		t.Fatal("background upload", st, string(body))
	}
}
