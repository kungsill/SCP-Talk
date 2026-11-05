package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"scptalk/server/internal/config"
)

// fakeMedia stands in for LiveKit's RoomService and records calls.
type fakeMedia struct {
	mu    sync.Mutex
	calls []string          // "Method room identity [track]"
	meta  map[string]string // identity -> participant metadata (GetParticipant)
	in    []string          // identities in the room (ListParticipants)
	perms map[string]string // identity -> last can_publish_sources (UpdateParticipant)
}

func (f *fakeMedia) handler(t *testing.T) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		var c jwt.MapClaims
		if _, err := jwt.ParseWithClaims(tok, &c, func(*jwt.Token) (any, error) { return []byte(lkSecret), nil }); err != nil || c["iss"] != "test-key" {
			w.WriteHeader(401)
			return
		}
		if video, _ := c["video"].(map[string]any); video["roomAdmin"] != true {
			w.WriteHeader(403)
			return
		}
		method := strings.TrimPrefix(r.URL.Path, "/twirp/livekit.RoomService/")
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		entry := strings.TrimSpace(method + " " + str(body["room"]) + " " + str(body["identity"]) + " " + str(body["track_sid"]))
		f.mu.Lock()
		f.calls = append(f.calls, entry)
		if method == "UpdateParticipant" {
			perm, _ := body["permission"].(map[string]any)
			src, _ := json.Marshal(perm["can_publish_sources"])
			if f.perms == nil {
				f.perms = map[string]string{}
			}
			f.perms[str(body["identity"])] = string(src)
		}
		meta := f.meta[str(body["identity"])]
		in := append([]string(nil), f.in...)
		f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch method {
		case "GetParticipant":
			// Proto JSON omits zero enums: the camera track (source CAMERA) has a type, the mic has source MICROPHONE.
			m, _ := json.Marshal(meta)
			io.WriteString(w, `{"identity":"`+str(body["identity"])+`","metadata":`+string(m)+`,"tracks":[{"sid":"TR_cam","type":"VIDEO","source":"CAMERA"},{"sid":"TR_mic","source":"MICROPHONE"}]}`)
		case "ListParticipants":
			list := []map[string]string{}
			for _, id := range in {
				list = append(list, map[string]string{"identity": id})
			}
			json.NewEncoder(w).Encode(map[string]any{"participants": list})
		default:
			io.WriteString(w, `{}`)
		}
	})
}

func str(v any) string { s, _ := v.(string); return s }

func (f *fakeMedia) waitFor(t *testing.T, want string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		f.mu.Lock()
		for _, c := range f.calls {
			if c == want {
				f.mu.Unlock()
				return
			}
		}
		f.mu.Unlock()
		time.Sleep(20 * time.Millisecond)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	t.Fatalf("media call %q not made; got %v", want, f.calls)
}

func newMediaEnv(t *testing.T) (*env, *fakeMedia) {
	f := &fakeMedia{}
	ts := httptest.NewServer(f.handler(t))
	t.Cleanup(ts.Close)
	e := newEnv(t, func(c *config.Config) {
		c.LiveKitURL = "ws://" + strings.TrimPrefix(ts.URL, "http://")
		c.LiveKitKey = "test-key"
		c.LiveKitSecret = lkSecret
	})
	return e, f
}

func liveMeeting(e *env, host *client, org string, others ...*client) string {
	e.t.Helper()
	ids := []string{}
	for _, o := range others {
		ids = append(ids, o.id())
	}
	start := time.Now().UnixMilli()
	var m map[string]any
	if st := host.call("POST", "/api/v1/meetings", map[string]any{"orgId": org, "title": "Live", "startAt": start, "endAt": start + 3600_000, "participantIds": ids}, &m); st != 201 {
		e.t.Fatal(st, m)
	}
	return m["id"].(string)
}

func TestHostControls(t *testing.T) {
	e, media := newMediaEnv(t)
	b := e.register("Bob", "web")
	a, org := setupOrg(e, b)
	mid := liveMeeting(e, a, org, b)
	room := "scp-" + mid
	base := "/api/v1/meetings/" + mid

	// Only the organizer is host.
	for _, p := range []string{"/participants/" + a.id() + "/mute", "/participants/" + a.id() + "/remove", "/end"} {
		if st := b.call("POST", base+p, nil, nil); st != 403 {
			t.Fatalf("non-host %s: %d", p, st)
		}
	}
	var res map[string]any
	if st := a.call("POST", base+"/participants/"+b.id()+"/mute", nil, &res); st != 200 || res["muted"] != true {
		t.Fatal(st, res)
	}
	media.waitFor(t, "MutePublishedTrack "+room+" "+b.id()+" TR_mic")
	for _, c := range media.calls {
		if strings.Contains(c, "TR_cam") {
			t.Fatal("camera was muted", c)
		}
	}
	if st := a.call("POST", base+"/participants/"+b.id()+"/remove", nil, nil); st != 204 {
		t.Fatal(st)
	}
	media.waitFor(t, "RemoveParticipant "+room+" "+b.id())
	if st := a.call("POST", base+"/participants/"+a.id()+"/remove", nil, nil); st != 400 {
		t.Fatal("host removed self", st)
	}
	// Ending closes the room for everyone and blocks rejoining.
	var m map[string]any
	if st := a.call("POST", base+"/end", nil, &m); st != 200 || m["roomClosed"] != true {
		t.Fatal(st, m)
	}
	media.waitFor(t, "DeleteRoom "+room)
	var j map[string]any
	if st := b.call("POST", base+"/join", nil, &j); st != 409 {
		t.Fatal("joined ended room", st, j)
	}
}

