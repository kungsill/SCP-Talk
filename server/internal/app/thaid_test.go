package app

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"scptalk/server/internal/config"
)

// fakeThaID stands in for DOPA's ThaID OAuth server. Each code maps to a
// national ID, delivered the way the code's prefix says: in the token
// response (ThaID's way), only in the id_token, or only from userinfo.
func fakeThaID(t *testing.T, pids map[string]string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v2/oauth2/token/":
			id, secret, ok := r.BasicAuth()
			if !ok || id != "client-1" || secret != "secret-1" {
				w.WriteHeader(401)
				w.Write([]byte(`{"error":"invalid_client"}`))
				return
			}
			r.ParseForm()
			code := r.PostForm.Get("code")
			pid, known := pids[code]
			if r.PostForm.Get("grant_type") != "authorization_code" || !known || !strings.HasSuffix(r.PostForm.Get("redirect_uri"), "/api/v1/auth/thaid/callback") {
				w.WriteHeader(400)
				w.Write([]byte(`{"error":"invalid_grant"}`))
				return
			}
			out := map[string]any{"access_token": "at-" + code, "token_type": "Bearer", "expires_in": 3600}
			switch {
			case strings.HasPrefix(code, "idt-"):
				claims, _ := json.Marshal(map[string]any{"sub": "x", "pid": pid})
				out["id_token"] = "e30." + base64.RawURLEncoding.EncodeToString(claims) + ".sig"
			case strings.HasPrefix(code, "info-"):
			default:
				out["pid"], out["given_name"], out["family_name"] = pid, "ทดสอบ", "ระบบ"
			}
			json.NewEncoder(w).Encode(out)
		case "/api/v2/oauth2/userinfo/":
			code := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer at-")
			if !strings.HasPrefix(code, "info-") {
				w.WriteHeader(401)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"pid": pids[code]})
		default:
			w.WriteHeader(404)
		}
	}))
}

