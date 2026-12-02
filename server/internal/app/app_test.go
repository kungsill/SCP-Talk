package app

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5"

	"scptalk/server/internal/config"
	"scptalk/server/internal/db"
)

// ---------- harness ----------

type env struct {
	t    *testing.T
	url  string
	app  *App
	stop func()
	cfg  *config.Config
	db   *db.DB
}

func newEnv(t *testing.T, opts ...func(*config.Config)) *env {
	t.Helper()
	dir := t.TempDir()
	cfg := &config.Config{
		JWTSecret:        []byte("test-secret-0123456789abcdef0123456789"),
		AccessTTL:        15 * time.Minute,
		RefreshTTL:       24 * time.Hour,
		StorageDir:       filepath.Join(dir, "files"),
		MaxUploadBytes:   1 << 20,
		BlockedExts:      map[string]bool{".exe": true, ".bat": true},
		RegistrationMode: "open",
		Role:             "all",
		Broker:           "local",
		RecallWindow:     24 * time.Hour,
		ReminderLead:     10 * time.Minute,
	}
	for _, o := range opts {
		o(cfg)
	}
	if pg := os.Getenv("SCP_TEST_PG_URL"); pg != "" {
		cfg.DBDriver = "postgres"
		cfg.Broker = "postgres"
		schema := "t_" + randHex(6)
		conn, err := pgx.Connect(context.Background(), pg)
		if err != nil {
			t.Fatalf("pg connect: %v", err)
		}
		if _, err := conn.Exec(context.Background(), "CREATE SCHEMA "+schema); err != nil {
			t.Fatal(err)
		}
		conn.Close(context.Background())
		sep := "?"
		if strings.Contains(pg, "?") {
			sep = "&"
		}
		cfg.DatabaseURL = pg + sep + "search_path=" + schema
		t.Cleanup(func() {
			c, err := pgx.Connect(context.Background(), pg)
			if err == nil {
				c.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
				c.Close(context.Background())
			}
		})
	} else {
		cfg.DBDriver = "sqlite"
		cfg.DatabaseURL = filepath.Join(dir, "test.db")
	}
	d, err := db.Open(cfg.DBDriver, cfg.DatabaseURL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	a := Build(ctx, cfg, d, log)
	ts := httptest.NewServer(a.Handler)
	e := &env{t: t, url: ts.URL, app: a, cfg: cfg, db: d}
	e.stop = func() { ts.Close(); cancel(); d.Close() }
	t.Cleanup(e.stop)
	return e
}

func randHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

type client struct {
	e       *env
	token   string
	refresh string
	session string
	user    map[string]any
}

func (c *client) id() string { return c.user["id"].(string) }

// call performs a JSON request and decodes the response into out (if non-nil).
func (e *env) call(token, method, path string, body any, out any) int {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, e.url+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if out != nil && len(data) > 0 {
		if err := json.Unmarshal(data, out); err != nil {
			e.t.Fatalf("%s %s: decode %q: %v", method, path, data, err)
		}
	}
	return resp.StatusCode
}

func (c *client) call(method, path string, body any, out any) int {
	return c.e.call(c.token, method, path, body, out)
}

func (e *env) register(name, platform string) *client {
	e.t.Helper()
	var resp map[string]any
	email := strings.ToLower(name) + "-" + randHex(3) + "@scp.local"
	st := e.call("", "POST", "/api/v1/auth/register", map[string]any{
		"email": email, "password": "Passw0rd!", "displayName": name, "platform": platform, "deviceName": name + "-" + platform,
	}, &resp)
	if st != 201 {
		e.t.Fatalf("register %s: %d %v", name, st, resp)
	}
	return clientFrom(e, resp)
}

func clientFrom(e *env, resp map[string]any) *client {
	return &client{e: e, token: resp["accessToken"].(string), refresh: resp["refreshToken"].(string), session: resp["sessionId"].(string), user: resp["user"].(map[string]any)}
}

func (e *env) login(email, platform string) *client {
	var resp map[string]any
	if st := e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": email, "password": "Passw0rd!", "platform": platform, "deviceName": platform}, &resp); st != 200 {
		e.t.Fatalf("login: %d %v", st, resp)
	}
	return clientFrom(e, resp)
}

