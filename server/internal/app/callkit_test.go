package app

import (
	"testing"
	"time"
)

// Declining on an iPhone's CallKit screen, before the app is running: the
// VoIP push carries a token for that one call and person.
func TestCallKitPushDecline(t *testing.T) {
	e, _ := newMediaEnv(t)
	b := e.register("Bob", "ios")
	a, _ := setupOrg(e, b)
	var direct map[string]any
	if st := a.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": b.id()}, &direct); st != 200 && st != 201 {
		t.Fatal(st, direct)
	}
	d := direct["id"].(string)
	id := startCall(t, a, d, "audio")["call"].(map[string]any)["id"].(string)
	srv := e.app.Server
	anon := &client{e: e}

	for name, tok := range map[string]string{
		"garbage":       "x.y.z",
		"expired":       srv.CallPushToken(id, b.id(), time.Now().Add(-time.Minute)),
		"another call":  srv.CallPushToken("other-call", b.id(), time.Now().Add(time.Minute)),
		"tampered user": a.id() + srv.CallPushToken(id, b.id(), time.Now().Add(time.Minute))[len(b.id()):],
	} {
		if st := anon.call("POST", "/api/v1/calls/"+id+"/push-decline", map[string]any{"token": tok}, nil); st != 403 {
			t.Fatalf("%s token accepted: %d", name, st)
		}
	}
	var c map[string]any
	if a.call("GET", "/api/v1/calls/"+id, nil, &c); c["status"] != "ringing" {
		t.Fatal("call ended by a bad token", c)
	}
	if st := anon.call("POST", "/api/v1/calls/"+id+"/push-decline", map[string]any{"token": srv.CallPushToken(id, b.id(), time.Now().Add(time.Minute))}, nil); st != 204 {
		t.Fatal("decline", st)
	}
	if a.call("GET", "/api/v1/calls/"+id, nil, &c); c["status"] != "ended" || c["outcome"] != "declined" {
		t.Fatal("not declined", c)
	}
}
