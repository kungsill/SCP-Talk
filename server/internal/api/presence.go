package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"
)

// Presence from clocking in: someone who clocked in today and has not clocked
// out is on duty; after clocking out they are off duty. People who never use
// clocking in show online/offline from the app being open, as before.
// Off duty, group chats do not notify them (direct chats, DING and calls do).
// Online (the app open) and a quiet status (quiet.go) are given alongside.

type presenceOut struct {
	Status     string `json:"status"` // on_duty | off_duty | online | offline
	Since      *int64 `json:"since,omitempty"`
	Online     bool   `json:"online"`
	Quiet      string `json:"quiet,omitempty"` // dnd | meeting
	QuietUntil *int64 `json:"quietUntil,omitempty"`
}

// dutyOf returns, for people who use clocking in, whether they are on duty now
// and since when (their last clock-in or clock-out).
func (s *Server) dutyOf(ctx context.Context, uids []string) (map[string]bool, map[string]int64) {
	on, since := map[string]bool{}, map[string]int64{}
	if len(uids) == 0 {
		return on, since
	}
	ph := strings.TrimSuffix(strings.Repeat("?,", len(uids)), ",")
	args := make([]any, 0, len(uids)+1)
	for _, u := range uids {
		args = append(args, u)
	}
	used := map[string]bool{}
	if rows, err := s.DB.Query(ctx, `SELECT DISTINCT user_id FROM attendance_records WHERE user_id IN (`+ph+`)`, args...); err == nil {
		for rows.Next() {
			var u string
			if rows.Scan(&u) == nil {
				used[u] = true
			}
		}
		rows.Close()
	}
	today := workDate(time.Now())
	rows, err := s.DB.Query(ctx, `SELECT user_id, kind, at FROM attendance_records WHERE user_id IN (`+ph+`) AND work_date >= ? AND face_status <> 'rejected' ORDER BY at`,
		append(args, workDate(time.Now().Add(-24*time.Hour)))...)
	if err == nil {
		for rows.Next() {
			var u, kind string
			var at int64
			if rows.Scan(&u, &kind, &at) == nil {
				// The last record wins; a clock-in from yesterday still counts for
				// night shifts until its clock-out.
				on[u] = kind == "in"
				since[u] = at
			}
		}
		rows.Close()
	}
	_ = today
	for u := range used {
		if _, ok := on[u]; !ok {
			on[u] = false
		}
	}
	return on, since
}

func (s *Server) presenceFor(ctx context.Context, uids []string) map[string]presenceOut {
	on, since := s.dutyOf(ctx, uids)
	quiet := s.quietOf(ctx, uids)
	out := map[string]presenceOut{}
	for _, u := range uids {
		online := s.Hub != nil && s.Hub.IsOnline(u)
		q := quiet[u]
		if duty, ok := on[u]; ok {
			p := presenceOut{Status: "off_duty"}
			if duty {
				p.Status = "on_duty"
			}
			if t, ok := since[u]; ok {
				v := t
				p.Since = &v
			}
			p.Online, p.Quiet, p.QuietUntil = online, q.Mode, q.Until
			out[u] = p
			continue
		}
		st := "offline"
		if online {
			st = "online"
		}
		out[u] = presenceOut{Status: st, Online: online, Quiet: q.Mode, QuietUntil: q.Until}
	}
	return out
}

// presence answers for up to 300 people who share an organization with me.
func (s *Server) presence(w http.ResponseWriter, r *http.Request) error {
	ctx, me := r.Context(), userID(r)
	var ids []string
	for _, id := range strings.Split(r.URL.Query().Get("ids"), ",") {
		if id = strings.TrimSpace(id); id != "" && len(ids) < 300 {
			ids = append(ids, id)
		}
	}
	ids = cleanIDs(ids)
	if len(ids) == 0 {
		writeJSON(w, 200, map[string]presenceOut{})
		return nil
	}
	ph := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	args := []any{me}
	for _, id := range ids {
		args = append(args, id)
	}
	visible, err := queryStrings(ctx, s.DB, `SELECT DISTINCT b.user_id FROM org_members a JOIN org_members b ON a.org_id = b.org_id
		WHERE a.user_id = ? AND a.status = 'active' AND b.status = 'active' AND b.user_id IN (`+ph+`)`, args...)
	if err != nil {
		return err
	}
	writeJSON(w, 200, s.presenceFor(ctx, visible))
	return nil
}

// offDutyGroupSilence drops people who are off duty from a group chat's
// notifications (DING still reaches them).
func (s *Server) offDutyGroupSilence(ctx context.Context, m *messageDTO, users []string) []string {
	if m.Ding || len(users) == 0 {
		return users
	}
	var typ string
	if err := s.DB.QueryRow(ctx, `SELECT type FROM conversations WHERE id = ?`, m.ConversationID).Scan(&typ); err != nil || typ != "group" {
		return users
	}
	on, _ := s.dutyOf(ctx, users)
	out := users[:0]
	for _, u := range users {
		if duty, uses := on[u]; uses && !duty {
			continue // off duty: the message waits in the chat
		}
		out = append(out, u)
	}
	return out
}

// ---------- chat look (per account) ----------

func (s *Server) getChatPrefs(w http.ResponseWriter, r *http.Request) error {
	var raw string
	if err := s.DB.QueryRow(r.Context(), `SELECT chat_prefs FROM users WHERE id = ?`, userID(r)).Scan(&raw); err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(raw))
	return nil
}

func (s *Server) putChatPrefs(w http.ResponseWriter, r *http.Request) error {
	data, err := io.ReadAll(io.LimitReader(r.Body, 16<<10+1))
	if err != nil || len(data) > 16<<10 {
		return badRequest("การตั้งค่ายาวเกินไป")
	}
	var v map[string]any
	if json.Unmarshal(data, &v) != nil {
		return badRequest("รูปแบบการตั้งค่าไม่ถูกต้อง")
	}
	clean, _ := json.Marshal(v)
	if _, err := s.DB.Exec(r.Context(), `UPDATE users SET chat_prefs = ? WHERE id = ?`, string(clean), userID(r)); err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(clean)
	return nil
}

// chatBackground keeps a picture the person chose as a chat background; only
// they can fetch it (a file with no chat or organization).
func (s *Server) chatBackground(w http.ResponseWriter, r *http.Request) error {
	me := userID(r)
	if !s.limiter.allow("chat-bg:"+me, 20) {
		return errf(429, "rate_limited", "เปลี่ยนพื้นหลังบ่อยเกินไป")
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, 3<<20+1))
	if err != nil || len(data) > 3<<20 {
		return errf(413, "too_large", "รูปใหญ่เกิน 3 MB")
	}
	mime := http.DetectContentType(data)
	if mime != "image/jpeg" && mime != "image/png" && mime != "image/webp" {
		return errf(415, "unsupported_type", "รองรับเฉพาะรูป JPG, PNG หรือ WebP")
	}
	id, err := s.storeJPEG(r.Context(), me, "chat-background", data)
	if err != nil {
		return err
	}
	_, _ = s.DB.Exec(r.Context(), `UPDATE files SET mime = ? WHERE id = ?`, mime, id)
	writeJSON(w, 201, map[string]string{"fileId": id})
	return nil
}