// ---------- websocket ----------

type wsClient struct {
	t      *testing.T
	conn   *websocket.Conn
	mu     sync.Mutex
	events []map[string]any
	notify chan struct{}
	closed chan struct{}
}

func (c *client) connectWS() *wsClient {
	c.e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	u := "ws" + strings.TrimPrefix(c.e.url, "http") + "/ws"
	conn, _, err := websocket.Dial(ctx, u, &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + c.token}}})
	if err != nil {
		c.e.t.Fatalf("ws dial: %v", err)
	}
	w := &wsClient{t: c.e.t, conn: conn, notify: make(chan struct{}, 1000), closed: make(chan struct{})}
	go func() {
		defer close(w.closed)
		for {
			_, data, err := conn.Read(context.Background())
			if err != nil {
				return
			}
			var ev map[string]any
			json.Unmarshal(data, &ev)
			w.mu.Lock()
			w.events = append(w.events, ev)
			w.mu.Unlock()
			w.notify <- struct{}{}
		}
	}()
	w.waitFor("hello", nil)
	c.e.t.Cleanup(func() { conn.CloseNow() })
	return w
}

// waitFor returns the first event of typ matching pred (consuming it).
func (w *wsClient) waitFor(typ string, pred func(data map[string]any) bool) map[string]any {
	w.t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		w.mu.Lock()
		for i, ev := range w.events {
			if ev["type"] == typ {
				data, _ := ev["data"].(map[string]any)
				if pred == nil || pred(data) {
					w.events = append(w.events[:i], w.events[i+1:]...)
					w.mu.Unlock()
					return data
				}
			}
		}
		w.mu.Unlock()
		select {
		case <-w.notify:
		case <-deadline:
			w.t.Fatalf("timeout waiting for websocket event %q", typ)
		}
	}
}

func (w *wsClient) send(typ string, data any) {
	b, _ := json.Marshal(map[string]any{"type": typ, "data": data})
	w.conn.Write(context.Background(), websocket.MessageText, b)
}

// ---------- fixtures ----------

// setupOrg: A owns an org; B (and others) join with the invite code.
func setupOrg(e *env, others ...*client) (owner *client, orgID string) {
	e.t.Helper()
	owner = e.register("Alice", "windows")
	var org map[string]any
	if st := owner.call("POST", "/api/v1/orgs", map[string]any{"name": "โรงพยาบาลสีชมพู"}, &org); st != 201 {
		e.t.Fatalf("create org %d %v", st, org)
	}
	code := org["inviteCode"].(string)
	for _, o := range others {
		var j map[string]any
		if st := o.call("POST", "/api/v1/orgs/join", map[string]any{"inviteCode": code}, &j); st != 200 {
			e.t.Fatalf("join %d %v", st, j)
		}
	}
	return owner, org["id"].(string)
}

func openDM(e *env, a, b *client) string {
	var c map[string]any
	st := a.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": b.id()}, &c)
	if st != 200 && st != 201 {
		e.t.Fatalf("open dm %d %v", st, c)
	}
	return c["id"].(string)
}

func sendText(e *env, c *client, conv, text string) map[string]any {
	var m map[string]any
	if st := c.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "text", "body": text}, &m); st != 201 {
		e.t.Fatalf("send %d %v", st, m)
	}
	return m
}

// ---------- tests ----------

