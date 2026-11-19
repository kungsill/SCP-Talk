package app

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"scptalk/server/internal/config"
)

const lkSecret = "livekit-test-secret-0123456789abcdef"

func withMedia(c *config.Config) {
	c.LiveKitURL = "wss://media.example.test"
	c.LiveKitKey = "test-key"
	c.LiveKitSecret = lkSecret
}

// webCall sends a JSON request with an optional cookie jar header and returns the response.
func (e *env) webCall(method, path string, body any, cookie string, webHeader bool) (*http.Response, map[string]any) {
	e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, e.url+path, rd)
	req.Header.Set("Content-Type", "application/json")
	if webHeader {
		req.Header.Set("X-SCP-Web", "1")
	}
	if cookie != "" {
		req.Header.Set("Cookie", "scp_refresh="+cookie)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	out := map[string]any{}
	data, _ := io.ReadAll(resp.Body)
	json.Unmarshal(data, &out)
	return resp, out
}

func refreshCookie(resp *http.Response) *http.Cookie {
	for _, c := range resp.Cookies() {
		if c.Name == "scp_refresh" {
			return c
		}
	}
	return nil
}

func TestWebCookieSession(t *testing.T) {
	e := newEnv(t)
	a := e.register("Alice", "windows")
	creds := map[string]any{"email": a.user["email"], "password": "Passw0rd!"}
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/login", creds, "", false); resp.StatusCode != 403 {
		t.Fatal("web login without header must be refused", resp.StatusCode)
	}
	resp, body := e.webCall("POST", "/api/v1/auth/web/login", creds, "", true)
	if resp.StatusCode != 200 || body["accessToken"] == nil {
		t.Fatal(resp.StatusCode, body)
	}
	if _, leaked := body["refreshToken"]; leaked {
		t.Fatal("refresh token must not appear in the web response body")
	}
	c := refreshCookie(resp)
	if c == nil || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || c.Path != "/api/v1/auth/web" {
		t.Fatalf("bad cookie %+v", c)
	}
	if st := e.call(body["accessToken"].(string), "GET", "/api/v1/me", nil, nil); st != 200 {
		t.Fatal("access token unusable", st)
	}
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/refresh", nil, c.Value, false); resp.StatusCode != 403 {
		t.Fatal("refresh without header must be refused", resp.StatusCode)
	}
	resp2, body2 := e.webCall("POST", "/api/v1/auth/web/refresh", nil, c.Value, true)
	c2 := refreshCookie(resp2)
	if resp2.StatusCode != 200 || c2 == nil || c2.Value == c.Value || body2["accessToken"] == nil {
		t.Fatal("refresh did not rotate", resp2.StatusCode, body2)
	}
	// Replaying the rotated cookie is treated as theft and kills the session.
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/refresh", nil, c.Value, true); resp.StatusCode != 401 {
		t.Fatal("replay accepted", resp.StatusCode)
	}
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/refresh", nil, c2.Value, true); resp.StatusCode != 401 {
		t.Fatal("session survived replay", resp.StatusCode)
	}
	// Logout revokes.
	resp3, _ := e.webCall("POST", "/api/v1/auth/web/login", creds, "", true)
	c3 := refreshCookie(resp3)
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/logout", nil, c3.Value, true); resp.StatusCode != 204 {
		t.Fatal(resp.StatusCode)
	}
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/refresh", nil, c3.Value, true); resp.StatusCode != 401 {
		t.Fatal("logout did not revoke", resp.StatusCode)
	}
}

func TestWebRegister(t *testing.T) {
	e := newEnv(t)
	body := map[string]any{"email": "new-" + randHex(3) + "@scp.local", "password": "Passw0rd!", "displayName": "Web User"}
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/register", body, "", false); resp.StatusCode != 403 {
		t.Fatal("register without header", resp.StatusCode)
	}
	resp, out := e.webCall("POST", "/api/v1/auth/web/register", body, "", true)
	if resp.StatusCode != 200 || refreshCookie(resp) == nil || out["accessToken"] == nil {
		t.Fatal(resp.StatusCode, out)
	}
	if _, leaked := out["refreshToken"]; leaked {
		t.Fatal("refresh token in body")
	}
	if resp, out := e.webCall("POST", "/api/v1/auth/web/register", body, "", true); resp.StatusCode != 409 {
		t.Fatal("duplicate email", resp.StatusCode, out)
	}
	body["email"], body["password"] = "weak-"+randHex(3)+"@scp.local", "short"
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/register", body, "", true); resp.StatusCode != 400 {
		t.Fatal("weak password accepted", resp.StatusCode)
	}
}

