package app

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"
)

func otp(secret string, offset int64) string {
	key, _ := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secret)
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], uint64(time.Now().Unix()/30+offset))
	m := hmac.New(sha1.New, key)
	m.Write(b[:])
	h := m.Sum(nil)
	i := h[len(h)-1] & 15
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(h[i:i+4])&0x7fffffff)%1000000)
}
func TestMFAAndQRLogin(t *testing.T) {
	e := newEnv(t)
	a, _ := setupOrg(e)
	var setup map[string]any
	if st := a.call("POST", "/api/v1/me/mfa/setup", map[string]any{"password": "wrong"}, nil); st != 401 {
		t.Fatal(st)
	}
	if st := a.call("POST", "/api/v1/me/mfa/setup", map[string]any{"password": "Passw0rd!"}, &setup); st != 200 {
		t.Fatal(st)
	}
	var enabled map[string]any
	if st := a.call("POST", "/api/v1/me/mfa/enable", map[string]any{"code": otp(setup["secret"].(string), 0)}, &enabled); st != 200 {
		t.Fatal(st)
	}
	codes := enabled["recoveryCodes"].([]any)
	creds := map[string]any{"email": a.user["email"], "password": "Passw0rd!", "platform": "android"}
	if st := e.call("", "POST", "/api/v1/auth/login", creds, nil); st != 401 {
		t.Fatal("MFA bypass", st)
	}
	creds["code"] = codes[0]
	if st := e.call("", "POST", "/api/v1/auth/login", creds, nil); st != 200 {
		t.Fatal(st)
	}
	if st := e.call("", "POST", "/api/v1/auth/login", creds, nil); st != 401 {
		t.Fatal("backup code replay", st)
	}
	var qr map[string]any
	if st := e.call("", "POST", "/api/v1/auth/qr", map[string]any{"deviceName": "New PC", "platform": "windows"}, &qr); st != 201 {
		t.Fatal(st)
	}
	if st := e.call("", "POST", "/api/v1/auth/qr/poll", map[string]any{"id": qr["id"], "pollSecret": qr["approvalSecret"]}, nil); st != 404 {
		t.Fatal("QR approval secret can poll", st)
	}
	poll := map[string]any{"id": qr["id"], "pollSecret": qr["pollSecret"]}
	if st := e.call("", "POST", "/api/v1/auth/qr/poll", poll, nil); st != 202 {
		t.Fatal(st)
	}
	approve := map[string]any{"id": qr["id"], "approvalSecret": qr["approvalSecret"], "password": "Passw0rd!", "code": codes[1]}
	if st := a.call("POST", "/api/v1/auth/qr/approve", approve, nil); st != 204 {
		t.Fatal(st)
	}
	var session map[string]any
	if st := e.call("", "POST", "/api/v1/auth/qr/poll", poll, &session); st != 200 || session["user"].(map[string]any)["id"] != a.id() {
		t.Fatalf("poll %d %v", st, session)
	}
	if st := e.call("", "POST", "/api/v1/auth/qr/poll", poll, nil); st != 404 {
		t.Fatal("QR replay", st)
	}
	if st := a.call("POST", "/api/v1/me/mfa/disable", map[string]any{"password": "Passw0rd!", "code": codes[2]}, nil); st != 204 {
		t.Fatal(st)
	}
	delete(creds, "code")
	if st := e.call("", "POST", "/api/v1/auth/login", creds, nil); st != 200 {
		t.Fatal(st)
	}
}
func TestSMSProviderEnrollmentAndLogin(t *testing.T) {
	e := newEnv(t)
	a, _ := setupOrg(e)
	var code string
	delivered := 0
	mock := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer provider-secret" {
			t.Error("missing provider credential")
		}
		var body map[string]string
		json.NewDecoder(r.Body).Decode(&body)
		code = regexp.MustCompile(`\d{6}`).FindString(body["message"])
		delivered++
		w.WriteHeader(202)
	}))
	defer mock.Close()
	var challenge map[string]any
	if st := e.call("", "POST", "/api/v1/auth/sms", map[string]any{"phone": "+66812345678"}, nil); st != 503 {
		t.Fatal("unconfigured SMS enabled", st)
	}
	e.app.Server.Cfg.SMSURL = mock.URL
	e.app.Server.Cfg.SMSToken = "provider-secret"
	if st := a.call("POST", "/api/v1/me/phone", map[string]any{"phone": "+66812345678", "password": "Passw0rd!"}, &challenge); st != 202 || len(code) != 6 {
		t.Fatal(st)
	}
	if st := a.call("POST", "/api/v1/me/phone/verify", map[string]any{"challengeId": challenge["challengeId"], "code": "wrong"}, nil); st != 401 {
		t.Fatal(st)
	}
	if st := a.call("POST", "/api/v1/me/phone/verify", map[string]any{"challengeId": challenge["challengeId"], "code": code}, nil); st != 204 {
		t.Fatal(st)
	}
	if st := e.call("", "POST", "/api/v1/auth/sms", map[string]any{"phone": "+66812345678"}, &challenge); st != 202 {
		t.Fatal(st)
	}
	var session map[string]any
	verify := map[string]any{"challengeId": challenge["challengeId"], "code": code, "deviceName": "SMS login", "platform": "android"}
	if st := e.call("", "POST", "/api/v1/auth/sms/verify", verify, &session); st != 200 || session["user"].(map[string]any)["id"] != a.id() {
		t.Fatal(st, session)
	}
	if st := e.call("", "POST", "/api/v1/auth/sms/verify", verify, nil); st != 401 {
		t.Fatal("SMS replay", st)
	}
	if delivered != 2 {
		t.Fatal(delivered)
	}
	if st := e.call("", "POST", "/api/v1/auth/sms", map[string]any{"phone": "+66899999999"}, &challenge); st != 202 || delivered != 2 {
		t.Fatal("unknown phone enumeration", st)
	}
}
func TestCalendarDriveAndSecretPermissions(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	outsider := e.register("Out", "windows")
	a, org := setupOrg(e, b)
	event := map[string]any{"title": "Personal", "startAt": time.Now().UnixMilli(), "endAt": time.Now().Add(time.Hour).UnixMilli()}
	var saved map[string]any
	if st := a.call("POST", "/api/v1/calendar", event, &saved); st != 201 {
		t.Fatal(st)
	}
	if st := b.call("DELETE", "/api/v1/calendar/"+saved["id"].(string), nil, nil); st != 404 {
		t.Fatal("calendar ACL", st)
	}
	if st := a.call("PUT", "/api/v1/calendar/"+saved["id"].(string), event, nil); st != 200 {
		t.Fatal(st)
	}
	st, file := upload(e, a, "&orgId="+org, "policy.txt", []byte("organization policy"))
	if st != 201 {
		t.Fatal(st, file)
	}
	fid := file["id"].(string)
	if st, _, _ := download(e, b, fid); st != 200 {
		t.Fatal(st)
	}
	if st, _, _ := download(e, outsider, fid); st != 404 {
		t.Fatal("drive ACL", st)
	}
	if st := b.call("DELETE", "/api/v1/files/"+fid, nil, nil); st != 403 {
		t.Fatal(st)
	}
	if st := a.call("PATCH", "/api/v1/files/"+fid, map[string]any{"name": "new.txt"}, nil); st != 204 {
		t.Fatal(st)
	}
	var files []map[string]any
	if st := b.call("GET", "/api/v1/orgs/"+org+"/files?q=new", nil, &files); st != 200 || len(files) != 1 {
		t.Fatal(st, files)
	}
	var group map[string]any
	if st := a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "memberIds": []string{b.id()}, "name": "Secret", "secret": true, "retentionSeconds": 60}, &group); st != 201 || group["secret"] != true {
		t.Fatal(st, group)
	}
	conv := group["id"].(string)
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "body": "plaintext"}, nil); st != 400 {
		t.Fatal("plaintext in secret room", st)
	}
	if st, _ := upload(e, a, conv, "x.txt", []byte("plaintext")); st != 400 {
		t.Fatal("unencrypted attachment accepted", st)
	}
	var m map[string]any
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "body": "enc:v1:" + base64.URLEncoding.EncodeToString(make([]byte, 32))}, &m); st != 201 || m["expiresAt"] == nil {
		t.Fatal(st, m)
	}
	if st := b.call("POST", "/api/v1/messages/"+m["id"].(string)+"/forward", map[string]any{"to": []string{conv}}, nil); st != 400 {
		t.Fatal(st)
	}
	var search []map[string]any
	b.call("GET", "/api/v1/messages/search?q=opaque", nil, &search)
	if len(search) != 0 {
		t.Fatal("secret searchable")
	}
	if st := b.call("POST", "/api/v1/conversations/"+conv+"/retention", map[string]any{"seconds": 0}, nil); st != 403 {
		t.Fatal(st)
	}
	_, err := e.app.Server.DB.Exec(t.Context(), `UPDATE messages SET expires_at = ? WHERE id = ?`, time.Now().Add(-time.Second).UnixMilli(), m["id"])
	if err != nil {
		t.Fatal(err)
	}
	e.app.Server.ExpireOnce(t.Context())
	var history []map[string]any
	b.call("GET", "/api/v1/conversations/"+conv+"/messages", nil, &history)
	for _, msg := range history {
		if msg["id"] == m["id"] && (msg["body"] != "" || msg["recalled"] != true) {
			t.Fatal("expired content visible", msg)
		}
	}
	if st := a.call("DELETE", "/api/v1/files/"+fid, nil, nil); st != 204 {
		t.Fatal(st)
	}
}
func TestVideoConfigurationAndOwnership(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	a, org := setupOrg(e, b)
	var m map[string]any
	start := time.Now().Add(time.Hour).UnixMilli()
	end := start + 3600000
	if st := a.call("POST", "/api/v1/meetings", map[string]any{"orgId": org, "title": "Video", "startAt": start, "endAt": end, "participantIds": []string{b.id()}}, &m); st != 201 {
		t.Fatal(st)
	}
	path := "/api/v1/meetings/" + m["id"].(string) + "/video"
	if st := a.call("POST", path, nil, nil); st != 503 {
		t.Fatal(st)
	}
	e.app.Server.Cfg.VideoURL = "https://meet.example.org"
	if st := b.call("POST", path, nil, nil); st != 403 {
		t.Fatal(st)
	}
	var first, again map[string]any
	if st := a.call("POST", path, nil, &first); st != 200 || !strings.HasPrefix(first["url"].(string), "https://meet.example.org/scp-") {
		t.Fatal(st, first)
	}
	a.call("POST", path, nil, &again)
	if first["url"] != again["url"] {
		t.Fatal("room retry changed")
	}
}