func TestAuthFlow(t *testing.T) {
	e := newEnv(t)
	var errResp map[string]any
	cases := []struct {
		name string
		body map[string]any
		want int
	}{
		{"weak password", map[string]any{"email": "x@scp.local", "password": "short", "displayName": "X"}, 400},
		{"no digit", map[string]any{"email": "x@scp.local", "password": "onlyletters", "displayName": "X"}, 400},
		{"bad email", map[string]any{"email": "not-an-email", "password": "Passw0rd!", "displayName": "X"}, 400},
		{"no name", map[string]any{"email": "x@scp.local", "password": "Passw0rd!", "displayName": " "}, 400},
	}
	for _, c := range cases {
		if st := e.call("", "POST", "/api/v1/auth/register", c.body, &errResp); st != c.want {
			t.Errorf("%s: got %d want %d", c.name, st, c.want)
		}
	}
	a := e.register("Alice", "windows")
	email := a.user["email"].(string)
	if st := e.call("", "POST", "/api/v1/auth/register", map[string]any{"email": strings.ToUpper(email), "password": "Passw0rd!", "displayName": "Dup"}, &errResp); st != 409 {
		t.Errorf("duplicate email (case-insensitive): got %d", st)
	}
	if st := e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": email, "password": "Wrong123!"}, &errResp); st != 401 {
		t.Errorf("wrong password: got %d", st)
	}
	if st := e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": "nobody@scp.local", "password": "Wrong123!"}, &errResp); st != 401 {
		t.Errorf("unknown user: got %d", st)
	}
	b := e.login(email, "android")
	var me map[string]any
	if st := b.call("GET", "/api/v1/me", nil, &me); st != 200 || me["id"] != a.id() {
		t.Fatalf("me: %d %v", st, me)
	}
	if st := e.call("", "GET", "/api/v1/me", nil, nil); st != 401 {
		t.Errorf("no token: got %d", st)
	}
	if st := e.call("garbage.token.value", "GET", "/api/v1/me", nil, nil); st != 401 {
		t.Errorf("bad token: got %d", st)
	}

	// Refresh rotation.
	var r1 map[string]any
	if st := e.call("", "POST", "/api/v1/auth/refresh", map[string]any{"refreshToken": b.refresh}, &r1); st != 200 {
		t.Fatalf("refresh: %d %v", st, r1)
	}
	newAccess := r1["accessToken"].(string)
	if st := e.call(newAccess, "GET", "/api/v1/me", nil, nil); st != 200 {
		t.Fatalf("new access token rejected: %d", st)
	}
	// Reusing the old refresh token = theft signal → session revoked.
	if st := e.call("", "POST", "/api/v1/auth/refresh", map[string]any{"refreshToken": b.refresh}, nil); st != 401 {
		t.Fatalf("refresh reuse: got %d want 401", st)
	}
	if st := e.call(newAccess, "GET", "/api/v1/me", nil, nil); st != 401 {
		t.Fatalf("session should be revoked after reuse: %d", st)
	}
	// Other session (a) unaffected; sessions list shows it; logout works.
	var sessions []map[string]any
	if st := a.call("GET", "/api/v1/me/sessions", nil, &sessions); st != 200 || len(sessions) != 1 {
		t.Fatalf("sessions: %d %v", st, sessions)
	}
	if st := a.call("PATCH", "/api/v1/me", map[string]any{"displayName": "อลิซ", "title": "พยาบาล"}, &me); st != 200 || me["displayName"] != "อลิซ" {
		t.Fatalf("update me: %d %v", st, me)
	}
	if st := a.call("POST", "/api/v1/me/password", map[string]any{"currentPassword": "bad", "newPassword": "NewPassw0rd!"}, nil); st != 400 {
		t.Errorf("change pw wrong current: %d", st)
	}
	if st := a.call("POST", "/api/v1/me/password", map[string]any{"currentPassword": "Passw0rd!", "newPassword": "NewPassw0rd!"}, nil); st != 204 {
		t.Errorf("change pw: %d", st)
	}
	if st := e.call("", "POST", "/api/v1/auth/login", map[string]any{"email": email, "password": "NewPassw0rd!"}, nil); st != 200 {
		t.Errorf("login with new pw: %d", st)
	}
	if st := a.call("POST", "/api/v1/auth/logout", nil, nil); st != 204 {
		t.Errorf("logout: %d", st)
	}
	if st := a.call("GET", "/api/v1/me", nil, nil); st != 401 {
		t.Errorf("after logout: %d", st)
	}
}

func TestRegistrationModes(t *testing.T) {
	e := newEnv(t)
	_, _ = setupOrg(e)
	e.app.Server.Cfg.RegistrationMode = "invite"
	if st := e.call("", "POST", "/api/v1/auth/register", map[string]any{"email": "inv@scp.local", "password": "Passw0rd!", "displayName": "I"}, nil); st != 400 {
		t.Errorf("invite mode without code: %d", st)
	}
	e.app.Server.Cfg.RegistrationMode = "closed"
	if st := e.call("", "POST", "/api/v1/auth/register", map[string]any{"email": "c@scp.local", "password": "Passw0rd!", "displayName": "C"}, nil); st != 403 {
		t.Errorf("closed mode: %d", st)
	}
}

