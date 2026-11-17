package app

import (
	"context"
	"strings"
	"testing"
	"time"
)

// lastMessage returns the newest message of a conversation as c sees it.
func lastMessage(t *testing.T, c *client, conv string) map[string]any {
	t.Helper()
	var msgs []map[string]any
	if st := c.call("GET", "/api/v1/conversations/"+conv+"/messages?limit=5", nil, &msgs); st != 200 || len(msgs) == 0 {
		t.Fatalf("messages: %d %v", st, msgs)
	}
	return msgs[len(msgs)-1]
}

func startCall(t *testing.T, c *client, conv, kind string) map[string]any {
	t.Helper()
	var out map[string]any
	if st := c.call("POST", "/api/v1/conversations/"+conv+"/calls", map[string]any{"kind": kind}, &out); st != 201 {
		t.Fatalf("start call: %d %v", st, out)
	}
	return out
}

func TestCalls(t *testing.T) {
	e, _ := newMediaEnv(t)
	b := e.register("Bob", "android")
	c := e.register("Cat", "web")
	outsider := e.register("Eve", "web")
	a, org := setupOrg(e, b, c)
	var direct map[string]any
	if st := a.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": b.id()}, &direct); st != 200 && st != 201 {
		t.Fatal(st, direct)
	}
	d := direct["id"].(string)
	bws := b.connectWS()
	aws := a.connectWS()

	// A rings B: B is told in real time and can find it on start-up.
	out := startCall(t, a, d, "audio")
	call := out["call"].(map[string]any)
	id := call["id"].(string)
	if call["status"] != "ringing" || call["kind"] != "audio" || call["callerName"] != "Alice" {
		t.Fatalf("call %v", call)
	}
	if g := out["grant"].(map[string]any); g["room"] != "scp-call-"+id || g["token"] == "" {
		t.Fatalf("grant %v", g)
	}
	ring := bws.waitFor("call.ringing", nil)
	if ring["id"] != id || ring["callerName"] != "Alice" {
		t.Fatalf("ringing %v", ring)
	}
	var active []map[string]any
	if st := b.call("GET", "/api/v1/calls/active", nil, &active); st != 200 || len(active) != 1 || active[0]["id"] != id {
		t.Fatalf("active %d %v", st, active)
	}
	// Calling again in the same chat joins the live call instead of a second one.
	var again map[string]any
	if st := b.call("POST", "/api/v1/conversations/"+d+"/calls", map[string]any{"kind": "video"}, &again); st != 200 || again["call"].(map[string]any)["id"] != id {
		t.Fatalf("second start %d %v", st, again)
	}

	// Strangers can neither see nor answer it.
	if st := outsider.call("GET", "/api/v1/calls/"+id, nil, nil); st != 404 {
		t.Fatalf("outsider get %d", st)
	}
	if st := outsider.call("POST", "/api/v1/calls/"+id+"/accept", nil, nil); st != 404 {
		t.Fatalf("outsider accept %d", st)
	}

	// B answers; A sees it go live; B hangs up and the chat records the call.
	var acc map[string]any
	if st := b.call("POST", "/api/v1/calls/"+id+"/accept", nil, &acc); st != 200 || acc["grant"].(map[string]any)["token"] == "" {
		t.Fatalf("accept %d %v", st, acc)
	}
	aws.waitFor("call.updated", func(d map[string]any) bool { return d["id"] == id && d["status"] == "active" })
	if st := b.call("GET", "/api/v1/calls/active", nil, &active); st != 200 || len(active) != 0 {
		t.Fatalf("answered call still ringing: %v", active)
	}
	if st := b.call("POST", "/api/v1/calls/"+id+"/leave", nil, nil); st != 204 {
		t.Fatalf("leave %d", st)
	}
	aws.waitFor("call.updated", func(d map[string]any) bool { return d["id"] == id && d["status"] == "ended" && d["outcome"] == "completed" })
	m := lastMessage(t, a, d)
	if m["type"] != "system" || m["senderId"] != a.id() || !strings.HasPrefix(m["body"].(string), "โทรเสียง · 0:0") {
		t.Fatalf("call record %v", m)
	}

	// Declined video call.
	id2 := startCall(t, a, d, "video")["call"].(map[string]any)["id"].(string)
	if st := b.call("POST", "/api/v1/calls/"+id2+"/decline", nil, nil); st != 204 {
		t.Fatalf("decline %d", st)
	}
	if m := lastMessage(t, b, d); m["body"] != "วิดีโอคอล · ปฏิเสธสาย" {
		t.Fatalf("declined record %v", m)
	}

	// The caller gives up before anyone answers.
	id3 := startCall(t, a, d, "audio")["call"].(map[string]any)["id"].(string)
	if st := a.call("POST", "/api/v1/calls/"+id3+"/leave", nil, nil); st != 204 {
		t.Fatalf("cancel %d", st)
	}
	if m := lastMessage(t, b, d); m["body"] != "โทรเสียง · ยกเลิกการโทร" {
		t.Fatalf("cancelled record %v", m)
	}
	bws.waitFor("call.updated", func(d map[string]any) bool { return d["id"] == id3 && d["status"] == "ended" })

	// Group: one declines, another answers; the call ends when only one is left.
	var group map[string]any
	if st := a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "เวรดึก", "memberIds": []string{b.id(), c.id()}}, &group); st != 201 {
		t.Fatal(st, group)
	}
	g := group["id"].(string)
	gid := startCall(t, a, g, "audio")["call"].(map[string]any)["id"].(string)
	if st := b.call("POST", "/api/v1/calls/"+gid+"/decline", nil, nil); st != 204 {
		t.Fatalf("group decline %d", st)
	}
	var cur map[string]any
	if st := c.call("GET", "/api/v1/calls/"+gid, nil, &cur); st != 200 || cur["status"] != "ringing" {
		t.Fatalf("group call should still ring Cat: %d %v", st, cur)
	}
	if st := c.call("POST", "/api/v1/calls/"+gid+"/accept", nil, nil); st != 200 {
		t.Fatalf("group accept %d", st)
	}
	if st := a.call("POST", "/api/v1/calls/"+gid+"/leave", nil, nil); st != 204 {
		t.Fatalf("group leave %d", st)
	}
	if st := c.call("GET", "/api/v1/calls/"+gid, nil, &cur); st != 200 || cur["status"] != "ended" {
		t.Fatalf("group call should end with one person left: %v", cur)
	}

	// Secret chats cannot be called (their content never touches the server).
	var sec map[string]any
	if st := a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ลับ", "memberIds": []string{b.id()}, "secret": true}, &sec); st == 201 {
		if st := a.call("POST", "/api/v1/conversations/"+sec["id"].(string)+"/calls", map[string]any{"kind": "audio"}, nil); st != 400 {
			t.Fatalf("secret call %d", st)
		}
	}
	if st := outsider.call("POST", "/api/v1/conversations/"+d+"/calls", map[string]any{"kind": "audio"}, nil); st != 404 {
		t.Fatalf("outsider start %d", st)
	}
}

func TestCallRingTimeout(t *testing.T) {
	e, media := newMediaEnv(t)
	e.app.Server.Cfg.CallRing = 100 * time.Millisecond
	b := e.register("Bob", "android")
	a, _ := setupOrg(e, b)
	var direct map[string]any
	a.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": b.id()}, &direct)
	d := direct["id"].(string)
	id := startCall(t, a, d, "audio")["call"].(map[string]any)["id"].(string)
	time.Sleep(150 * time.Millisecond)
	e.app.Server.ExpireCallsOnce(context.Background())
	if m := lastMessage(t, b, d); m["body"] != "โทรเสียง · ไม่มีผู้รับสาย" {
		t.Fatalf("missed record %v", m)
	}
	var active []map[string]any
	if b.call("GET", "/api/v1/calls/active", nil, &active); len(active) != 0 {
		t.Fatalf("timed-out call still ringing %v", active)
	}
	if st := b.call("POST", "/api/v1/calls/"+id+"/accept", nil, nil); st != 409 {
		t.Fatalf("accepting an ended call: %d", st)
	}
	media.waitFor(t, "DeleteRoom scp-call-"+id)
}