func TestRevocationEvictsFromLiveRoom(t *testing.T) {
	e, media := newMediaEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	a, org := setupOrg(e, b, c)
	mid := liveMeeting(e, a, org, b, c)
	room := "scp-" + mid

	// Uninvited from the meeting.
	if st := a.call("PATCH", "/api/v1/meetings/"+mid, map[string]any{"participantIds": []string{c.id()}}, nil); st != 200 {
		t.Fatal(st)
	}
	media.waitFor(t, "RemoveParticipant "+room+" "+b.id())
	// Removed from the organization.
	if st := a.call("DELETE", "/api/v1/orgs/"+org+"/members/"+c.id(), nil, nil); st != 204 {
		t.Fatal(st)
	}
	media.waitFor(t, "RemoveParticipant "+room+" "+c.id())
	// Cancelled meeting closes the room.
	if st := a.call("POST", "/api/v1/meetings/"+mid+"/cancel", nil, nil); st != 200 {
		t.Fatal(st)
	}
	media.waitFor(t, "DeleteRoom "+room)
}

func signWebhook(t *testing.T, body []byte, secret string) string {
	sum := sha256.Sum256(body)
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"iss": "test-key", "exp": time.Now().Add(time.Minute).Unix(), "sha256": base64.StdEncoding.EncodeToString(sum[:]),
	}).SignedString([]byte(secret))
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func TestAttendanceWebhook(t *testing.T) {
	e, _ := newMediaEnv(t)
	b := e.register("Bob", "web")
	eve := e.register("Eve", "web")
	a, org := setupOrg(e, b, eve)
	mid := liveMeeting(e, a, org, b)
	post := func(ev map[string]any, secret string) int {
		body, _ := json.Marshal(ev)
		req, _ := http.NewRequest("POST", e.url+"/api/v1/media/webhook", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/webhook+json")
		req.Header.Set("Authorization", signWebhook(t, body, secret))
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	t0 := time.Now().Unix()
	joined := map[string]any{"id": "EV_1", "event": "participant_joined", "createdAt": t0, "room": map[string]any{"name": "scp-" + mid}, "participant": map[string]any{"identity": b.id()}}
	if st := post(joined, "wrong-secret-0123456789abcdef0123456789"); st != 401 {
		t.Fatal("forged webhook accepted", st)
	}
	// A tampered body no longer matches the signed hash.
	body, _ := json.Marshal(joined)
	req, _ := http.NewRequest("POST", e.url+"/api/v1/media/webhook", bytes.NewReader(append(body, ' ')))
	req.Header.Set("Authorization", signWebhook(t, body, lkSecret))
	if resp, _ := http.DefaultClient.Do(req); resp.StatusCode != 401 {
		t.Fatal("tampered body accepted", resp.StatusCode)
	}
	if st := post(joined, lkSecret); st != 204 {
		t.Fatal(st)
	}
	if st := post(joined, lkSecret); st != 204 { // retried delivery
		t.Fatal(st)
	}
	// Someone not invited never gets an attendance row.
	post(map[string]any{"id": "EV_2", "event": "participant_joined", "createdAt": t0, "room": map[string]any{"name": "scp-" + mid}, "participant": map[string]any{"identity": eve.id()}}, lkSecret)
	post(map[string]any{"id": "EV_3", "event": "participant_left", "createdAt": t0 + 90, "room": map[string]any{"name": "scp-" + mid}, "participant": map[string]any{"identity": b.id()}}, lkSecret)

	var rows []map[string]any
	if st := b.call("GET", "/api/v1/meetings/"+mid+"/attendance", nil, nil); st != 403 {
		t.Fatal("attendance visible to non-organizer", st)
	}
	if st := a.call("GET", "/api/v1/meetings/"+mid+"/attendance", nil, &rows); st != 200 {
		t.Fatal(st)
	}
	if len(rows) != 1 || rows[0]["userId"] != b.id() || rows[0]["joinedAt"].(float64) != float64(t0*1000) || rows[0]["leftAt"].(float64) != float64((t0+90)*1000) {
		t.Fatalf("attendance %v", rows)
	}
}