func TestWebHandoff(t *testing.T) {
	e := newEnv(t, func(c *config.Config) { c.PublicURL = "https://talk.example.test" })
	a := e.register("Alice", "android")
	for _, bad := range []string{"//evil.example", "https://evil.example", "/api/v1/me", "/x\\y", "/a#b"} {
		if st := a.call("POST", "/api/v1/web-handoff", map[string]any{"next": bad}, nil); st != 400 {
			t.Fatalf("next %q accepted: %d", bad, st)
		}
	}
	var h map[string]any
	if st := a.call("POST", "/api/v1/web-handoff", map[string]any{"next": "/meet/abc"}, &h); st != 201 {
		t.Fatal(st, h)
	}
	if !strings.HasPrefix(h["url"].(string), "https://talk.example.test/handoff#code=") {
		t.Fatal(h)
	}
	code := strings.TrimPrefix(h["path"].(string), "/handoff#code=")
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/handoff", map[string]any{"code": code}, "", false); resp.StatusCode != 403 {
		t.Fatal("handoff without header", resp.StatusCode)
	}
	resp, body := e.webCall("POST", "/api/v1/auth/web/handoff", map[string]any{"code": code}, "", true)
	if resp.StatusCode != 200 || body["next"] != "/meet/abc" || refreshCookie(resp) == nil {
		t.Fatal(resp.StatusCode, body)
	}
	if body["user"].(map[string]any)["id"] != a.id() {
		t.Fatal("wrong user")
	}
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/handoff", map[string]any{"code": code}, "", true); resp.StatusCode != 401 {
		t.Fatal("handoff code reused", resp.StatusCode)
	}
	// A code is useless once the app session that created it is revoked.
	a.call("POST", "/api/v1/web-handoff", map[string]any{"next": "/"}, &h)
	code = strings.TrimPrefix(h["path"].(string), "/handoff#code=")
	if st := a.call("POST", "/api/v1/auth/logout", nil, nil); st != 204 {
		t.Fatal(st)
	}
	if resp, _ := e.webCall("POST", "/api/v1/auth/web/handoff", map[string]any{"code": code}, "", true); resp.StatusCode != 401 {
		t.Fatal("handoff from revoked session", resp.StatusCode)
	}
}

func TestMeetingJoinToken(t *testing.T) {
	e := newEnv(t, withMedia)
	b := e.register("Bob", "android")
	outsider := e.register("Eve", "windows")
	a, org := setupOrg(e, b, outsider)
	start := time.Now().Add(5 * time.Minute).UnixMilli()
	var m map[string]any
	if st := a.call("POST", "/api/v1/meetings", map[string]any{"orgId": org, "title": "Ward round", "startAt": start, "endAt": start + 3600_000, "participantIds": []string{b.id()}}, &m); st != 201 {
		t.Fatal(st, m)
	}
	path := "/api/v1/meetings/" + m["id"].(string) + "/join"
	var j map[string]any
	if st := b.call("POST", path, nil, &j); st != 200 {
		t.Fatal(st, j)
	}
	if j["serverUrl"] != "wss://media.example.test" || j["room"] != "scp-"+m["id"].(string) {
		t.Fatal(j)
	}
	var claims jwt.MapClaims
	tok, err := jwt.ParseWithClaims(j["token"].(string), &claims, func(*jwt.Token) (any, error) { return []byte(lkSecret), nil }, jwt.WithValidMethods([]string{"HS256"}))
	if err != nil || !tok.Valid {
		t.Fatal(err)
	}
	video := claims["video"].(map[string]any)
	if claims["iss"] != "test-key" || claims["sub"] != b.id() || claims["name"] != "Bob" || video["room"] != j["room"] || video["roomJoin"] != true {
		t.Fatal(claims)
	}
	if exp, _ := claims.GetExpirationTime(); time.Until(exp.Time) > 11*time.Minute {
		t.Fatal("token lives too long", exp)
	}
	// Same organization but not invited.
	if st := outsider.call("POST", path, nil, nil); st != 404 {
		t.Fatal("uninvited member joined", st)
	}
	// Removed from the organization: invitation no longer grants access.
	if st := a.call("DELETE", "/api/v1/orgs/"+org+"/members/"+b.id(), nil, nil); st != 204 && st != 200 {
		t.Fatal("remove member", st)
	}
	if st := b.call("POST", path, nil, nil); st != 404 {
		t.Fatal("removed member joined", st)
	}
	// Not yet open, ended, cancelled.
	var later, past map[string]any
	far := time.Now().Add(2 * time.Hour).UnixMilli()
	a.call("POST", "/api/v1/meetings", map[string]any{"orgId": org, "title": "Later", "startAt": far, "endAt": far + 1000}, &later)
	if st := a.call("POST", "/api/v1/meetings/"+later["id"].(string)+"/join", nil, nil); st != 409 {
		t.Fatal("joined too early", st)
	}
	old := time.Now().Add(-3 * time.Hour).UnixMilli()
	a.call("POST", "/api/v1/meetings", map[string]any{"orgId": org, "title": "Past", "startAt": old, "endAt": old + 1000}, &past)
	if st := a.call("POST", "/api/v1/meetings/"+past["id"].(string)+"/join", nil, nil); st != 409 {
		t.Fatal("joined ended meeting", st)
	}
	a.call("POST", "/api/v1/meetings/"+m["id"].(string)+"/cancel", nil, nil)
	if st := a.call("POST", path, nil, nil); st != 409 {
		t.Fatal("joined cancelled meeting", st)
	}
}