func TestOrgPermissions(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	outsider := e.register("Mallory", "windows")
	a, orgID := setupOrg(e, b)

	var org map[string]any
	b.call("GET", "/api/v1/orgs/"+orgID, nil, &org)
	if _, has := org["inviteCode"]; has {
		t.Error("member must not see invite code")
	}
	if st := b.call("POST", "/api/v1/orgs/"+orgID+"/invite-code", nil, nil); st != 403 {
		t.Errorf("member rotate invite: %d", st)
	}
	if st := outsider.call("GET", "/api/v1/orgs/"+orgID+"/members", nil, nil); st != 404 {
		t.Errorf("outsider list members: %d", st)
	}
	if st := outsider.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": a.id()}, nil); st != 403 {
		t.Errorf("outsider DM: %d", st)
	}
	if st := outsider.call("GET", "/api/v1/users/"+a.id(), nil, nil); st != 404 {
		t.Errorf("outsider view profile: %d", st)
	}
	var members []map[string]any
	if st := b.call("GET", "/api/v1/orgs/"+orgID+"/members?q=ali", nil, &members); st != 200 || len(members) != 1 {
		t.Fatalf("search members: %d %v", st, members)
	}
	// Departments.
	var dep map[string]any
	if st := b.call("POST", "/api/v1/orgs/"+orgID+"/departments", map[string]any{"name": "ER"}, nil); st != 403 {
		t.Errorf("member create dept: %d", st)
	}
	if st := a.call("POST", "/api/v1/orgs/"+orgID+"/departments", map[string]any{"name": "ห้องฉุกเฉิน"}, &dep); st != 201 {
		t.Fatalf("create dept: %d", st)
	}
	if st := a.call("PATCH", "/api/v1/orgs/"+orgID+"/members/"+b.id(), map[string]any{"departmentId": dep["id"], "title": "แพทย์"}, nil); st != 204 {
		t.Fatalf("assign dept: %d", st)
	}
	b.call("GET", "/api/v1/orgs/"+orgID+"/members?q=ฉุกเฉิน", nil, &members)
	if len(members) != 1 || members[0]["title"] != "แพทย์" {
		t.Fatalf("dept search: %v", members)
	}
	// Promote and check admin powers; admin cannot touch owner.
	if st := a.call("PATCH", "/api/v1/orgs/"+orgID+"/members/"+b.id(), map[string]any{"role": "admin"}, nil); st != 204 {
		t.Fatalf("promote: %d", st)
	}
	if st := b.call("POST", "/api/v1/orgs/"+orgID+"/invite-code", nil, &org); st != 200 || org["inviteCode"] == "" {
		t.Errorf("admin rotate: %d", st)
	}
	if st := b.call("DELETE", "/api/v1/orgs/"+orgID+"/members/"+a.id(), nil, nil); st != 403 {
		t.Errorf("admin remove owner: %d", st)
	}
	if st := a.call("POST", "/api/v1/orgs/"+orgID+"/leave", nil, nil); st != 400 {
		t.Errorf("owner leave: %d", st)
	}
	var audit []map[string]any
	if st := a.call("GET", "/api/v1/orgs/"+orgID+"/audit", nil, &audit); st != 200 || len(audit) < 4 {
		t.Errorf("audit: %d %d entries", st, len(audit))
	}
	// Removing a member detaches them from org group chats.
	c := e.register("Carol", "android")
	c.call("POST", "/api/v1/orgs/join", map[string]any{"inviteCode": org["inviteCode"]}, nil)
	var g map[string]any
	if st := a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": orgID, "name": "ทีม", "memberIds": []string{b.id(), c.id()}}, &g); st != 201 {
		t.Fatalf("group: %d", st)
	}
	if st := b.call("DELETE", "/api/v1/orgs/"+orgID+"/members/"+c.id(), nil, nil); st != 204 {
		t.Fatalf("admin remove member: %d", st)
	}
	if st := c.call("GET", "/api/v1/conversations/"+g["id"].(string)+"/messages", nil, nil); st != 404 {
		t.Errorf("removed member reads group: %d", st)
	}
}

