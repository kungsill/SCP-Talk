package api

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"scptalk/server/internal/config"
	"scptalk/server/internal/db"
)

// iPhones get notifications through Apple: signed with the account's key,
// neutral text only, the fields to open the right chat; a call that ended
// sends nothing; a dead device token is forgotten, Apple being down is retried.
func TestAPNsDelivery(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open("sqlite", filepath.Join(t.TempDir(), "apns.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if _, err = d.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	device := strings.Repeat("ab", 32)
	for _, q := range []string{
		`INSERT INTO users(id,email,password_hash,display_name,created_at,updated_at) VALUES ('u','u@local','test','User',0,0)`,
		`INSERT INTO sessions(id,user_id,refresh_hash,created_at,last_used_at,expires_at) VALUES ('s','u','hash',0,0,9999999999999)`,
		`INSERT INTO conversations(id,type,created_by,created_at,updated_at) VALUES ('c','direct','u',0,0)`,
		`INSERT INTO conversation_members(conversation_id,user_id,joined_at) VALUES ('c','u',0)`,
		`INSERT INTO push_tokens(token,user_id,session_id,updated_at) VALUES ('apns:` + device + `','u','s',0)`,
	} {
		if _, err := d.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}

	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKCS8PrivateKey(key)
	keyFile := filepath.Join(t.TempDir(), "AuthKey_TEST.p8")
	if err := os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}

	status, reason := 200, ""
	var got []map[string]any
	var paths, kinds []string
	apple := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			t.Error("APNs needs HTTP/2, got", r.Proto)
		}
		kinds = append(kinds, r.Header.Get("apns-push-type")+" "+r.Header.Get("apns-topic"))
		checkAPNsToken(t, strings.TrimPrefix(r.Header.Get("authorization"), "bearer "), &key.PublicKey)
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), "PRIVATE CLINICAL BODY") || strings.Contains(string(body), "Doctor Name") {
			t.Error("clinical data sent to Apple")
		}
		var p map[string]any
		_ = json.Unmarshal(body, &p)
		got = append(got, p)
		paths = append(paths, r.URL.Path)
		w.WriteHeader(status)
		if reason != "" {
			_, _ = w.Write([]byte(`{"reason":"` + reason + `"}`))
		}
	}))
	apple.EnableHTTP2 = true
	apple.StartTLS()
	defer apple.Close()

	s := &Server{DB: d, Cfg: &config.Config{APNSKeyFile: keyFile, APNSKeyID: "KEY123", APNSTeamID: "TEAM456", APNSTopic: "th.scp.talk", APNSHost: apple.URL}, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	s.initAPNs()
	if s.apns == nil || !s.pushReady() {
		t.Fatal("APNs not set up")
	}
	s.apns.http = apple.Client()
	count := func(table string) int {
		var n int
		_ = d.QueryRow(ctx, "SELECT COUNT(*) FROM "+table).Scan(&n)
		return n
	}

	sender := "other"
	m := &messageDTO{ID: "m", ConversationID: "c", SenderID: &sender, SenderName: "Doctor Name", Body: "PRIVATE CLINICAL BODY", Ding: true}
	s.pushMessage(ctx, m, []string{"u"})
	s.pushOnce(ctx)
	if len(got) != 1 || count("push_jobs") != 0 || paths[0] != "/3/device/"+device {
		t.Fatal("not delivered", got, paths)
	}
	aps := got[0]["aps"].(map[string]any)
	if alert := aps["alert"].(map[string]any); alert["title"] != "ข้อความด่วน · SCP Talk" || alert["body"] != "คุณมีข้อความใหม่" || got[0]["conversationId"] != "c" || aps["thread-id"] != "c" {
		t.Fatal("payload", got[0])
	}

	// A call that ended has nothing to show on an iPhone.
	s.queuePush(ctx, []string{"u"}, "", "", map[string]string{"type": "call.end", "callId": "k"})
	s.pushOnce(ctx)
	if len(got) != 1 || count("push_jobs") != 0 {
		t.Fatal("call end sent", got)
	}

	// Apple down: kept for a retry.
	status = 503
	s.pushMessage(ctx, m, []string{"u"})
	s.pushOnce(ctx)
	if count("push_jobs") != 1 {
		t.Fatal("transient failure not queued")
	}
	_, _ = d.Exec(ctx, `DELETE FROM push_jobs`)

	// The app was removed: the token is forgotten.
	status, reason = 410, "Unregistered"
	s.pushMessage(ctx, m, []string{"u"})
	s.pushOnce(ctx)
	if count("push_tokens") != 0 || count("push_jobs") != 0 {
		t.Fatal("dead token kept", count("push_tokens"), count("push_jobs"))
	}
	for i, k := range kinds {
		if k != "alert th.scp.talk" {
			t.Fatal("notification headers", i, k)
		}
	}

	// An iPhone with CallKit: calls ring through its VoIP token (the full
	// screen incoming call), never as a notification; messages never use it.
	status, reason, got, paths, kinds = 200, "", nil, nil, nil
	voip := strings.Repeat("cd", 32)
	for _, q := range []string{
		`INSERT INTO push_tokens(token,user_id,session_id,updated_at) VALUES ('apns:` + device + `','u','s',0)`,
		`INSERT INTO push_tokens(token,user_id,session_id,updated_at) VALUES ('voip:` + voip + `','u','s',0)`,
	} {
		if _, err := d.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	s.queuePush(ctx, []string{"u"}, "SCP Talk", "มีสายเรียกเข้า", map[string]string{"type": "call", "callId": "k", "kind": "video", "conversationId": "c"})
	s.pushOnce(ctx)
	if len(got) != 1 || paths[0] != "/3/device/"+voip || kinds[0] != "voip th.scp.talk.voip" || got[0]["callId"] != "k" || got[0]["kind"] != "video" || got[0]["alert"] != nil {
		t.Fatal("call through CallKit", paths, kinds, got)
	}
	if uid, ok := s.callPushUser("k", got[0]["declineToken"].(string)); !ok || uid != "u" {
		t.Fatal("decline token", got[0]["declineToken"])
	}
	if _, ok := s.callPushUser("other", got[0]["declineToken"].(string)); ok {
		t.Fatal("decline token works for another call")
	}
	s.queuePush(ctx, []string{"u"}, "", "", map[string]string{"type": "call.end", "callId": "k"})
	s.pushOnce(ctx)
	if len(got) != 2 || paths[1] != "/3/device/"+voip || got[1]["type"] != "call.end" || got[1]["declineToken"] != nil {
		t.Fatal("a ringing iPhone stops", paths, got)
	}
	s.pushMessage(ctx, m, []string{"u"})
	s.pushOnce(ctx)
	if len(got) != 3 || paths[2] != "/3/device/"+device || kinds[2] != "alert th.scp.talk" {
		t.Fatal("messages are notifications", paths, kinds)
	}
}

// checkAPNsToken verifies the provider token as Apple would.
func checkAPNsToken(t *testing.T, tok string, pub *ecdsa.PublicKey) {
	t.Helper()
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		t.Error("token", tok)
		return
	}
	enc := base64.RawURLEncoding
	var head, claims map[string]any
	hb, _ := enc.DecodeString(parts[0])
	cb, _ := enc.DecodeString(parts[1])
	_ = json.Unmarshal(hb, &head)
	_ = json.Unmarshal(cb, &claims)
	if head["alg"] != "ES256" || head["kid"] != "KEY123" || claims["iss"] != "TEAM456" || claims["iat"] == nil {
		t.Error("token fields", head, claims)
	}
	sig, _ := enc.DecodeString(parts[2])
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if len(sig) != 64 || !ecdsa.Verify(pub, sum[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Error("token signature does not verify")
	}
}