func TestMeetingJoinUnconfigured(t *testing.T) {
	e := newEnv(t)
	a, org := setupOrg(e)
	start := time.Now().UnixMilli()
	var m map[string]any
	a.call("POST", "/api/v1/meetings", map[string]any{"orgId": org, "title": "x", "startAt": start, "endAt": start + 60000}, &m)
	if st := a.call("POST", "/api/v1/meetings/"+m["id"].(string)+"/join", nil, nil); st != 503 {
		t.Fatal(st)
	}
}

func TestWebStaticServing(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "assets"), 0o755)
	os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html><title>SCP</title>"), 0o644)
	os.WriteFile(filepath.Join(dir, "assets", "app-1.js"), []byte("console.log(1)"), 0o644)
	os.WriteFile(filepath.Join(dir, "assets", "pdf.worker-1.mjs"), []byte("export {}"), 0o644)
	os.WriteFile(filepath.Join(dir, ".env"), []byte("SECRET"), 0o644)
	os.MkdirAll(filepath.Join(dir, "stickers", "noto"), 0o755)
	os.WriteFile(filepath.Join(dir, "stickers", "noto", "1f602.webp"), []byte("RIFF"), 0o644)
	e := newEnv(t, withMedia, func(c *config.Config) { c.WebDir = dir })
	get := func(p string) (*http.Response, string) {
		resp, err := http.Get(e.url + p)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp, string(b)
	}
	resp, body := get("/meet/123")
	if resp.StatusCode != 200 || !strings.Contains(body, "<title>SCP</title>") {
		t.Fatal("SPA fallback", resp.StatusCode, body)
	}
	csp := resp.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "script-src 'self'") || !strings.Contains(csp, "wss://media.example.test") || !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Fatal(csp)
	}
	// Only the attendance page (face scan) may run WebAssembly.
	if strings.Contains(csp, "wasm-unsafe-eval") {
		t.Fatal("WebAssembly allowed outside attendance", csp)
	}
	if r, _ := get("/attendance"); !strings.Contains(r.Header.Get("Content-Security-Policy"), "script-src 'self' 'wasm-unsafe-eval'") {
		t.Fatal("attendance page needs WebAssembly for the face scan", r.Header.Get("Content-Security-Policy"))
	}
	if !strings.Contains(resp.Header.Get("Permissions-Policy"), "camera=(self)") {
		t.Fatal(resp.Header)
	}
	resp, body = get("/assets/app-1.js")
	if resp.StatusCode != 200 || body != "console.log(1)" || !strings.Contains(resp.Header.Get("Cache-Control"), "immutable") {
		t.Fatal("asset", resp.StatusCode, resp.Header)
	}
	if resp, body := get("/assets/pdf.worker-1.mjs"); resp.StatusCode != 200 || body != "export {}" || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/javascript") {
		t.Fatal("PDF module worker must be served as JavaScript", resp.StatusCode, resp.Header)
	}
	// Stickers never change once published, so phones keep them for a month.
	if resp, _ := get("/stickers/noto/1f602.webp"); resp.StatusCode != 200 || !strings.Contains(resp.Header.Get("Cache-Control"), "max-age=2592000") {
		t.Fatal("sticker cache", resp.StatusCode, resp.Header.Get("Cache-Control"))
	}
	for _, p := range []string{"/assets/missing.js", "/.env", "/../go.mod"} {
		if resp, body := get(p); resp.StatusCode == 200 && body != "" && !strings.Contains(body, "<title>SCP</title>") {
			t.Fatalf("%s leaked %q", p, body)
		}
	}
	if resp, _ := get("/assets/missing.js"); resp.StatusCode != 404 {
		t.Fatal("missing asset", resp.StatusCode)
	}
	if resp, body := get("/api/v1/nope"); resp.StatusCode != 404 || strings.Contains(body, "<title>") {
		t.Fatal("API path fell through to page", resp.StatusCode)
	}
	if resp, _ := get("/healthz"); resp.StatusCode != 200 {
		t.Fatal("healthz shadowed", resp.StatusCode)
	}
}

