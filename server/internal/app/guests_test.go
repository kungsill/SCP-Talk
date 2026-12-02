package app

import (
	"strings"
	"testing"

	"github.com/golang-jwt/jwt/v5"
)

// A guest from outside joins through the link: waits, is let in by a host,
// gets a pass for that one room only; turning the link off stops everything.
func TestMeetingGuests(t *testing.T) {
	e, media := newMediaEnv(t)
	bob := e.register("Bob", "web")
	host, org := setupOrg(e, bob)
	mid := liveMeeting(e, host, org, bob)
	base := "/api/v1/meetings/" + mid
	anon := &client{e: e}

	// Only hosts can turn guest access on.
	if st := bob.call("POST", base+"/guest-link", nil, nil); st != 403 {
		t.Fatal("member made a guest link", st)
	}
	var link struct {
		Enabled bool   `json:"enabled"`
		Token   string `json:"token"`
	}
	if st := host.call("POST", base+"/guest-link", nil, &link); st != 200 || !link.Enabled || len(link.Token) < 16 {
		t.Fatal("link", st, link)
	}
	g := "/api/v1/guest/meetings/" + link.Token
	var info map[string]any
	if st := anon.call("GET", g, nil, &info); st != 200 || info["state"] != "open" || info["orgName"] == "" {
		t.Fatal("guest info", st, info)
	}
	if st := anon.call("GET", "/api/v1/guest/meetings/not-a-real-token-123", nil, nil); st != 404 {
		t.Fatal("bad token", st)
	}
	if st := anon.call("POST", g+"/join", map[string]any{"name": " "}, nil); st != 400 {
		t.Fatal("no name", st)
	}

	// Ask to join: wait.
	var w struct {
		Status  string `json:"status"`
		GuestID string `json:"guestId"`
		Secret  string `json:"secret"`
	}
	if st := anon.call("POST", g+"/join", map[string]any{"name": "นพ.สมชาย (รพ.เพื่อนบ้าน)"}, &w); st != 202 || w.Status != "waiting" || w.Secret == "" {
		t.Fatal("ask", st, w)
	}
	again := map[string]any{"guestId": w.GuestID, "secret": w.Secret}
	if st := anon.call("POST", g+"/join", again, nil); st != 202 {
		t.Fatal("still waiting", st)
	}
	if st := anon.call("POST", g+"/join", map[string]any{"guestId": w.GuestID, "secret": "wrong"}, nil); st != 404 {
		t.Fatal("someone else's place in the queue", st)
	}
	// The host sees the guest in the lobby, marked as a guest, and lets them in.
	var lobby []map[string]any
	host.call("GET", base+"/lobby", nil, &lobby)
	if len(lobby) != 1 || lobby[0]["guest"] != true || !strings.Contains(lobby[0]["displayName"].(string), "สมชาย") {
		t.Fatal("lobby", lobby)
	}
	if st := bob.call("POST", base+"/lobby/"+lobby[0]["userId"].(string), map[string]any{"decision": "admit"}, nil); st != 403 {
		t.Fatal("member admitted a guest", st)
	}
	if st := host.call("POST", base+"/lobby/"+lobby[0]["userId"].(string), map[string]any{"decision": "admit"}, nil); st != 204 {
		t.Fatal("admit", st)
	}
	var pass struct {
		Token    string `json:"token"`
		Room     string `json:"room"`
		Identity string `json:"identity"`
	}
	if st := anon.call("POST", g+"/join", again, &pass); st != 200 || pass.Token == "" || !strings.HasPrefix(pass.Identity, "guest-") {
		t.Fatal("pass", st, pass)
	}
	// The pass is for this meeting's room only, under the guest's name.
	claims := jwt.MapClaims{}
	if _, err := jwt.ParseWithClaims(pass.Token, claims, func(*jwt.Token) (any, error) { return []byte(lkSecret), nil }); err != nil {
		t.Fatal(err)
	}
	video := claims["video"].(map[string]any)
	if video["room"] != pass.Room || !strings.HasSuffix(pass.Room, mid) || !strings.Contains(claims["name"].(string), "(แขก)") {
		t.Fatal("claims", claims)
	}
	// A guest pass is not an account: it opens nothing else.
	if st := e.call(pass.Token, "GET", "/api/v1/conversations", nil, nil); st != 401 {
		t.Fatal("guest pass used as a sign-in", st)
	}

	// Removed by a host: the same pass does not get back in.
	if st := host.call("POST", base+"/participants/"+pass.Identity+"/remove", nil, nil); st != 204 {
		t.Fatal("remove guest", st)
	}
	if st := anon.call("POST", g+"/join", again, nil); st != 403 {
		t.Fatal("removed guest came back", st)
	}

	// A second guest is turned away.
	var w2 struct {
		GuestID string `json:"guestId"`
		Secret  string `json:"secret"`
	}
	anon.call("POST", g+"/join", map[string]any{"name": "ผู้ไม่ได้รับเชิญ"}, &w2)
	host.call("POST", base+"/lobby/guest:"+w2.GuestID, map[string]any{"decision": "deny"}, nil)
	if st := anon.call("POST", g+"/join", map[string]any{"guestId": w2.GuestID, "secret": w2.Secret}, nil); st != 403 {
		t.Fatal("denied guest got in", st)
	}

	// Turning the link off: it stops working and the guest is removed from the room.
	if st := host.call("DELETE", base+"/guest-link", nil, nil); st != 204 {
		t.Fatal("off", st)
	}
	if st := anon.call("POST", g+"/join", again, nil); st != 404 {
		t.Fatal("link still works", st)
	}
	media.waitFor(t, "RemoveParticipant scp-"+mid+" "+pass.Identity)
}

