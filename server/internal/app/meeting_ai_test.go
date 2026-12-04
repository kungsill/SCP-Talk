package app

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// What was said in a meeting: each person's browser sends its own sentences;
// people in the meeting read them; the organizer can switch it off or delete
// it; guests let into the room add theirs too.
func TestMeetingTranscript(t *testing.T) {
	e, _ := newMediaEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	host, org := setupOrg(e, bob, carol)
	mid := liveMeeting(e, host, org, bob)
	base := "/api/v1/meetings/" + mid

	say := func(c *client, text string) int {
		return c.call("POST", base+"/transcript", map[string]any{"text": text}, nil)
	}
	// Nobody has an AI app connected: nothing is transcribed, and the room is told so.
	var m map[string]any
	if host.call("GET", base, nil, &m); m["aiLinked"] != false {
		t.Fatal("aiLinked without any AI app", m["aiLinked"])
	}
	if st := say(host, "ยังไม่มีใครต่อ AI"); st != 409 {
		t.Fatal("line kept with no AI app connected", st)
	}
	// Once someone invited connects their AI app, speech is turned into text.
	linkAI(e, bob)
	if host.call("GET", base, nil, &m); m["aiLinked"] != true {
		t.Fatal("aiLinked after Bob connected", m["aiLinked"])
	}
	if st := say(host, "  เริ่มประชุม   วาระที่ 1  "); st != 204 {
		t.Fatal("host line", st)
	}
	if st := say(bob, "รับทราบครับ"); st != 204 {
		t.Fatal("bob line", st)
	}
	if st := say(carol, "ไม่ได้อยู่ในห้องนี้"); st != 404 {
		t.Fatal("someone not in the meeting wrote to it", st)
	}
	if st := say(bob, "   "); st != 400 {
		t.Fatal("empty line", st)
	}
	var tr struct {
		Transcribe bool `json:"transcribe"`
		Lines      []struct {
			Speaker string `json:"speaker"`
			Text    string `json:"text"`
			Guest   bool   `json:"guest"`
		} `json:"lines"`
		Summary *struct {
			Text string `json:"text"`
			Via  string `json:"via"`
		} `json:"summary"`
	}
	if st := bob.call("GET", base+"/transcript", nil, &tr); st != 200 || !tr.Transcribe || len(tr.Lines) != 2 || tr.Lines[0].Text != "เริ่มประชุม วาระที่ 1" || tr.Lines[1].Speaker != "Bob" {
		t.Fatal("read", st, tr)
	}
	if st := carol.call("GET", base+"/transcript", nil, nil); st != 404 {
		t.Fatal("outsider read the transcript", st)
	}

	// The summary: hosts write it, everyone in the meeting reads it.
	if st := bob.call("PUT", base+"/summary", map[string]any{"text": "สรุป"}, nil); st != 403 {
		t.Fatal("member saved the summary", st)
	}
	if st := host.call("PUT", base+"/summary", map[string]any{"text": "มติ: เห็นชอบ"}, nil); st != 200 {
		t.Fatal("summary", st)
	}
	bob.call("GET", base+"/transcript", nil, &tr)
	if tr.Summary == nil || tr.Summary.Text != "มติ: เห็นชอบ" || tr.Summary.Via != "web" {
		t.Fatal("summary read", tr.Summary)
	}

	// The organizer switches transcription off for the room.
	if st := host.call("PATCH", base+"/room", map[string]any{"transcribe": false}, nil); st != 200 {
		t.Fatal("switch off", st)
	}
	bob.call("GET", base, nil, &m)
	if m["transcribe"] != false {
		t.Fatal("meeting still says transcribing", m["transcribe"])
	}
	if st := say(bob, "หลังปิด"); st != 409 {
		t.Fatal("line after switching off", st)
	}
	host.call("PATCH", base+"/room", map[string]any{"transcribe": true}, nil)

	// A guest let in through the link adds their own lines, under their name.
	var link struct {
		Token string `json:"token"`
	}
	host.call("POST", base+"/guest-link", nil, &link)
	host.call("PATCH", base+"/guest-link", map[string]any{"autoAdmit": true}, nil)
	anon := &client{e: e}
	g := "/api/v1/guest/meetings/" + link.Token
	var info map[string]any
	anon.call("GET", g, nil, &info)
	if info["transcribe"] != true || info["aiLinked"] != true {
		t.Fatal("guest page does not know about transcription", info)
	}
	var pass struct {
		GuestID string `json:"guestId"`
		Secret  string `json:"secret"`
	}
	if st := anon.call("POST", g+"/join", map[string]any{"name": "คุณแขก"}, &pass); st != 200 {
		t.Fatal("guest join", st)
	}
	if st := anon.call("POST", g+"/transcript", map[string]any{"guestId": pass.GuestID, "secret": "wrong", "text": "x"}, nil); st != 404 {
		t.Fatal("guest line with a wrong secret", st)
	}
	if st := anon.call("POST", g+"/transcript", map[string]any{"guestId": pass.GuestID, "secret": pass.Secret, "text": "ขอบคุณที่เชิญครับ"}, nil); st != 204 {
		t.Fatal("guest line", st)
	}
	bob.call("GET", base+"/transcript", nil, &tr)
	last := tr.Lines[len(tr.Lines)-1]
	if !last.Guest || last.Speaker != "คุณแขก (แขก)" {
		t.Fatal("guest line read", last)
	}

	// Only the organizer deletes it all.
	if st := bob.call("DELETE", base+"/transcript", nil, nil); st != 403 {
		t.Fatal("member deleted the transcript", st)
	}
	var del map[string]any
	if st := host.call("DELETE", base+"/transcript", nil, &del); st != 200 || del["deleted"] != float64(3) {
		t.Fatal("delete", st, del)
	}
}