func TestOfficeServing(t *testing.T) {
	web := t.TempDir()
	os.WriteFile(filepath.Join(web, "index.html"), []byte("<!doctype html><title>SCP</title>"), 0o644)
	office := t.TempDir()
	os.MkdirAll(filepath.Join(office, "word"), 0o755)
	os.WriteFile(filepath.Join(office, "word", "index.html"), []byte("<!doctype html><title>WordSCP</title>"), 0o644)
	os.WriteFile(filepath.Join(office, "word", "app-0123456789abcdef_bg.wasm"), []byte("\x00asm-plain"), 0o644)
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	zw.Write([]byte("\x00asm-plain"))
	zw.Close()
	os.WriteFile(filepath.Join(office, "word", "app-0123456789abcdef_bg.wasm.gz"), gz.Bytes(), 0o644)
	os.WriteFile(filepath.Join(office, "word", ".secret"), []byte("SECRET"), 0o644)
	os.WriteFile(filepath.Join(office, "outside.txt"), []byte("OUTSIDE"), 0o644)
	e := newEnv(t, func(c *config.Config) { c.WebDir = web; c.OfficeDir = office })
	get := func(p string, gzipOK bool) (*http.Response, string) {
		req, _ := http.NewRequest("GET", e.url+p, nil)
		if gzipOK {
			req.Header.Set("Accept-Encoding", "gzip")
		} else {
			req.Header.Set("Accept-Encoding", "identity")
		}
		resp, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp, string(b)
	}

	// The app page may run WebAssembly and be framed by SCP Talk itself, nobody else.
	resp, body := get("/office/word/", false)
	if resp.StatusCode != 200 || !strings.Contains(body, "WordSCP") {
		t.Fatal("office page", resp.StatusCode, body)
	}
	csp := resp.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "'wasm-unsafe-eval'") || !strings.Contains(csp, "frame-ancestors 'self'") || strings.Contains(csp, "unsafe-inline' 'self'; script") {
		t.Fatal("office CSP", csp)
	}
	if resp.Header.Get("X-Frame-Options") != "SAMEORIGIN" {
		t.Fatal("frame option", resp.Header.Get("X-Frame-Options"))
	}
	// The ordinary pages stay unframeable and without WebAssembly.
	if resp, _ := get("/drive", false); strings.Contains(resp.Header.Get("Content-Security-Policy"), "wasm-unsafe-eval") || resp.Header.Get("X-Frame-Options") != "DENY" {
		t.Fatal("main page loosened", resp.Header)
	}

	resp, body = get("/office/word/app-0123456789abcdef_bg.wasm", false)
	if resp.StatusCode != 200 || body != "\x00asm-plain" || resp.Header.Get("Content-Type") != "application/wasm" || !strings.Contains(resp.Header.Get("Cache-Control"), "immutable") {
		t.Fatal("wasm", resp.StatusCode, resp.Header)
	}
	// Files without a content hash in the name (the bridge, boot.js) are checked every time,
	// so an updated bridge reaches browsers that already have the app.
	os.WriteFile(filepath.Join(office, "word", "scp-office.js"), []byte("// bridge"), 0o644)
	if resp, _ := get("/office/word/scp-office.js", false); resp.StatusCode != 200 || strings.Contains(resp.Header.Get("Cache-Control"), "immutable") {
		t.Fatal("bridge cached forever", resp.Header.Get("Cache-Control"))
	}
	// Precompressed copy for browsers that accept gzip (13 MB -> ~5 MB on 4G).
	resp, body = get("/office/word/app-0123456789abcdef_bg.wasm", true)
	if resp.Header.Get("Content-Encoding") != "gzip" || resp.Header.Get("Content-Type") != "application/wasm" || body != gz.String() {
		t.Fatal("gzip wasm", resp.Header)
	}
	// The website learns which apps are installed (only word here).
	var info struct {
		OfficeApps []string `json:"officeApps"`
	}
	if _, body := get("/api/v1/server-info", false); json.Unmarshal([]byte(body), &info) != nil || len(info.OfficeApps) != 1 || info.OfficeApps[0] != "word" {
		t.Fatalf("server-info officeApps: %s", body)
	}
	for _, p := range []string{"/office/word/.secret", "/office/word/../outside.txt", "/office/nope/", "/office/word/missing.js"} {
		if resp, body := get(p, false); resp.StatusCode == 200 || strings.Contains(body, "SECRET") || strings.Contains(body, "OUTSIDE") {
			t.Fatalf("%s: %d %q", p, resp.StatusCode, body)
		}
	}
}