// No host stays in the room: with auto admit on, a guest with the link gets
// the room pass straight away; turning it on also lets in those waiting.
func TestMeetingGuestAutoAdmit(t *testing.T) {
	e, _ := newMediaEnv(t)
	bob := e.register("Bob", "web")
	host, org := setupOrg(e, bob)
	mid := liveMeeting(e, host, org, bob)
	base := "/api/v1/meetings/" + mid
	anon := &client{e: e}

	if st := host.call("PATCH", base+"/guest-link", map[string]any{"autoAdmit": true}, nil); st != 409 {
		t.Fatal("auto admit without a link", st)
	}
	var link struct {
		Token     string `json:"token"`
		AutoAdmit bool   `json:"autoAdmit"`
	}
	host.call("POST", base+"/guest-link", nil, &link)
	if link.AutoAdmit {
		t.Fatal("auto admit must start off")
	}
	g := "/api/v1/guest/meetings/" + link.Token + "/join"
	var w struct {
		GuestID string `json:"guestId"`
		Secret  string `json:"secret"`
	}
	if st := anon.call("POST", g, map[string]any{"name": "คนที่รออยู่"}, &w); st != 202 {
		t.Fatal("waits while auto admit is off", st)
	}
	if st := bob.call("PATCH", base+"/guest-link", map[string]any{"autoAdmit": true}, nil); st != 403 {
		t.Fatal("member turned on auto admit", st)
	}
	if st := host.call("PATCH", base+"/guest-link", map[string]any{"autoAdmit": true}, &link); st != 200 || !link.AutoAdmit {
		t.Fatal("turn on", st, link)
	}
	// The one waiting is let in; a new guest comes straight in and can rejoin after a reload.
	if st := anon.call("POST", g, map[string]any{"guestId": w.GuestID, "secret": w.Secret}, nil); st != 200 {
		t.Fatal("waiting guest admitted by the switch", st)
	}
	var pass struct {
		Token   string `json:"token"`
		GuestID string `json:"guestId"`
		Secret  string `json:"secret"`
	}
	if st := anon.call("POST", g, map[string]any{"name": "วิทยากร"}, &pass); st != 200 || pass.Token == "" || pass.GuestID == "" || pass.Secret == "" {
		t.Fatal("straight in", st, pass)
	}
	if st := anon.call("POST", g, map[string]any{"guestId": pass.GuestID, "secret": pass.Secret}, nil); st != 200 {
		t.Fatal("rejoin", st)
	}
	var lobby []map[string]any
	host.call("GET", base+"/lobby", nil, &lobby)
	if len(lobby) != 0 {
		t.Fatal("nobody should be waiting", lobby)
	}
	// Off again: new guests wait for a host.
	host.call("PATCH", base+"/guest-link", map[string]any{"autoAdmit": false}, nil)
	if st := anon.call("POST", g, map[string]any{"name": "มาทีหลัง"}, nil); st != 202 {
		t.Fatal("waits again", st)
	}
	// A locked room still keeps everyone new out.
	host.call("PATCH", base+"/guest-link", map[string]any{"autoAdmit": true}, nil)
	if st := host.call("PATCH", base+"/room", map[string]any{"locked": true}, nil); st != 200 {
		t.Fatal("lock", st)
	}
	if st := anon.call("POST", g, map[string]any{"name": "ห้องล็อก"}, nil); st != 409 {
		t.Fatal("locked room let a guest in", st)
	}
}