func TestMessagingRealtime(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	a, orgID := setupOrg(e, b)
	wsA := a.connectWS()
	wsB := b.connectWS()

	conv := openDM(e, a, b)
	if conv2 := openDM(e, b, a); conv2 != conv {
		t.Fatal("direct conversation must be unique per pair")
	}
	// Windows → Android.
	clientID := randHex(8)
	var m1 map[string]any
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": clientID, "body": "สวัสดีจาก Windows"}, &m1); st != 201 {
		t.Fatalf("send: %d %v", st, m1)
	}
	got := wsB.waitFor("message.new", func(d map[string]any) bool { return d["body"] == "สวัสดีจาก Windows" })
	if got["seq"].(float64) != 1 || got["senderName"] != "Alice" {
		t.Fatalf("bad event: %v", got)
	}
	// Idempotent retry (as after a reconnect) returns the same message.
	var dup map[string]any
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": clientID, "body": "สวัสดีจาก Windows"}, &dup); st != 200 || dup["id"] != m1["id"] {
		t.Fatalf("idempotent resend: %d %v", st, dup)
	}
	// Android → Windows.
	sendText(e, b, conv, "ตอบจาก Android")
	wsA.waitFor("message.new", func(d map[string]any) bool { return d["body"] == "ตอบจาก Android" })

	var list []map[string]any
	a.call("GET", "/api/v1/conversations", nil, &list)
	if len(list) != 1 || list[0]["unread"].(float64) != 1 || list[0]["name"] != "Bob" {
		t.Fatalf("conversation list: %v", list)
	}
	// Read receipt.
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/read", map[string]any{"seq": 2}, nil); st != 204 {
		t.Fatal("mark read")
	}
	wsB.waitFor("conversation.read", func(d map[string]any) bool { return d["userId"] == a.id() && d["seq"].(float64) == 2 })
	a.call("GET", "/api/v1/conversations", nil, &list)
	if list[0]["unread"].(float64) != 0 {
		t.Fatalf("unread after read: %v", list[0]["unread"])
	}
	// Typing indicator.
	wsA.send("typing", map[string]string{"conversationId": conv})
	wsB.waitFor("typing", func(d map[string]any) bool { return d["userId"] == a.id() })

	// Validation.
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "body": "   "}, nil); st != 400 {
		t.Errorf("empty message: %d", st)
	}
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "body": strings.Repeat("ก", 5001)}, nil); st != 400 {
		t.Errorf("too long: %d", st)
	}
	// Recall: only own message.
	if st := b.call("POST", "/api/v1/messages/"+m1["id"].(string)+"/recall", nil, nil); st != 403 {
		t.Errorf("recall other's: %d", st)
	}
	if st := a.call("POST", "/api/v1/messages/"+m1["id"].(string)+"/recall", nil, nil); st != 204 {
		t.Fatalf("recall: %d", st)
	}
	wsB.waitFor("message.recalled", func(d map[string]any) bool { return d["messageId"] == m1["id"] })
	var msgs []map[string]any
	b.call("GET", "/api/v1/conversations/"+conv+"/messages", nil, &msgs)
	if len(msgs) != 2 || msgs[0]["recalled"] != true || msgs[0]["body"] != "" {
		t.Fatalf("history after recall: %v", msgs)
	}

	// Group chat with three members.
	c := e.register("Carol", "windows")
	var org map[string]any
	a.call("GET", "/api/v1/orgs/"+orgID, nil, &org)
	c.call("POST", "/api/v1/orgs/join", map[string]any{"inviteCode": org["inviteCode"]}, nil)
	wsC := c.connectWS()
	var g map[string]any
	if st := a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": orgID, "name": "เวรดึก", "memberIds": []string{b.id()}}, &g); st != 201 {
		t.Fatalf("group: %d %v", st, g)
	}
	gid := g["id"].(string)
	wsB.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "group.added" })
	if st := b.call("POST", "/api/v1/conversations/"+gid+"/members", map[string]any{"userIds": []string{c.id()}}, nil); st != 200 {
		t.Fatalf("add member: %d", st)
	}
	wsC.waitFor("conversation.updated", func(d map[string]any) bool { return d["conversationId"] == gid })
	sendText(e, b, gid, "ประชุมเวรเวลา 20:00")
	wsA.waitFor("message.new", func(d map[string]any) bool { return d["body"] == "ประชุมเวรเวลา 20:00" })
	wsC.waitFor("message.new", func(d map[string]any) bool { return d["body"] == "ประชุมเวรเวลา 20:00" })
	// Member (not admin) cannot rename or remove others.
	if st := b.call("PATCH", "/api/v1/conversations/"+gid, map[string]any{"name": "x"}, nil); st != 403 {
		t.Errorf("member rename: %d", st)
	}
	if st := b.call("DELETE", "/api/v1/conversations/"+gid+"/members/"+c.id(), nil, nil); st != 403 {
		t.Errorf("member remove: %d", st)
	}
	if st := a.call("DELETE", "/api/v1/conversations/"+gid+"/members/"+c.id(), nil, nil); st != 204 {
		t.Errorf("owner remove: %d", st)
	}
	wsC.waitFor("conversation.removed", func(d map[string]any) bool { return d["conversationId"] == gid })
	if st := c.call("POST", "/api/v1/conversations/"+gid+"/messages", map[string]any{"clientMsgId": randHex(8), "body": "x"}, nil); st != 404 {
		t.Errorf("removed member send: %d", st)
	}
	// Owner leaves → ownership passes on.
	if st := a.call("DELETE", "/api/v1/conversations/"+gid+"/members/"+a.id(), nil, nil); st != 204 {
		t.Fatalf("owner leave: %d", st)
	}
	var gd map[string]any
	b.call("GET", "/api/v1/conversations/"+gid, nil, &gd)
	if gd["myRole"] != "owner" {
		t.Errorf("ownership transfer: %v", gd["myRole"])
	}
}

