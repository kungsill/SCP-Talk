package api

import (
	"context"
	"database/sql"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"scptalk/server/internal/db"
)

// Cap receipts immediately before the first outstanding DING. The subquery is
// evaluated inside the update so sending a reply cannot bypass acknowledgement.
const readCap = `COALESCE((SELECT MIN(dm.seq) - 1 FROM ding_recipients dr
 JOIN messages dm ON dm.id = dr.message_id WHERE dr.user_id = conversation_members.user_id
 AND dm.conversation_id = conversation_members.conversation_id AND dr.acked_at IS NULL
 AND dm.recalled_at IS NULL), ?)`

func (s *Server) publishSenderRead(ctx context.Context, members []string, convID, uid string) {
	var seq int64
	if err := s.DB.QueryRow(ctx, `SELECT last_read_seq FROM conversation_members WHERE conversation_id = ? AND user_id = ?`, convID, uid).Scan(&seq); err != nil {
		s.Log.Error("load sender receipt", "err", err)
		return
	}
	s.Pub.To(ctx, members, "conversation.read", map[string]any{"conversationId": convID, "userId": uid, "seq": seq})
}

func (s *Server) searchMessages(w http.ResponseWriter, r *http.Request) error {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" || utf8.RuneCountInString(q) > 200 {
		return badRequest("กรุณาระบุคำค้น 1–200 ตัวอักษร")
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	// '!' is the explicit escape character on both SQLite and PostgreSQL.
	term := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(strings.ToLower(q)) + "%"
	// conversationId: search inside one chat only.
	inConv, args := "", []any{now(), term, userID(r)}
	if cid := r.URL.Query().Get("conversationId"); cid != "" {
		inConv = " AND m.conversation_id = ?"
		args = append(args, cid)
	}
	args = append(args, limit)
	rows, err := s.DB.Query(r.Context(), `SELECT `+messageCols+messageFrom+`
 WHERE m.type = 'text' AND m.sticker = '' AND m.recalled_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > ?) AND LOWER(m.body) LIKE ? ESCAPE '!'
 AND NOT EXISTS (SELECT 1 FROM conversations sc WHERE sc.id = m.conversation_id AND sc.secret = TRUE)
 AND EXISTS (SELECT 1 FROM conversation_members cm WHERE cm.conversation_id = m.conversation_id
 AND cm.user_id = ? AND cm.left_at IS NULL)`+inConv+` ORDER BY m.created_at DESC, m.id LIMIT ?`, args...)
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
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) forwardMessage(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		To []string `json:"to"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	targets := uniq(in.To, "")
	if len(targets) == 0 || len(targets) > 20 {
		return badRequest("เลือกห้องปลายทาง 1–20 ห้อง")
	}
	me, ctx := userID(r), r.Context()
	if !s.msgLimiter.allow(me, limitMessages) {
		return errf(429, "rate_limited", "ส่งข้อความเร็วเกินไป")
	}
	out := []*messageDTO{}
	recipients := map[string][]string{}
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		// Serialize with recall before reading attachment metadata. This also
		// protects shared storage from deletion during a concurrent forward.
		if _, err := tx.Exec(ctx, `UPDATE messages SET forwarded_from = forwarded_from WHERE id = ?`, r.PathValue("id")); err != nil {
			return err
		}
		src, err := scanMessage(tx.QueryRow(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.id = ?`, r.PathValue("id")))
		if err != nil {
			return err
		}
		if _, _, err := convMembership(ctx, tx, src.ConversationID, me); err != nil {
			return err
		}
		if src.Recalled || src.Type == "system" {
			return badRequest("ส่งต่อข้อความนี้ไม่ได้")
		}
		var sourceSecret bool
		if err := tx.QueryRow(ctx, `SELECT secret FROM conversations WHERE id = ?`, src.ConversationID).Scan(&sourceSecret); err != nil {
			return err
		}
		if sourceSecret {
			return badRequest("ไม่อนุญาตให้ส่งต่อข้อความจากห้องเข้ารหัส")
		}
		for _, id := range targets {
			var destinationSecret bool
			if err := tx.QueryRow(ctx, `SELECT secret FROM conversations WHERE id = ?`, id).Scan(&destinationSecret); err != nil {
				return err
			}
			if destinationSecret {
				return badRequest("ไม่สามารถส่งต่อเข้าห้องเข้ารหัส")
			}
			if _, _, err := convMembership(ctx, tx, id, me); err != nil {
				return err
			}
			var fileID *string
			if src.File != nil {
				idCopy := newID()
				res, err := tx.Exec(ctx, `INSERT INTO files (id, uploader_id, conversation_id, name, mime, size, sha256, storage_key, created_at)
     SELECT ?, ?, ?, name, mime, size, sha256, storage_key, ? FROM files WHERE id = ? AND deleted_at IS NULL`, idCopy, me, id, now(), src.File.ID)
				if err != nil {
					return err
				}
				if n, _ := res.RowsAffected(); n != 1 {
					return badRequest("ไฟล์ถูกลบแล้ว")
				}
				fileID = &idCopy
			}
			// Forwarded DINGs are ordinary copies; recipients must be selected afresh.
			m, err := s.insertMessage(ctx, tx, id, &me, nil, src.Type, src.Body, fileID, nil)
			if err != nil {
				return err
			}
			origin := src.SenderName
			if src.ForwardedFrom != "" {
				origin = src.ForwardedFrom
			}
			if _, err := tx.Exec(ctx, `UPDATE messages SET forwarded_from = ? WHERE id = ?`, origin, m.ID); err != nil {
				return err
			}
			m.ForwardedFrom = origin
			out = append(out, m)
			recipients[id], err = activeMembers(ctx, tx, id)
			if err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, m := range out {
		s.Pub.To(ctx, recipients[m.ConversationID], "message.new", m)
		s.publishSenderRead(ctx, recipients[m.ConversationID], m.ConversationID, me)
		s.pushMessage(ctx, m, recipients[m.ConversationID])
	}
	writeJSON(w, 201, out)
	return nil
}

