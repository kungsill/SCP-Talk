package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/jwt"

	"scptalk/server/internal/db"
)

func (s *Server) initPush() {
	if s.Cfg.FCMProject == "" || s.Cfg.FCMCredentials == "" {
		return
	}
	b, err := os.ReadFile(s.Cfg.FCMCredentials)
	if err != nil {
		s.Log.Error("FCM credentials unavailable")
		return
	}
	var key struct {
		Email      string `json:"client_email"`
		PrivateKey string `json:"private_key"`
	}
	if json.Unmarshal(b, &key) != nil || key.Email == "" || key.PrivateKey == "" {
		s.Log.Error("FCM credentials invalid")
		return
	}
	conf := &jwt.Config{Email: key.Email, PrivateKey: []byte(key.PrivateKey), Scopes: []string{"https://www.googleapis.com/auth/firebase.messaging"}, TokenURL: "https://oauth2.googleapis.com/token"}
	s.fcmHTTP = oauth2.NewClient(context.Background(), conf.TokenSource(context.Background()))
	s.fcmHTTP.Timeout = 15 * time.Second
}
func (s *Server) registerPush(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Token string `json:"token"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if len(in.Token) < 20 || len(in.Token) > 4096 {
		return badRequest("โทเคนไม่ถูกต้อง")
	}
	if r.Method == "DELETE" {
		_, err := s.DB.Exec(r.Context(), `DELETE FROM push_tokens WHERE token = ? AND session_id = ?`, in.Token, sessionID(r))
		if err != nil {
			return err
		}
	} else {
		_, err := s.DB.Exec(r.Context(), `INSERT INTO push_tokens (token,user_id,session_id,updated_at) VALUES (?,?,?,?) ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id, updated_at = excluded.updated_at`, in.Token, userID(r), sessionID(r), now())
		if err != nil {
			return err
		}
	}
	w.WriteHeader(204)
	return nil
}
// pushReady: some way to reach a phone or browser is configured.
func (s *Server) pushReady() bool { return s.fcmHTTP != nil || s.apns != nil || s.webPushReady() }

func (s *Server) queuePush(ctx context.Context, users []string, title, body string, data map[string]string) {
	if !s.pushReady() {
		return
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return
	}
	// Nothing notifies someone who set "do not disturb" or is in a meeting;
	// a call ending still reaches them so a phone that rang stops ringing.
	if data["type"] != "call.end" {
		users = s.dropQuiet(ctx, users)
	}
	// Only people with a phone or browser to notify (big groups have many who do not).
	reachable := map[string]bool{}
	if ids, err := queryStrings(ctx, s.DB, `SELECT user_id FROM web_push_subs UNION SELECT user_id FROM push_tokens`); err == nil {
		for _, id := range ids {
			reachable[id] = true
		}
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		for _, uid := range users {
			if !reachable[uid] {
				continue
			}
			if _, err := tx.Exec(ctx, `INSERT INTO push_jobs (id,user_id,title,body,data,next_at) VALUES (?,?,?,?,?,?)`, newID(), uid, title, body, string(raw), now()); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		s.Log.Error("queue push failed", "err", err)
	}
}
func (s *Server) pushMessage(ctx context.Context, m *messageDTO, members []string) {
	var users []string
	for _, uid := range members {
		if m.SenderID != nil && uid == *m.SenderID {
			continue
		}
		var muted bool
		if err := s.DB.QueryRow(ctx, `SELECT muted FROM conversation_members WHERE conversation_id = ? AND user_id = ? AND left_at IS NULL`, m.ConversationID, uid).Scan(&muted); err != nil || muted && !m.Ding {
			continue
		}
		users = append(users, uid)
	}
	users = s.offDutyGroupSilence(ctx, m, users)
	title := "SCP Talk"
	if m.Ding {
		title = "ข้อความด่วน · SCP Talk"
	}
	// Never send clinical content, encryption material or sender names to FCM.
	s.queuePush(ctx, users, title, "คุณมีข้อความใหม่", map[string]string{"conversationId": m.ConversationID, "ding": fmt.Sprint(m.Ding)})
}
// fcmPayload builds one FCM v1 message. Calls are data-only and short-lived,
// so the app rings with its own screen; everything else is a notification.
func fcmPayload(token, title, body string, fields map[string]string) []byte {
	if t := fields["type"]; t == "call" || t == "call.end" {
		payload, _ := json.Marshal(map[string]any{"message": map[string]any{"token": token, "data": fields, "android": map[string]any{"priority": "high", "ttl": "30s"}}})
		return payload
	}
	channel := "messages"
	if fields["ding"] == "true" {
		channel = "ding"
	}
	payload, _ := json.Marshal(map[string]any{"message": map[string]any{"token": token, "notification": map[string]string{"title": title, "body": body}, "data": fields, "android": map[string]any{"priority": "high", "notification": map[string]string{"channel_id": channel, "sound": "default"}}}})
	return payload
}

func (s *Server) RunPush(ctx context.Context) {
	if !s.pushReady() {
		return
	}
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		s.pushOnce(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
func (s *Server) pushOnce(ctx context.Context) {
	ids, err := queryStrings(ctx, s.DB, `SELECT id FROM push_jobs WHERE next_at <= ? ORDER BY next_at LIMIT 20`, now())
	if err != nil {
		return
	}
	for _, id := range ids {
		// Claim with a lease. Failed requests are retried at most five times.
		var uid, title, body, data string
		var attempts int
		err := s.DB.QueryRow(ctx, `UPDATE push_jobs SET next_at = ?, attempts = attempts + 1 WHERE id = ? AND next_at <= ? RETURNING user_id,title,body,data,attempts`, now()+60000, id, now()).Scan(&uid, &title, &body, &data, &attempts)
		if err != nil {
			continue
		}
		rows, err := s.DB.Query(ctx, `SELECT p.token, p.session_id FROM push_tokens p JOIN sessions s ON s.id = p.session_id JOIN users u ON u.id = p.user_id WHERE p.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.disabled = FALSE`, uid, now())
		if err != nil {
			continue
		}
		var tokens []string
		sessions := map[string]string{} // token → session
		callKit := map[string]bool{}    // sessions whose iPhone rings calls with CallKit
		for rows.Next() {
			var token, session string
			if rows.Scan(&token, &session) == nil {
				tokens = append(tokens, token)
				sessions[token] = session
				if strings.HasPrefix(token, voipTokenPrefix) {
					callKit[session] = true
				}
			}
		}
		rows.Close()
		var fields map[string]string
		if json.Unmarshal([]byte(data), &fields) != nil {
			_, _ = s.DB.Exec(ctx, `DELETE FROM push_jobs WHERE id = ?`, id)
			continue
		}
		if conv := fields["conversationId"]; conv != "" {
			if _, _, err := convMembership(ctx, s.DB, conv, uid); err != nil {
				_, _ = s.DB.Exec(ctx, `DELETE FROM push_jobs WHERE id = ?`, id)
				continue
			}
		}
		failed := false
		if s.webPushReady() && s.webPushJob(ctx, uid, title, body, fields) {
			failed = true
		}
		// iPhones go through Apple; the rest through Firebase. A call rings an
		// iPhone through CallKit (its VoIP token) instead of a notification.
		isCall := fields["type"] == "call" || fields["type"] == "call.end"
		fcmTokens := tokens[:0]
		for _, token := range tokens {
			device, voip := strings.CutPrefix(token, voipTokenPrefix)
			if !voip {
				var ok bool
				if device, ok = strings.CutPrefix(token, apnsTokenPrefix); !ok {
					fcmTokens = append(fcmTokens, token)
					continue
				}
			}
			if s.apns == nil || voip && !isCall || !voip && isCall && callKit[sessions[token]] {
				continue // VoIP is for calls only; an iPhone with CallKit gets no call notification
			}
			send := fields
			if voip && fields["type"] == "call" {
				send = map[string]string{"declineToken": s.CallPushToken(fields["callId"], uid, time.Now().Add(10*time.Minute))}
				for k, v := range fields {
					send[k] = v
				}
			}
			retry, gone := s.apns.send(ctx, device, title, body, send, voip)
			if gone {
				_, _ = s.DB.Exec(ctx, `DELETE FROM push_tokens WHERE token = ?`, token)
			}
			failed = failed || retry
		}
		tokens = fcmTokens
		if s.fcmHTTP == nil {
			tokens = nil
		}
		for _, token := range tokens {
			payload := fcmPayload(token, title, body, fields)
			req, _ := http.NewRequestWithContext(ctx, "POST", "https://fcm.googleapis.com/v1/projects/"+url.PathEscape(s.Cfg.FCMProject)+"/messages:send", bytes.NewReader(payload))
			req.Header.Set("Content-Type", "application/json")
			resp, err := s.fcmHTTP.Do(req)
			if err != nil {
				failed = true
				continue
			}
			raw, _ := io.ReadAll(io.LimitReader(resp.Body, 16384))
			resp.Body.Close()
			if resp.StatusCode == 404 {
				var e struct {
					Error struct {
						Details []struct {
							ErrorCode string `json:"errorCode"`
						} `json:"details"`
					} `json:"error"`
				}
				if json.Unmarshal(raw, &e) == nil {
					for _, d := range e.Error.Details {
						if d.ErrorCode == "UNREGISTERED" {
							_, _ = s.DB.Exec(ctx, `DELETE FROM push_tokens WHERE token = ?`, token)
						}
					}
				}
			}
			if resp.StatusCode >= 500 || resp.StatusCode == 429 || resp.StatusCode == 401 {
				failed = true
			}
			if resp.StatusCode >= 400 {
				s.Log.Warn("FCM delivery rejected", "status", resp.StatusCode)
			}
		}
		if !failed || attempts >= 5 {
			_, _ = s.DB.Exec(ctx, `DELETE FROM push_jobs WHERE id = ?`, id)
		} else {
			_, _ = s.DB.Exec(ctx, `UPDATE push_jobs SET next_at = ? WHERE id = ?`, now()+int64(attempts*attempts)*30000, id)
		}
	}
}