func TestReconnectResync(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	a, _ := setupOrg(e, b)
	conv := openDM(e, a, b)
	wsB := b.connectWS()
	sendText(e, a, conv, "ก่อนหลุด")
	first := wsB.waitFor("message.new", nil)
	lastSeq := int(first["seq"].(float64))

	// Network drop on the Android side.
	wsB.conn.CloseNow()
	<-wsB.closed
	for i := 1; i <= 3; i++ {
		sendText(e, a, conv, fmt.Sprintf("ระหว่างหลุด %d", i))
	}
	// Reconnect, then fetch everything after the last seen seq.
	wsB = b.connectWS()
	var missed []map[string]any
	if st := b.call("GET", fmt.Sprintf("/api/v1/conversations/%s/messages?after=%d", conv, lastSeq), nil, &missed); st != 200 {
		t.Fatal(st)
	}
	if len(missed) != 3 || missed[0]["body"] != "ระหว่างหลุด 1" || missed[2]["seq"].(float64) != 4 {
		t.Fatalf("resync: %v", missed)
	}
	sendText(e, a, conv, "หลังกลับมา")
	wsB.waitFor("message.new", func(d map[string]any) bool { return d["body"] == "หลังกลับมา" })
}

func TestConcurrentSendsKeepOrder(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	a, orgID := setupOrg(e, b)
	var g map[string]any
	a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": orgID, "name": "load", "memberIds": []string{b.id()}}, &g)
	gid := g["id"].(string)
	var wg sync.WaitGroup
	for _, c := range []*client{a, b} {
		for i := 0; i < 25; i++ {
			wg.Add(1)
			go func(c *client, i int) {
				defer wg.Done()
				sendText(e, c, gid, fmt.Sprintf("%s-%d", c.user["displayName"], i))
			}(c, i)
		}
	}
	wg.Wait()
	var msgs []map[string]any
	a.call("GET", "/api/v1/conversations/"+gid+"/messages?limit=200", nil, &msgs)
	if len(msgs) != 51 { // 50 + "created group" system message
		t.Fatalf("got %d messages", len(msgs))
	}
	for i, m := range msgs {
		if int(m["seq"].(float64)) != i+1 {
			t.Fatalf("seq gap at %d: %v", i, m["seq"])
		}
	}
}

