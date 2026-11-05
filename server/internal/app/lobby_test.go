package app

import (
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func joinStatus(c *client, mid string) (int, map[string]any) {
	var out map[string]any
	st := c.call("POST", "/api/v1/meetings/"+mid+"/join", nil, &out)
	return st, out
}

func mediaClaims(t *testing.T, tok string) jwt.MapClaims {
	t.Helper()
	var c jwt.MapClaims
	if _, err := jwt.ParseWithClaims(tok, &c, func(*jwt.Token) (any, error) { return []byte(lkSecret), nil }); err != nil {
		t.Fatal(err)
	}
	return c
}

func tokenSources(t *testing.T, tok string) []any {
	return mediaClaims(t, tok)["video"].(map[string]any)["canPublishSources"].([]any)
}

func errCode(out map[string]any) string {
	e, _ := out["error"].(map[string]any)
	s, _ := e["code"].(string)
	return s
}

func TestLobbyLockAndCohost(t *testing.T) {
	e, _ := newMediaEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	outsider := e.register("Eve", "web")
	a, org := setupOrg(e, b, c, outsider)
	mid := liveMeeting(e, a, org, b, c)
	base := "/api/v1/meetings/" + mid

	// Waiting room: members wait, the host is never held.
	if st := b.call("PATCH", base+"/room", map[string]any{"lobbyEnabled": true}, nil); st != 403 {
		t.Fatal("member changed settings", st)
	}
	var m map[string]any
	if st := a.call("PATCH", base+"/room", map[string]any{"lobbyEnabled": true}, &m); st != 200 || m["lobbyEnabled"] != true {
		t.Fatal(st, m)
	}
	if st, _ := joinStatus(a, mid); st != 200 {
		t.Fatal("host held in lobby", st)
	}
	if st, out := joinStatus(b, mid); st != 202 || out["status"] != "waiting" {
		t.Fatal(st, out)
	}
	joinStatus(c, mid)
	if st, _ := joinStatus(outsider, mid); st != 404 {
		t.Fatal("uninvited reached the lobby", st)
	}
	// Someone from a different organization cannot reach the room or its lobby.
	other := e.register("Zed", "web")
	if st := other.call("POST", "/api/v1/orgs", map[string]any{"name": "Other hospital"}, nil); st != 201 {
		t.Fatal(st)
	}
	if st, _ := joinStatus(other, mid); st != 404 {
		t.Fatal("other organization reached the lobby", st)
	}
	if st := other.call("GET", base+"/lobby", nil, nil); st != 404 {
		t.Fatal("other organization read the lobby", st)
	}
	if st := b.call("GET", base+"/lobby", nil, nil); st != 403 {
		t.Fatal("member read lobby", st)
	}
	var lobby []map[string]any
	if st := a.call("GET", base+"/lobby", nil, &lobby); st != 200 || len(lobby) != 2 {
		t.Fatal(st, lobby)
	}
	if st := a.call("POST", base+"/lobby/"+b.id(), map[string]any{"decision": "admit"}, nil); st != 204 {
		t.Fatal(st)
	}
	if st := a.call("POST", base+"/lobby/"+c.id(), map[string]any{"decision": "deny"}, nil); st != 204 {
		t.Fatal(st)
	}
	if st, out := joinStatus(b, mid); st != 200 || out["token"] == nil {
		t.Fatal("admitted user not let in", st, out)
	}
	if st, out := joinStatus(c, mid); st != 403 || errCode(out) != "admission_denied" {
		t.Fatal("denied user let in", st, out)
	}
	// Removal by the host sends an admitted person back to the waiting room.
	if st := a.call("POST", base+"/participants/"+b.id()+"/remove", nil, nil); st != 204 {
		t.Fatal(st)
	}
	if st, _ := joinStatus(b, mid); st != 202 {
		t.Fatal("removed user skipped the lobby", st)
	}

	// Co-host shares host controls except ending, roles and handover.
	if st := b.call("POST", base+"/participants/"+c.id()+"/role", map[string]any{"role": "cohost"}, nil); st != 403 {
		t.Fatal("member assigned co-host", st)
	}
	if st := a.call("POST", base+"/participants/"+b.id()+"/role", map[string]any{"role": "cohost"}, &m); st != 200 {
		t.Fatal(st, m)
	}
	if st, _ := joinStatus(b, mid); st != 200 {
		t.Fatal("co-host held in lobby", st)
	}
	if st := b.call("POST", base+"/participants/"+c.id()+"/mute", nil, nil); st != 200 {
		t.Fatal("co-host cannot mute", st)
	}
	if st := b.call("GET", base+"/lobby", nil, nil); st != 200 {
		t.Fatal("co-host cannot see lobby", st)
	}
	if st := b.call("POST", base+"/participants/"+a.id()+"/remove", nil, nil); st != 400 {
		t.Fatal("co-host removed organizer", st)
	}
	if st := b.call("POST", base+"/end", nil, nil); st != 403 {
		t.Fatal("co-host ended meeting", st)
	}
	if st := b.call("POST", base+"/organizer", map[string]any{"userId": b.id()}, nil); st != 403 {
		t.Fatal("co-host took over", st)
	}

	// Lock: nobody new gets in, hosts still can; it overrides admission.
	if st := b.call("PATCH", base+"/room", map[string]any{"locked": true, "lobbyEnabled": false}, &m); st != 200 || m["locked"] != true {
		t.Fatal("co-host lock", st, m)
	}
	if st, out := joinStatus(c, mid); st != 409 || errCode(out) != "meeting_locked" {
		t.Fatal("joined locked room", st, out)
	}
	if st, _ := joinStatus(a, mid); st != 200 {
		t.Fatal("host locked out", st)
	}
	a.call("PATCH", base+"/room", map[string]any{"locked": false}, nil)
	if st, _ := joinStatus(c, mid); st != 200 {
		t.Fatal("unlocked room without lobby still closed", st)
	}
}

func TestScreenSharePolicyAndTransfer(t *testing.T) {
	e, media := newMediaEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	a, org := setupOrg(e, b, c)
	mid := liveMeeting(e, a, org, b, c)
	base := "/api/v1/meetings/" + mid
	media.mu.Lock()
	media.in = []string{a.id(), b.id()}
	media.mu.Unlock()

	_, out := joinStatus(b, mid)
	if len(tokenSources(t, out["token"].(string))) != 4 {
		t.Fatal("default should allow screen share")
	}
	if st := a.call("PATCH", base+"/room", map[string]any{"screenShare": "everyone"}, nil); st != 400 {
		t.Fatal("bad policy accepted", st)
	}
	if st := a.call("PATCH", base+"/room", map[string]any{"screenShare": "hosts"}, nil); st != 200 {
		t.Fatal(st)
	}
	_, out = joinStatus(b, mid)
	if src := tokenSources(t, out["token"].(string)); len(src) != 2 || src[0] != "camera" || src[1] != "microphone" {
		t.Fatal("member token still allows screen share", src)
	}
	_, out = joinStatus(a, mid)
	if len(tokenSources(t, out["token"].(string))) != 4 {
		t.Fatal("host lost screen share")
	}
	// People already in the room get the new rights from the media server.
	deadline := time.Now().Add(5 * time.Second)
	for {
		media.mu.Lock()
		pb, pa := media.perms[b.id()], media.perms[a.id()]
		media.mu.Unlock()
		if pb == `["CAMERA","MICROPHONE"]` && strings.Contains(pa, "SCREEN_SHARE") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("permissions member=%s host=%s", pb, pa)
		}
		time.Sleep(20 * time.Millisecond)
	}

	// Handover: Carol becomes organizer, Alice stays as co-host.
	if st := a.call("POST", base+"/organizer", map[string]any{"userId": "nobody"}, nil); st != 400 {
		t.Fatal("transfer to stranger", st)
	}
	var m map[string]any
	if st := a.call("POST", base+"/organizer", map[string]any{"userId": c.id()}, &m); st != 200 || m["organizerId"] != c.id() {
		t.Fatal(st, m)
	}
	for _, p := range m["participants"].([]any) {
		pm := p.(map[string]any)
		if pm["userId"] == a.id() && pm["role"] != "cohost" {
			t.Fatal("previous organizer not co-host", pm)
		}
	}
	if st := a.call("POST", base+"/end", nil, nil); st != 403 {
		t.Fatal("former organizer can still end", st)
	}
	if st := c.call("PATCH", base, map[string]any{"title": "Renamed"}, nil); st != 200 {
		t.Fatal("new organizer cannot edit", st)
	}
}

