package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"
)

// "Do not disturb" and "in a meeting": messages still arrive, but nothing
// notifies the person — not chats, not DING, not invitations, and calls do not
// ring. Others see the status next to whether the person is online.
func TestQuietStatus(t *testing.T) {
	e, _ := newMediaEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	owner, org := setupOrg(e, bob, carol)
	db := e.app.Server.DB
	ctx := context.Background()

	sub := map[string]any{"endpoint": "https://push.example.test/carol", "keys": map[string]string{"p256dh": "BOrx4tNT0jKpEsDgCaEV1mFw2KpEEa0yZt8wqXTjvT_9b8Yx2s4kx8nA8U0Xg2xR2KkOt1i8vQfO7u3b1sFz3Hs", "auth": "AAAAAAAAAAAAAAAAAAAAAA"}}
	if st := carol.call("POST", "/api/v1/push/web", sub, nil); st != 204 {
		t.Fatal("subscribe", st)
	}
	var direct map[string]any
	bob.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": carol.id()}, &direct)
	conv := direct["id"].(string)
	jobs := func() int {
		var n int
		_ = db.QueryRow(ctx, `SELECT COUNT(*) FROM push_jobs WHERE user_id = ?`, carol.id()).Scan(&n)
		_, _ = db.Exec(ctx, `DELETE FROM push_jobs`)
		return n
	}
	n := 0
	send := func(ding bool) {
		n++
		if st := bob.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"type": "text", "body": "สวัสดี", "ding": ding, "clientMsgId": "q" + itoa(n)}, nil); st != 201 && st != 200 {
			t.Fatal("send", st)
		}
	}
	presence := func() map[string]any {
		var out map[string]map[string]any
		bob.call("GET", "/api/v1/presence?ids="+carol.id(), nil, &out)
		return out[carol.id()]
	}
	status := func() map[string]any {
		var out map[string]any
		if st := carol.call("GET", "/api/v1/me/status", nil, &out); st != 200 {
			t.Fatal("status", st)
		}
		return out
	}
	set := func(body map[string]any) int { return carol.call("PUT", "/api/v1/me/status", body, nil) }

	// Available: notified as before; presence says online or not on its own.
	if s := status(); s["mode"] != "" {
		t.Fatal("starts available", s)
	}
	if p := presence(); p["quiet"] != nil || p["online"] == nil {
		t.Fatal("presence before", p)
	}
	jobs()
	send(false)
	if jobs() != 1 {
		t.Fatal("available: not notified")
	}

	// Bad requests.
	for _, b := range []map[string]any{{"mode": "away"}, {"mode": "dnd", "until": time.Now().Add(-time.Minute).UnixMilli()}, {"mode": "dnd", "until": time.Now().Add(8 * 24 * time.Hour).UnixMilli()}} {
		if st := set(b); st != 400 {
			t.Fatal("bad status accepted", b, st)
		}
	}

	// Do not disturb: messages arrive, nothing notifies, DING included.
	carolWS := carol.connectWS()
	if st := set(map[string]any{"mode": "dnd"}); st != 200 {
		t.Fatal("set dnd", st)
	}
	carolWS.waitFor("status.updated", func(d map[string]any) bool { return d["mode"] == "dnd" })
	if p := presence(); p["quiet"] != "dnd" {
		t.Fatal("presence dnd", p)
	}
	send(false)
	send(true)
	if got := jobs(); got != 0 {
		t.Fatal("dnd: notified", got)
	}
	if m := lastMessage(t, carol, conv); m["body"] != "สวัสดี" {
		t.Fatal("dnd: message did not arrive", m)
	}
	// Invitations too, though they still go to the bell list.
	mid := liveMeeting(e, owner, org, carol)
	if got := jobs(); got != 0 {
		t.Fatal("dnd: invitation notified", got)
	}
	var list map[string]any
	carol.call("GET", "/api/v1/notifications", nil, &list)
	if items, _ := list["items"].([]any); len(items) == 0 {
		t.Fatal("dnd: invitation missing from the list", list)
	}

	// A call to her does not ring: it ends at once, recorded in the chat.
	var out map[string]any
	if st := bob.call("POST", "/api/v1/conversations/"+conv+"/calls", map[string]any{"kind": "audio"}, &out); st != 409 {
		t.Fatal("call to dnd", st, out)
	}
	if got := jobs(); got != 0 {
		t.Fatal("dnd: call rang", got)
	}
	if m := lastMessage(t, bob, conv); m["body"] != "โทรเสียง · ผู้รับตั้งห้ามรบกวน" {
		t.Fatal("call record", m["body"])
	}
	var active []map[string]any
	if carol.call("GET", "/api/v1/calls/active", nil, &active); len(active) != 0 {
		t.Fatal("call left ringing", active)
	}

	// A time limit ends the status by itself.
	if st := set(map[string]any{"mode": "dnd", "until": time.Now().Add(time.Hour).UnixMilli()}); st != 200 {
		t.Fatal("dnd for an hour", st)
	}
	if s := status(); s["mode"] != "dnd" || s["until"] == nil {
		t.Fatal("until", s)
	}
	_, _ = db.Exec(ctx, `UPDATE users SET quiet_until = ? WHERE id = ?`, time.Now().Add(-time.Second).UnixMilli(), carol.id())
	if s := status(); s["mode"] != "" {
		t.Fatal("expired status still on", s)
	}
	send(false)
	if jobs() != 1 {
		t.Fatal("after expiry: not notified")
	}

	// In a meeting room of SCP Talk: quiet by itself until she leaves.
	hook := func(id, event string) {
		ev := map[string]any{"id": id, "event": event, "createdAt": time.Now().Unix(), "room": map[string]any{"name": "scp-" + mid}, "participant": map[string]any{"identity": carol.id()}}
		body, _ := json.Marshal(ev)
		req, _ := http.NewRequest("POST", e.url+"/api/v1/media/webhook", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/webhook+json")
		req.Header.Set("Authorization", signWebhook(t, body, lkSecret))
		resp, err := http.DefaultClient.Do(req)
		if err != nil || resp.StatusCode != 204 {
			t.Fatal("webhook", err)
		}
		resp.Body.Close()
	}
	hook("EV_Q1", "participant_joined")
	if s := status(); s["mode"] != "meeting" || s["auto"] != true {
		t.Fatal("in a meeting", s)
	}
	if p := presence(); p["quiet"] != "meeting" {
		t.Fatal("presence meeting", p)
	}
	send(true)
	if jobs() != 0 {
		t.Fatal("in a meeting: notified")
	}
	hook("EV_Q2", "participant_left")
	if s := status(); s["mode"] != "" {
		t.Fatal("left the meeting", s)
	}

	// Set by hand ("in a meeting" outside SCP Talk), then back to available.
	if st := set(map[string]any{"mode": "meeting"}); st != 200 {
		t.Fatal("set meeting", st)
	}
	send(false)
	if jobs() != 0 {
		t.Fatal("meeting by hand: notified")
	}
	if st := set(map[string]any{"mode": ""}); st != 200 {
		t.Fatal("clear", st)
	}
	send(false)
	if jobs() != 1 {
		t.Fatal("cleared: not notified")
	}
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}