func upload(e *env, c *client, conv, name string, content []byte) (int, map[string]any) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write(content)
	mw.Close()
	req, _ := http.NewRequest("POST", e.url+"/api/v1/files?conversationId="+conv, &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func download(e *env, c *client, id string) (int, []byte, http.Header) {
	req, _ := http.NewRequest("GET", e.url+"/api/v1/files/"+id, nil)
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b, resp.Header
}

func TestFileTransfer(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	outsider := e.register("Mallory", "windows")
	a, _ := setupOrg(e, b)
	conv := openDM(e, a, b)
	wsB := b.connectWS()

	content := []byte("%PDF-1.4 รายงานผลแล็บ " + strings.Repeat("x", 50000))
	st, f := upload(e, a, conv, "ผลแล็บ.pdf", content)
	if st != 201 || f["mime"] != "application/pdf" {
		t.Fatalf("upload: %d %v", st, f)
	}
	var msg map[string]any
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "file", "fileId": f["id"]}, &msg); st != 201 {
		t.Fatalf("send file msg: %d %v", st, msg)
	}
	ev := wsB.waitFor("message.new", func(d map[string]any) bool { return d["type"] == "file" })
	fileInfo := ev["file"].(map[string]any)
	st, data, hdr := download(e, b, fileInfo["id"].(string))
	if st != 200 || !bytes.Equal(data, content) {
		t.Fatalf("download by recipient: %d len=%d", st, len(data))
	}
	if !strings.Contains(hdr.Get("Content-Disposition"), "attachment") {
		t.Errorf("content-disposition: %s", hdr.Get("Content-Disposition"))
	}
	if st, _, _ := download(e, outsider, fileInfo["id"].(string)); st != 404 {
		t.Errorf("outsider download: %d", st)
	}
	// Someone else's file cannot be attached.
	if st := b.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "file", "fileId": f["id"]}, nil); st != 403 {
		t.Errorf("attach other's file: %d", st)
	}
	if st, _ := upload(e, a, conv, "virus.exe", []byte("MZ")); st != 415 {
		t.Errorf("blocked extension: %d", st)
	}
	if st, _ := upload(e, a, conv, "big.bin", make([]byte, (1<<20)+10)); st != 413 {
		t.Errorf("too large: %d", st)
	}
	if st, _ := upload(e, outsider, conv, "x.txt", []byte("x")); st != 404 {
		t.Errorf("outsider upload: %d", st)
	}
	// HTML is never served as HTML.
	st, h := upload(e, a, conv, "page.html", []byte("<script>alert(1)</script>"))
	if st != 201 {
		t.Fatal(st)
	}
	_, _, hdr = download(e, a, h["id"].(string))
	if hdr.Get("Content-Type") != "application/octet-stream" {
		t.Errorf("html served as %s", hdr.Get("Content-Type"))
	}
	// Recall removes the file.
	a.call("POST", "/api/v1/messages/"+msg["id"].(string)+"/recall", nil, nil)
	if st, _, _ := download(e, b, fileInfo["id"].(string)); st != 410 {
		t.Errorf("download after recall: %d", st)
	}
}