func TestRevokedSessionLeavesRoom(t *testing.T) {
	e, media := newMediaEnv(t)
	b := e.register("Bob", "web")
	a, org := setupOrg(e, b)
	mid := liveMeeting(e, a, org, b)
	phone := e.login(b.user["email"].(string), "android")
	_, out := joinStatus(b, mid)
	meta := mediaClaims(t, out["token"].(string))["metadata"].(string)
	if !strings.Contains(meta, b.session) {
		t.Fatal("token not bound to session", meta)
	}
	media.mu.Lock()
	media.meta = map[string]string{b.id(): meta}
	media.mu.Unlock()

	// Signing out a different device leaves the meeting session alone.
	if st := phone.call("POST", "/api/v1/auth/logout", nil, nil); st != 204 {
		t.Fatal(st)
	}
	time.Sleep(500 * time.Millisecond)
	media.mu.Lock()
	for _, call := range media.calls {
		if strings.HasPrefix(call, "RemoveParticipant") {
			media.mu.Unlock()
			t.Fatal("wrong session evicted", call)
		}
	}
	media.mu.Unlock()
	// Revoking the session that joined (here: from another device) removes it.
	other := e.login(b.user["email"].(string), "windows")
	if st := other.call("DELETE", "/api/v1/me/sessions/"+b.session, nil, nil); st != 204 {
		t.Fatal(st)
	}
	media.waitFor(t, "RemoveParticipant scp-"+mid+" "+b.id())
}
