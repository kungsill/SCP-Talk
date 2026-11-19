package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
)

type notificationDTO struct {
	ID        string          `json:"id"`
	Type      string          `json:"type"`
	Title     string          `json:"title"`
	Body      string          `json:"body"`
	Data      json.RawMessage `json:"data"`
	CreatedAt int64           `json:"createdAt"`
	Read      bool            `json:"read"`
}

// notify stores a notification per user and pushes it in realtime.
func (s *Server) notify(ctx context.Context, userIDs []string, typ, title, body string, data any) {
	raw, _ := json.Marshal(data)
	t := now()
	for _, uid := range userIDs {
		n := notificationDTO{ID: newID(), Type: typ, Title: title, Body: body, Data: raw, CreatedAt: t}
		if _, err := s.DB.Exec(ctx, `INSERT INTO notifications (id, user_id, type, title, body, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			n.ID, uid, typ, title, body, string(raw), t); err != nil {
			s.Log.Error("notify insert failed", "err", err)
			continue
		}
		s.Pub.To(ctx, []string{uid}, "notification.new", n)
		var fields map[string]string
		if json.Unmarshal(raw, &fields) == nil {
			s.queuePush(ctx, []string{uid}, "SCP Talk", "คุณมีการแจ้งเตือนใหม่", fields)
		}
	}
}

func (s *Server) listNotifications(w http.ResponseWriter, r *http.Request) error {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	if before <= 0 {
		before = now() + 1
	}
	q := `SELECT id, type, title, body, data, created_at, read_at FROM notifications WHERE user_id = ? AND created_at < ?`
	args := []any{userID(r), before}
	if typ := r.URL.Query().Get("type"); typ != "" {
		q += ` AND type = ?`
		args = append(args, typ)
	}
	if r.URL.Query().Get("unread") == "1" {
		q += ` AND read_at IS NULL`
	}
	q += ` ORDER BY created_at DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.DB.Query(r.Context(), q, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []notificationDTO{}
	for rows.Next() {
		var n notificationDTO
		var data string
		var read sql.NullInt64
		if err := rows.Scan(&n.ID, &n.Type, &n.Title, &n.Body, &data, &n.CreatedAt, &read); err != nil {
			return err
		}
		n.Data = json.RawMessage(data)
		n.Read = read.Valid
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	var unread int
	if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL`, userID(r)).Scan(&unread); err != nil {
		return err
	}
	writeJSON(w, 200, map[string]any{"items": out, "unread": unread})
	return nil
}

func (s *Server) readNotification(w http.ResponseWriter, r *http.Request) error {
	res, err := s.DB.Exec(r.Context(), `UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL`, now(), r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	_ = res
	w.WriteHeader(204)
	return nil
}

func (s *Server) readAllNotifications(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.DB.Exec(r.Context(), `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL`, now(), userID(r)); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}