func (s *Server) authorizedDing(ctx context.Context, q db.Querier, id, uid string) (*messageDTO, error) {
	m, err := scanMessage(q.QueryRow(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.id = ?`, id))
	if err != nil {
		return nil, err
	}
	if _, _, err := convMembership(ctx, q, m.ConversationID, uid); err != nil {
		return nil, err
	}
	if !m.Ding || m.Recalled {
		return nil, errNotFound
	}
	return m, nil
}

func (s *Server) dingState(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if _, err := s.authorizedDing(ctx, s.DB, r.PathValue("id"), userID(r)); err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT u.id, u.display_name, dr.acked_at FROM ding_recipients dr JOIN users u ON u.id = dr.user_id WHERE dr.message_id = ? ORDER BY u.display_name, u.id`, r.PathValue("id"))
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name string
		var ack sql.NullInt64
		if err := rows.Scan(&id, &name, &ack); err != nil {
			return err
		}
		var at any
		if ack.Valid {
			at = ack.Int64
		}
		out = append(out, map[string]any{"userId": id, "displayName": name, "ackedAt": at})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) pendingDings(w http.ResponseWriter, r *http.Request) error {
	ctx, id := r.Context(), r.PathValue("id")
	if _, _, err := convMembership(ctx, s.DB, id, userID(r)); err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT `+messageCols+messageFrom+` JOIN ding_recipients dr ON dr.message_id = m.id
 WHERE m.conversation_id = ? AND dr.user_id = ? AND dr.acked_at IS NULL AND m.recalled_at IS NULL ORDER BY m.seq`, id, userID(r))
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
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) ackDing(w http.ResponseWriter, r *http.Request) error {
	ctx, uid, id := r.Context(), userID(r), r.PathValue("id")
	var m *messageDTO
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		var err error
		m, err = s.authorizedDing(ctx, tx, id, uid)
		if err != nil {
			return err
		}
		res, err := tx.Exec(ctx, `UPDATE ding_recipients SET acked_at = COALESCE(acked_at, ?) WHERE message_id = ? AND user_id = ?`, now(), id, uid)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return errForbidden
		}
		return nil
	})
	if err != nil {
		return err
	}
	members, err := activeMembers(ctx, s.DB, m.ConversationID)
	if err != nil {
		return err
	}
	s.Pub.To(ctx, members, "message.ding_ack", map[string]any{"conversationId": m.ConversationID, "messageId": id, "userId": uid})
	w.WriteHeader(204)
	return nil
}