func TestNotificationsAndMeetings(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	a, orgID := setupOrg(e, b)
	wsA := a.connectWS()
	wsB := b.connectWS()

	start := time.Now().Add(5 * time.Minute).UnixMilli()
	var m map[string]any
	st := a.call("POST", "/api/v1/meetings", map[string]any{
		"orgId": orgID, "title": "ประชุมทีมพยาบาล", "location": "ห้องประชุม 2", "onlineUrl": "https://meet.example.org/scp-1",
		"startAt": start, "endAt": start + 3600_000, "participantIds": []string{b.id()},
	}, &m)
	if st != 201 {
		t.Fatalf("create meeting: %d %v", st, m)
	}
	mid := m["id"].(string)
	inv := wsB.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "meeting.invited" })
	if !strings.Contains(inv["body"].(string), "ประชุมทีมพยาบาล") {
		t.Errorf("invite body: %v", inv["body"])
	}
	if st := a.call("POST", "/api/v1/meetings", map[string]any{"orgId": orgID, "title": "x", "startAt": start, "endAt": start - 1}, nil); st != 400 {
		t.Errorf("end before start: %d", st)
	}
	if st := a.call("POST", "/api/v1/meetings", map[string]any{"orgId": orgID, "title": "x", "startAt": start, "endAt": start + 1, "onlineUrl": "javascript:alert(1)"}, nil); st != 400 {
		t.Errorf("bad url: %d", st)
	}
	var resp map[string]any
	if st := b.call("POST", "/api/v1/meetings/"+mid+"/respond", map[string]any{"response": "accepted"}, &resp); st != 200 || resp["myResponse"] != "accepted" {
		t.Fatalf("respond: %d %v", st, resp)
	}
	wsA.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "meeting.response" })

	// Reminder (meeting starts within the 10 minute lead).
	e.app.Server.RunRemindersOnce(context.Background())
	wsB.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "meeting.reminder" })
	wsA.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "meeting.reminder" })
	e.app.Server.RunRemindersOnce(context.Background()) // must not duplicate
	var nl map[string]any
	b.call("GET", "/api/v1/notifications", nil, &nl)
	reminders := 0
	for _, it := range nl["items"].([]any) {
		if it.(map[string]any)["type"] == "meeting.reminder" {
			reminders++
		}
	}
	if reminders != 1 {
		t.Errorf("reminders sent: %d", reminders)
	}
	if nl["unread"].(float64) < 2 {
		t.Errorf("unread count: %v", nl["unread"])
	}
	// Reschedule notifies participants.
	if st := a.call("PATCH", "/api/v1/meetings/"+mid, map[string]any{"startAt": start + 86400_000, "endAt": start + 90000_000}, nil); st != 200 {
		t.Fatalf("update meeting: %d", st)
	}
	wsB.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "meeting.updated" })
	if st := b.call("PATCH", "/api/v1/meetings/"+mid, map[string]any{"title": "hijack"}, nil); st != 403 {
		t.Errorf("non-organizer update: %d", st)
	}
	var list []map[string]any
	b.call("GET", "/api/v1/meetings", nil, &list)
	if len(list) != 1 {
		t.Errorf("meeting list: %d", len(list))
	}
	if st := a.call("POST", "/api/v1/meetings/"+mid+"/cancel", nil, nil); st != 200 {
		t.Fatal("cancel")
	}
	wsB.waitFor("notification.new", func(d map[string]any) bool { return d["type"] == "meeting.cancelled" })
	if st := b.call("POST", "/api/v1/notifications/read-all", nil, nil); st != 204 {
		t.Error("read all")
	}
	b.call("GET", "/api/v1/notifications?unread=1", nil, &nl)
	if nl["unread"].(float64) != 0 {
		t.Errorf("unread after read-all: %v", nl["unread"])
	}
}

func TestSessionRevokeKicksSocket(t *testing.T) {
	e := newEnv(t)
	win := e.register("Bob", "windows")
	android := e.login(win.user["email"].(string), "android")
	ws := android.connectWS()
	if st := win.call("DELETE", "/api/v1/me/sessions/"+android.session, nil, nil); st != 204 {
		t.Fatalf("revoke: %d", st)
	}
	select {
	case <-ws.closed:
	case <-time.After(5 * time.Second):
		t.Fatal("revoked session socket still open")
	}
	if st := android.call("GET", "/api/v1/me", nil, nil); st != 401 {
		t.Errorf("revoked token still valid: %d", st)
	}
	if st := e.call("", "POST", "/api/v1/auth/refresh", map[string]any{"refreshToken": android.refresh}, nil); st != 401 {
		t.Errorf("revoked refresh still valid: %d", st)
	}
	if st := win.call("GET", "/api/v1/me", nil, nil); st != 200 {
		t.Errorf("other device logged out: %d", st)
	}
}

func TestWebSocketRequiresAuth(t *testing.T) {
	e := newEnv(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, resp, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(e.url, "http")+"/ws", nil)
	if err == nil || resp == nil || resp.StatusCode != 401 {
		t.Fatalf("anonymous websocket should be rejected, err=%v", err)
	}
}
