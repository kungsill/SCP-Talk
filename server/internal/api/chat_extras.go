package api

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/db"
)

// Chat features beyond the original app: mentions, editing, pins and
// per-member read status.

// validMentions keeps mentions of current members; "all" needs a group owner/admin.
func (s *Server) validMentions(ctx context.Context, q db.Querier, convID, me string, members, want []string) ([]string, error) {
	in := map[string]bool{}
	for _, m := range members {
		in[m] = true
	}
	seen := map[string]bool{}
	out := []string{}
	for _, uid := range want {
		if seen[uid] || uid == me {
			continue
		}
		seen[uid] = true
		if uid == "all" {
			role, typ, err := convMembership(ctx, q, convID, me)
			if err != nil {
				return nil, err
			}
			if typ != "group" || (role != "owner" && role != "admin") {
				return nil, errf(403, "forbidden", "เฉพาะเจ้าของหรือผู้ดูแลกลุ่มที่ใช้ @ทุกคน ได้")
			}
			out = append(out, uid)
			continue
		}
		if in[uid] {
			out = append(out, uid)
		}
		if len(out) > 50 {
			return nil, badRequest("กล่าวถึงได้ไม่เกิน 50 คน")
		}
	}
	return out, nil
}

// notifyMentions alerts mentioned people. Encrypted rooms never leak text.
func (s *Server) notifyMentions(ctx context.Context, m *messageDTO, members []string, secret bool) {
	if len(m.Mentions) == 0 || m.SenderID == nil {
		return
	}
	var targets []string
	if m.Mentions[0] == "all" || contains(m.Mentions, "all") {
		for _, u := range members {
			if u != *m.SenderID {
				targets = append(targets, u)
			}
		}
	} else {
		targets = m.Mentions
	}
	body := m.SenderName + " กล่าวถึงคุณ"
	if !secret && m.Type == "text" {
		body += ": " + clip(m.Body, 120)
	}
	s.notify(ctx, targets, "message.mention", "มีคนกล่าวถึงคุณ", body, map[string]string{"conversationId": m.ConversationID, "messageId": m.ID})
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// editMessage lets the sender correct a text message within the recall window.
func (s *Server) editMessage(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Body string `json:"body"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	id, me := r.PathValue("id"), userID(r)
	var convID, typ string
	var sender sql.NullString
	var created int64
	var recalled sql.NullInt64
	var secret bool
	err := s.DB.QueryRow(ctx, `SELECT m.conversation_id, CASE WHEN m.sticker <> '' THEN 'sticker' ELSE m.type END, m.sender_id, m.created_at, m.recalled_at, c.secret FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ?`, id).
		Scan(&convID, &typ, &sender, &created, &recalled, &secret)
	if err != nil {
		return err
	}
	if _, _, err := convMembership(ctx, s.DB, convID, me); err != nil {
		return errNotFound
	}
	if !sender.Valid || sender.String != me {
		return errf(403, "forbidden", "แก้ไขได้เฉพาะข้อความของตนเอง")
	}
	if typ != "text" || recalled.Valid {
		return badRequest("แก้ไขได้เฉพาะข้อความตัวอักษรที่ยังไม่ถูกยกเลิก")
	}
	if secret {
		return badRequest("ข้อความในห้องเข้ารหัสแก้ไขจากเว็บไม่ได้")
	}
	if time.Since(time.UnixMilli(created)) > s.Cfg.RecallWindow {
		return badRequest("เลยเวลาที่แก้ไขข้อความได้แล้ว")
	}
	body := strings.TrimSpace(in.Body)
	if body == "" || utf8.RuneCountInString(body) > 5000 {
		return badRequest("ข้อความต้องมี 1–5,000 ตัวอักษร")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE messages SET body = ?, edited_at = ? WHERE id = ?`, body, now(), id); err != nil {
		return err
	}
	msg, err := scanMessage(s.DB.QueryRow(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.id = ?`, id))
	if err != nil {
		return err
	}
	if err := attachReactions(ctx, s.DB, msg); err != nil {
		return err
	}
	members, err := activeMembers(ctx, s.DB, convID)
	if err != nil {
		return err
	}
	s.Pub.To(ctx, members, "message.updated", msg)
	writeJSON(w, 200, msg)
	return nil
}

const maxPins = 50

func (s *Server) listPins(w http.ResponseWriter, r *http.Request) error {
	ctx, convID := r.Context(), r.PathValue("id")
	if _, _, err := convMembership(ctx, s.DB, convID, userID(r)); err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT `+messageCols+messageFrom+` JOIN conversation_pins p ON p.message_id = m.id
		WHERE p.conversation_id = ? AND m.recalled_at IS NULL ORDER BY p.pinned_at DESC`, convID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []*messageDTO{}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return err
		}
		if !m.Recalled {
			out = append(out, m)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	if err := attachReactions(ctx, s.DB, out...); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

// setPin pins (PUT) or unpins (DELETE) a message for everyone in the conversation.
func (s *Server) setPin(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	convID, msgID, me := r.PathValue("id"), r.PathValue("mid"), userID(r)
	if _, _, err := convMembership(ctx, s.DB, convID, me); err != nil {
		return err
	}
	if r.Method == http.MethodDelete {
		if _, err := s.DB.Exec(ctx, `DELETE FROM conversation_pins WHERE conversation_id = ? AND message_id = ?`, convID, msgID); err != nil {
			return err
		}
	} else {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM messages WHERE id = ? AND conversation_id = ? AND recalled_at IS NULL AND type <> 'system'`, msgID, convID).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return errNotFound
		}
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM conversation_pins WHERE conversation_id = ?`, convID).Scan(&n); err != nil {
			return err
		}
		if n >= maxPins {
			return badRequest("ปักหมุดได้สูงสุด 50 ข้อความต่อห้อง")
		}
		if _, err := s.DB.Exec(ctx, `INSERT INTO conversation_pins (conversation_id, message_id, pinned_by, pinned_at) VALUES (?, ?, ?, ?) ON CONFLICT (conversation_id, message_id) DO NOTHING`, convID, msgID, me, now()); err != nil {
			return err
		}
	}
	members, err := activeMembers(ctx, s.DB, convID)
	if err != nil {
		return err
	}
	s.Pub.To(ctx, members, "conversation.pins", map[string]string{"conversationId": convID})
	w.WriteHeader(204)
	return nil
}

// messageReads lists who in the conversation has read a message.
func (s *Server) messageReads(w http.ResponseWriter, r *http.Request) error {
	ctx, id := r.Context(), r.PathValue("id")
	var convID string
	var seq int64
	var sender sql.NullString
	if err := s.DB.QueryRow(ctx, `SELECT conversation_id, seq, sender_id FROM messages WHERE id = ?`, id).Scan(&convID, &seq, &sender); err != nil {
		return err
	}
	if _, _, err := convMembership(ctx, s.DB, convID, userID(r)); err != nil {
		return errNotFound
	}
	rows, err := s.DB.Query(ctx, `SELECT u.id, u.display_name, cm.last_read_seq FROM conversation_members cm JOIN users u ON u.id = cm.user_id
		WHERE cm.conversation_id = ? AND cm.left_at IS NULL ORDER BY u.display_name`, convID)
	if err != nil {
		return err
	}
	defer rows.Close()
	type reader struct {
		UserID      string `json:"userId"`
		DisplayName string `json:"displayName"`
		Read        bool   `json:"read"`
	}
	out := []reader{}
	for rows.Next() {
		var x reader
		var last int64
		if err := rows.Scan(&x.UserID, &x.DisplayName, &last); err != nil {
			return err
		}
		if sender.Valid && x.UserID == sender.String {
			continue
		}
		x.Read = last >= seq
		out = append(out, x)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}