// ---------- AI apps through /mcp ----------

type oauthApp struct {
	e        *env
	clientID string
	redirect string
}

func noFollow() *http.Client {
	return &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func pkce() (verifier, challenge string) {
	verifier = randHex(32)
	sum := sha256.Sum256([]byte(verifier))
	return verifier, base64.RawURLEncoding.EncodeToString(sum[:])
}

func (a *oauthApp) token(form url.Values) (int, map[string]any) {
	resp, err := http.PostForm(a.e.url+"/oauth/token", form)
	if err != nil {
		a.e.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

// connect runs the whole sign-in as an AI app would, with person c approving.
func (a *oauthApp) connect(c *client) (access, refresh string) {
	t := a.e.t
	t.Helper()
	verifier, challenge := pkce()
	q := url.Values{"response_type": {"code"}, "client_id": {a.clientID}, "redirect_uri": {a.redirect}, "code_challenge": {challenge},
		"code_challenge_method": {"S256"}, "state": {"st-1"}, "resource": {a.e.url + "/mcp"}}
	resp, err := noFollow().Get(a.e.url + "/oauth/authorize?" + q.Encode())
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	loc, _ := url.Parse(resp.Header.Get("Location"))
	if resp.StatusCode != 302 || loc.Path != "/connect" || loc.Query().Get("req") == "" {
		t.Fatalf("authorize: %d %s", resp.StatusCode, resp.Header.Get("Location"))
	}
	req := "/api/v1/oauth/requests/" + loc.Query().Get("req")
	var shown map[string]string
	if st := c.call("GET", req, nil, &shown); st != 200 || shown["clientName"] != "Claude" || shown["redirectHost"] != "claude.ai" {
		t.Fatal("consent page", st, shown)
	}
	var ok map[string]string
	if st := c.call("POST", req, map[string]any{"approve": true}, &ok); st != 200 {
		t.Fatal("approve", st)
	}
	back, _ := url.Parse(ok["redirect"])
	if !strings.HasPrefix(ok["redirect"], a.redirect+"?") || back.Query().Get("state") != "st-1" || back.Query().Get("code") == "" {
		t.Fatal("redirect back", ok)
	}
	if st := c.call("POST", req, map[string]any{"approve": true}, nil); st != 404 {
		t.Fatal("request approved twice", st)
	}
	code := back.Query().Get("code")
	form := url.Values{"grant_type": {"authorization_code"}, "code": {code}, "client_id": {a.clientID}, "redirect_uri": {a.redirect}, "code_verifier": {verifier}}
	st, tok := a.token(form)
	if st != 200 || tok["token_type"] != "Bearer" || tok["access_token"] == "" || tok["refresh_token"] == "" {
		t.Fatal("token", st, tok)
	}
	if st, _ := a.token(form); st != 400 {
		t.Fatal("code used twice", st)
	}
	return tok["access_token"].(string), tok["refresh_token"].(string)
}

type mcpReply struct {
	status int
	header http.Header
	body   map[string]any
}

func mcp(e *env, token string, msg map[string]any) mcpReply {
	e.t.Helper()
	msg["jsonrpc"] = "2.0"
	b, _ := json.Marshal(msg)
	req, _ := http.NewRequest("POST", e.url+"/mcp", strings.NewReader(string(b)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	r := mcpReply{status: resp.StatusCode, header: resp.Header}
	if len(data) > 0 {
		json.Unmarshal(data, &r.body)
	}
	return r
}

// linkAI turns the meeting site on and connects an AI app for person c.
func linkAI(e *env, c *client) {
	e.t.Helper()
	e.app.Server.Cfg.MeetingURL = e.url
	cb := "https://claude.ai/api/mcp/auth_callback"
	var reg map[string]any
	if st := e.call("", "POST", "/oauth/register", map[string]any{"client_name": "Claude", "redirect_uris": []string{cb}}, &reg); st != 201 {
		e.t.Fatal("register", st, reg)
	}
	(&oauthApp{e: e, clientID: reg["client_id"].(string), redirect: cb}).connect(c)
}

// toolText calls a tool and returns its text and whether it was an error.
func toolText(e *env, token, name string, args map[string]any) (string, bool) {
	e.t.Helper()
	r := mcp(e, token, map[string]any{"id": 7, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
	if r.status != 200 || r.body["result"] == nil {
		e.t.Fatalf("%s: %d %v", name, r.status, r.body)
	}
	res := r.body["result"].(map[string]any)
	text := res["content"].([]any)[0].(map[string]any)["text"].(string)
	return text, res["isError"] == true
}

func TestMeetingAIConnection(t *testing.T) {
	e, _ := newMediaEnv(t)
	e.app.Server.Cfg.MeetingURL = e.url
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	host, org := setupOrg(e, bob, carol)
	mid := liveMeeting(e, host, org, bob)

	// The site says where to sign in; without a token /mcp answers 401 pointing there.
	var prm, asm map[string]any
	e.call("", "GET", "/.well-known/oauth-protected-resource", nil, &prm)
	e.call("", "GET", "/.well-known/oauth-authorization-server", nil, &asm)
	if prm["resource"] != e.url+"/mcp" || asm["token_endpoint"] != e.url+"/oauth/token" || asm["code_challenge_methods_supported"].([]any)[0] != "S256" {
		t.Fatal("metadata", prm, asm)
	}
	r := mcp(e, "", map[string]any{"id": 1, "method": "initialize"})
	if r.status != 401 || !strings.Contains(r.header.Get("WWW-Authenticate"), `resource_metadata="`+e.url+`/.well-known/oauth-protected-resource"`) {
		t.Fatal("no token", r.status, r.header)
	}

	// The app registers itself; only https (or localhost) addresses to send people back to.
	var bad map[string]any
	if st := e.call("", "POST", "/oauth/register", map[string]any{"client_name": "x", "redirect_uris": []string{"http://evil.example/cb"}}, &bad); st != 400 {
		t.Fatal("http redirect accepted", st)
	}
	var reg map[string]any
	cb := "https://claude.ai/api/mcp/auth_callback"
	if st := e.call("", "POST", "/oauth/register", map[string]any{"client_name": "Claude", "redirect_uris": []string{cb}}, &reg); st != 201 || reg["client_id"] == "" {
		t.Fatal("register", st, reg)
	}
	app := &oauthApp{e: e, clientID: reg["client_id"].(string), redirect: cb}

	// Without PKCE the app is sent back with an error, not to the consent page.
	resp, _ := noFollow().Get(e.url + "/oauth/authorize?" + url.Values{"response_type": {"code"}, "client_id": {app.clientID}, "redirect_uri": {cb}, "state": {"s"}}.Encode())
	resp.Body.Close()
	if loc := resp.Header.Get("Location"); !strings.HasPrefix(loc, cb+"?") || !strings.Contains(loc, "error=invalid_request") {
		t.Fatal("no PKCE", loc)
	}
	// A redirect the app did not register gets a page, never a redirect.
	resp, _ = noFollow().Get(e.url + "/oauth/authorize?" + url.Values{"response_type": {"code"}, "client_id": {app.clientID}, "redirect_uri": {"https://evil.example/cb"}}.Encode())
	resp.Body.Close()
	if resp.StatusCode != 400 || resp.Header.Get("Location") != "" {
		t.Fatal("unregistered redirect", resp.StatusCode)
	}

	access, refresh := app.connect(bob)
	if st := bob.call("POST", "/api/v1/meetings/"+mid+"/transcript", map[string]any{"text": "งบประมาณปีหน้าเพิ่มร้อยละห้า"}, nil); st != 204 {
		t.Fatal("line after Bob connected his AI app", st)
	}

	t.Run("the app talks MCP", func(t *testing.T) {
		r := mcp(e, access, map[string]any{"id": 1, "method": "initialize", "params": map[string]any{"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "test", "version": "1"}}})
		res, _ := r.body["result"].(map[string]any)
		if r.status != 200 || res["protocolVersion"] != "2025-06-18" || res["capabilities"].(map[string]any)["tools"] == nil {
			t.Fatal("initialize", r.status, r.body)
		}
		if r := mcp(e, access, map[string]any{"method": "notifications/initialized"}); r.status != 202 {
			t.Fatal("notification", r.status)
		}
		r = mcp(e, access, map[string]any{"id": 2, "method": "tools/list"})
		tools := r.body["result"].(map[string]any)["tools"].([]any)
		if len(tools) != 4 {
			t.Fatal("tools", tools)
		}
		if r := mcp(e, access, map[string]any{"id": 3, "method": "nope"}); r.body["error"].(map[string]any)["code"] != float64(-32601) {
			t.Fatal("unknown method", r.body)
		}
	})

	t.Run("it sees the person's meetings and what was said", func(t *testing.T) {
		text, isErr := toolText(e, access, "list_meetings", map[string]any{})
		if isErr || !strings.Contains(text, mid) || !strings.Contains(text, `"transcript_lines": 1`) {
			t.Fatal("list", text)
		}
		text, isErr = toolText(e, access, "get_transcript", map[string]any{"meeting_id": mid})
		if isErr || !strings.Contains(text, "Bob: งบประมาณปีหน้าเพิ่มร้อยละห้า") {
			t.Fatal("transcript", text)
		}
		text, isErr = toolText(e, access, "get_meeting", map[string]any{"meeting_id": mid})
		if isErr || !strings.Contains(text, `"title": "Live"`) || strings.Contains(text, "joined_online") {
			t.Fatal("meeting (join times are for the organizer only)", text)
		}
		// A member may not save the summary.
		if text, isErr := toolText(e, access, "save_summary", map[string]any{"meeting_id": mid, "summary": "สรุป"}); !isErr || !strings.Contains(text, "ผู้จัด") {
			t.Fatal("member saved", text)
		}
	})

	t.Run("someone else's app sees none of it", func(t *testing.T) {
		carolAccess, _ := app.connect(carol)
		text, _ := toolText(e, carolAccess, "list_meetings", map[string]any{})
		if strings.Contains(text, mid) {
			t.Fatal("carol listed bob's meeting", text)
		}
		if text, isErr := toolText(e, carolAccess, "get_transcript", map[string]any{"meeting_id": mid}); !isErr || strings.Contains(text, "งบประมาณ") {
			t.Fatal("carol read the transcript", text)
		}
	})

	t.Run("the organizer's app saves the summary", func(t *testing.T) {
		hostAccess, _ := app.connect(host)
		text, isErr := toolText(e, hostAccess, "save_summary", map[string]any{"meeting_id": mid, "summary": "มติ: เพิ่มงบร้อยละห้า"})
		if isErr || !strings.Contains(text, "บันทึกสรุป") {
			t.Fatal("save", text)
		}
		var tr map[string]any
		bob.call("GET", "/api/v1/meetings/"+mid+"/transcript", nil, &tr)
		sm := tr["summary"].(map[string]any)
		if sm["text"] != "มติ: เพิ่มงบร้อยละห้า" || sm["via"] != "mcp:Claude" {
			t.Fatal("saved summary", sm)
		}
	})

	t.Run("the token opens /mcp only", func(t *testing.T) {
		if st := e.call(access, "GET", "/api/v1/meetings", nil, nil); st != 401 {
			t.Fatal("MCP token used on the main API", st)
		}
	})

	t.Run("refresh rotates; revoking cuts the app off", func(t *testing.T) {
		st, tok := app.token(url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}, "client_id": {app.clientID}})
		if st != 200 || tok["access_token"] == access {
			t.Fatal("refresh", st, tok)
		}
		if st, _ := app.token(url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}, "client_id": {app.clientID}}); st != 400 {
			t.Fatal("old refresh token still works", st)
		}
		newAccess := tok["access_token"].(string)
		if r := mcp(e, access, map[string]any{"id": 1, "method": "ping"}); r.status != 401 {
			t.Fatal("old access token still works", r.status)
		}
		var list struct {
			Connections []struct {
				ID         string `json:"id"`
				ClientName string `json:"clientName"`
			} `json:"connections"`
			MCPURL string `json:"mcpUrl"`
		}
		bob.call("GET", "/api/v1/mcp/connections", nil, &list)
		if len(list.Connections) != 1 || list.Connections[0].ClientName != "Claude" || list.MCPURL != e.url+"/mcp" {
			t.Fatal("connections", list)
		}
		if st := carol.call("DELETE", "/api/v1/mcp/connections/"+list.Connections[0].ID, nil, nil); st != 404 {
			t.Fatal("carol revoked bob's app", st)
		}
		if st := bob.call("DELETE", "/api/v1/mcp/connections/"+list.Connections[0].ID, nil, nil); st != 204 {
			t.Fatal("revoke", st)
		}
		if r := mcp(e, newAccess, map[string]any{"id": 1, "method": "ping"}); r.status != 401 {
			t.Fatal("revoked app still works", r.status)
		}
	})

	t.Run("refusing sends the app an error", func(t *testing.T) {
		_, challenge := pkce()
		q := url.Values{"response_type": {"code"}, "client_id": {app.clientID}, "redirect_uri": {cb}, "code_challenge": {challenge}, "code_challenge_method": {"S256"}, "state": {"z"}}
		resp, _ := noFollow().Get(e.url + "/oauth/authorize?" + q.Encode())
		resp.Body.Close()
		loc, _ := url.Parse(resp.Header.Get("Location"))
		var out map[string]string
		bob.call("POST", "/api/v1/oauth/requests/"+loc.Query().Get("req"), map[string]any{"approve": false}, &out)
		if !strings.Contains(out["redirect"], "error=access_denied") || !strings.Contains(out["redirect"], "state=z") {
			t.Fatal("deny", out)
		}
	})

	t.Run("the app opens the meeting site signed in", func(t *testing.T) {
		var h map[string]any
		if st := bob.call("POST", "/api/v1/web-handoff", map[string]any{"next": "/meetings", "site": "meeting"}, &h); st != 201 || !strings.HasPrefix(h["url"].(string), e.url+"/handoff#code=") {
			t.Fatal("handoff", st, h)
		}
	})
}

// Without a meeting site address there is nothing to connect to.
func TestMeetingAIOff(t *testing.T) {
	e := newEnv(t)
	if st := e.call("", "GET", "/.well-known/oauth-authorization-server", nil, nil); st != 404 {
		t.Fatal("metadata without a meeting site", st)
	}
	if r := mcp(e, "", map[string]any{"id": 1, "method": "initialize"}); r.status != 404 {
		t.Fatal("mcp without a meeting site", r.status)
	}
}
