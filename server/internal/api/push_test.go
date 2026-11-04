package api

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"scptalk/server/internal/config"
	"scptalk/server/internal/db"
	"strings"
	"testing"
	"time"
)

type pushTransport func(*http.Request) (*http.Response, error)

func (f pushTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestPushPrivacyRetriesAndUnregisteredTokens(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open("sqlite", filepath.Join(t.TempDir(), "push.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if _, err = d.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	statements := []string{
		`INSERT INTO users(id,email,password_hash,display_name,created_at,updated_at) VALUES ('u','u@local','test','User',0,0)`,
		`INSERT INTO sessions(id,user_id,refresh_hash,created_at,last_used_at,expires_at) VALUES ('s','u','hash',0,0,9999999999999)`,
		`INSERT INTO conversations(id,type,created_by,created_at,updated_at) VALUES ('c','direct','u',0,0)`,
		`INSERT INTO conversation_members(conversation_id,user_id,joined_at) VALUES ('c','u',0)`,
		`INSERT INTO push_tokens(token,user_id,session_id,updated_at) VALUES ('private-device-token','u','s',0)`,
	}
	for _, q := range statements {
		if _, err := d.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	status, calls := 200, 0
	s := &Server{DB: d, Cfg: &config.Config{FCMProject: "demo"}, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	s.fcmHTTP = &http.Client{Transport: pushTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		body, _ := io.ReadAll(r.Body)
		if strings.Contains(string(body), "PRIVATE CLINICAL BODY") || strings.Contains(string(body), "Doctor Name") {
			t.Fatal("clinical data sent to push provider")
		}
		if r.URL.String() != "https://fcm.googleapis.com/v1/projects/demo/messages:send" {
			t.Fatal(r.URL)
		}
		if !strings.Contains(string(body), `"channel_id":"ding"`) {
			t.Fatal(string(body))
		}
		response := `{}`
		if status == 404 {
			response = `{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}`
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(response)), Header: http.Header{}}, nil
	}), Timeout: time.Second}
	sender := "other"
	m := &messageDTO{ID: "m", ConversationID: "c", SenderID: &sender, SenderName: "Doctor Name", Body: "PRIVATE CLINICAL BODY", Ding: true}
	count := func(table string) int {
		t.Helper()
		var n int
		if err := d.QueryRow(ctx, "SELECT COUNT(*) FROM "+table).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	s.pushMessage(ctx, m, []string{"u"})
	s.pushOnce(ctx)
	if calls != 1 || count("push_jobs") != 0 {
		t.Fatal("push not delivered")
	}
	status = 503
	s.pushMessage(ctx, m, []string{"u"})
	s.pushOnce(ctx)
	if count("push_jobs") != 1 {
		t.Fatal("transient failure not queued")
	}
	_, _ = d.Exec(ctx, `UPDATE push_jobs SET attempts = 4,next_at = 0`)
	s.pushOnce(ctx)
	if count("push_jobs") != 0 {
		t.Fatal("retry cap missing")
	}
	status = 404
	s.pushMessage(ctx, m, []string{"u"})
	s.pushOnce(ctx)
	if count("push_tokens") != 0 {
		t.Fatal("unregistered token retained")
	}
}