// thaidBrowser follows nothing on its own, so each redirect can be checked.
func thaidBrowser(t *testing.T) *http.Client {
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func get(t *testing.T, c *http.Client, u string) *http.Response {
	t.Helper()
	resp, err := c.Get(u)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	return resp
}

// startThaID opens the sign-in and returns the state ThaID would echo back.
func startThaID(t *testing.T, e *env, c *http.Client, fake string) string {
	t.Helper()
	resp := get(t, c, e.url+"/api/v1/auth/thaid/start?next=/chats")
	loc := resp.Header.Get("Location")
	if resp.StatusCode != 302 || !strings.HasPrefix(loc, fake+"/api/v2/oauth2/auth/?") {
		t.Fatalf("start: %d %s", resp.StatusCode, loc)
	}
	u, _ := url.Parse(loc)
	q := u.Query()
	if q.Get("client_id") != "client-1" || q.Get("response_type") != "code" || !strings.Contains(q.Get("scope"), "pid") || q.Get("state") == "" ||
		q.Get("redirect_uri") != "http://127.0.0.1/api/v1/auth/thaid/callback" {
		t.Fatalf("authorize query: %v", q)
	}
	return q.Get("state")
}

func loginReason(t *testing.T, resp *http.Response) string {
	t.Helper()
	loc := resp.Header.Get("Location")
	if resp.StatusCode != 303 || !strings.HasPrefix(loc, "/login?thaid=") {
		t.Fatalf("expected a return to the login page, got %d %s", resp.StatusCode, loc)
	}
	return strings.TrimPrefix(loc, "/login?thaid=")
}

func TestThaIDLogin(t *testing.T) {
	a, b, stranger := nid("110170023070"), nid("310050012345"), nid("510050012345")
	fake := fakeThaID(t, map[string]string{"c-a": a, "idt-a": a, "info-a": a, "c-b": b, "c-stranger": stranger, "c-junk": "12345"})
	defer fake.Close()
	e := newEnv(t, func(c *config.Config) {
		c.ThaIDClientID, c.ThaIDClientSecret, c.ThaIDBase = "client-1", "secret-1", fake.URL
		c.ThaIDRedirect = "http://127.0.0.1/api/v1/auth/thaid/callback"
	})
	_, orgID := setupOrg(e)
	e.importStaff(orgID, time.Now(), a, b)

	var info map[string]any
	e.call("", "GET", "/api/v1/server-info", nil, &info)
	if info["thaid"] != true {
		t.Fatalf("server-info does not offer ThaID: %v", info["thaid"])
	}

	signIn := func(t *testing.T, code string) map[string]any {
		t.Helper()
		c := thaidBrowser(t)
		state := startThaID(t, e, c, fake.URL)
		resp := get(t, c, e.url+"/api/v1/auth/thaid/callback?code="+code+"&state="+url.QueryEscape(state))
		if resp.StatusCode != 303 || resp.Header.Get("Location") != "/chats" {
			t.Fatalf("callback: %d %s", resp.StatusCode, resp.Header.Get("Location"))
		}
		// The page then restores the session from the refresh cookie, as after any reload.
		req, _ := http.NewRequest("POST", e.url+"/api/v1/auth/web/refresh", nil)
		req.Header.Set("X-SCP-Web", "1")
		r2, err := c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer r2.Body.Close()
		var out map[string]any
		json.NewDecoder(r2.Body).Decode(&out)
		if r2.StatusCode != 200 || out["accessToken"] == "" {
			t.Fatalf("session after ThaID: %d %v", r2.StatusCode, out)
		}
		return out["user"].(map[string]any)
	}

	userA := signIn(t, "c-a")
	t.Run("the national ID finds the same account as a password login", func(t *testing.T) {
		st, resp, _ := e.idLogin(a, tempPW)
		if st != 200 || resp["user"].(map[string]any)["id"] != userA["id"] {
			t.Fatalf("ThaID matched another account: %v vs %v", userA["id"], resp["user"])
		}
		if signIn(t, "c-b")["id"] == userA["id"] {
			t.Fatal("two people got one account")
		}
	})

	t.Run("pid from the id_token or userinfo also works", func(t *testing.T) {
		for _, code := range []string{"idt-a", "info-a"} {
			if signIn(t, code)["id"] != userA["id"] {
				t.Fatalf("%s: wrong account", code)
			}
		}
	})

	t.Run("started on the meeting site, ThaID hands the person over to it", func(t *testing.T) {
		e.app.Server.Cfg.MeetingURL = "https://meeting.example"
		defer func() { e.app.Server.Cfg.MeetingURL = "" }()
		c := thaidBrowser(t)
		resp := get(t, c, e.url+"/api/v1/auth/thaid/start?site=meeting&next=/meetings")
		u, _ := url.Parse(resp.Header.Get("Location"))
		resp = get(t, c, e.url+"/api/v1/auth/thaid/callback?code=c-a&state="+url.QueryEscape(u.Query().Get("state")))
		loc := resp.Header.Get("Location")
		if resp.StatusCode != 303 || !strings.HasPrefix(loc, "https://meeting.example/handoff#code=") {
			t.Fatalf("callback: %d %s", resp.StatusCode, loc)
		}
		// The meeting site trades the one-time code for its own session.
		req, _ := http.NewRequest("POST", e.url+"/api/v1/auth/web/handoff", strings.NewReader(`{"code":"`+strings.TrimPrefix(loc, "https://meeting.example/handoff#code=")+`"}`))
		req.Header.Set("X-SCP-Web", "1")
		req.Header.Set("Content-Type", "application/json")
		r2, err := thaidBrowser(t).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer r2.Body.Close()
		var out map[string]any
		json.NewDecoder(r2.Body).Decode(&out)
		if r2.StatusCode != 200 || out["user"].(map[string]any)["id"] != userA["id"] || out["next"] != "/meetings" {
			t.Fatalf("handoff: %d %v", r2.StatusCode, out)
		}
	})

	t.Run("refused cases go back to the login page with a reason", func(t *testing.T) {
		c := thaidBrowser(t)
		state := startThaID(t, e, c, fake.URL)
		if r := loginReason(t, get(t, c, e.url+"/api/v1/auth/thaid/callback?code=c-a&state=forged")); r != "expired" {
			t.Fatalf("forged state: %s", r)
		}
		// The state is single use: the cookie was cleared by the previous try.
		if r := loginReason(t, get(t, c, e.url+"/api/v1/auth/thaid/callback?code=c-a&state="+url.QueryEscape(state))); r != "expired" {
			t.Fatalf("reused state: %s", r)
		}
		if r := loginReason(t, get(t, thaidBrowser(t), e.url+"/api/v1/auth/thaid/callback?code=c-a&state="+url.QueryEscape(state))); r != "expired" {
			t.Fatalf("no cookie: %s", r)
		}
		for code, want := range map[string]string{"c-stranger": "not_found", "c-junk": "failed", "unknown-code": "failed"} {
			c := thaidBrowser(t)
			state := startThaID(t, e, c, fake.URL)
			if r := loginReason(t, get(t, c, e.url+"/api/v1/auth/thaid/callback?code="+code+"&state="+url.QueryEscape(state))); r != want {
				t.Fatalf("%s: %s, want %s", code, r, want)
			}
		}
		c = thaidBrowser(t)
		startThaID(t, e, c, fake.URL)
		if r := loginReason(t, get(t, c, e.url+"/api/v1/auth/thaid/callback?error=access_denied")); r != "cancelled" {
			t.Fatalf("cancelled at ThaID: %s", r)
		}
	})

	t.Run("a disabled account is refused", func(t *testing.T) {
		if _, err := e.app.Server.DB.Exec(t.Context(), `UPDATE users SET disabled = TRUE WHERE id = ?`, userA["id"]); err != nil {
			t.Fatal(err)
		}
		c := thaidBrowser(t)
		state := startThaID(t, e, c, fake.URL)
		if r := loginReason(t, get(t, c, e.url+"/api/v1/auth/thaid/callback?code=c-a&state="+url.QueryEscape(state))); r != "disabled" {
			t.Fatalf("disabled: %s", r)
		}
	})

	t.Run("an unsafe next path is replaced", func(t *testing.T) {
		c := thaidBrowser(t)
		resp := get(t, c, e.url+"/api/v1/auth/thaid/start?next=//evil.example")
		u, _ := url.Parse(resp.Header.Get("Location"))
		resp = get(t, c, e.url+"/api/v1/auth/thaid/callback?code=c-b&state="+url.QueryEscape(u.Query().Get("state")))
		if resp.Header.Get("Location") != "/" {
			t.Fatalf("next: %s", resp.Header.Get("Location"))
		}
	})
}

func TestThaIDNotConfigured(t *testing.T) {
	e := newEnv(t)
	var info map[string]any
	e.call("", "GET", "/api/v1/server-info", nil, &info)
	if info["thaid"] != false {
		t.Fatalf("thaid offered without keys: %v", info["thaid"])
	}
	if r := loginReason(t, get(t, thaidBrowser(t), e.url+"/api/v1/auth/thaid/start")); r != "not_configured" {
		t.Fatalf("start without keys: %s", r)
	}
}
