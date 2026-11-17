package api

import (
	"context"
	"net/http"
	"regexp"
	"strings"

	"scptalk/server/internal/db"
)

// reactionDTO groups everyone who reacted to a message with the same emoji.
type reactionDTO struct {
	Emoji   string   `json:"emoji"`
	UserIDs []string `json:"userIds"`
}

// The quick reactions offered under a message; anything else is refused so the
// row stays a short, readable summary.
var allowedReactions = map[string]bool{"👍": true, "❤️": true, "😂": true, "😮": true, "😢": true, "🙏": true, "✅": true}

// A sticker body names a file the web app ships: "<pack>/<sticker>".
var stickerRe = regexp.MustCompile(`^[a-z0-9]{1,20}/[a-z0-9_-]{1,40}$`)

// attachReactions fills in the reactions of msgs with one query.
func attachReactions(ctx context.Context, q db.Querier, msgs ...*messageDTO) error {
	if len(msgs) == 0 {
		return nil
	}
	byID := make(map[string]*messageDTO, len(msgs))
	args := make([]any, 0, len(msgs))
	for _, m := range msgs {
		if m == nil || m.Recalled {
			continue
		}
		m.Reactions = nil
		byID[m.ID] = m
		args = append(args, m.ID)
	}
	if len(args) == 0 {
		return nil
	}
	rows, err := q.Query(ctx, `SELECT message_id, emoji, user_id FROM message_reactions WHERE message_id IN (?`+strings.Repeat(",?", len(args)-1)+`) ORDER BY created_at, user_id`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var mid, emoji, uid string
		if err := rows.Scan(&mid, &emoji, &uid); err != nil {
			return err
		}
		m := byID[mid]
		found := false
		for i := range m.Reactions {
			if m.Reactions[i].Emoji == emoji {
				m.Reactions[i].UserIDs = append(m.Reactions[i].UserIDs, uid)
				found = true
				break
			}
		}
		if !found {
			m.Reactions = append(m.Reactions, reactionDTO{Emoji: emoji, UserIDs: []string{uid}})
		}
	}
	return rows.Err()
}

// setReaction adds or changes (PUT) or removes (DELETE) the caller's reaction.
func (s *Server) setReaction(w http.ResponseWriter, r *http.Request) error {
	ctx, id, me := r.Context(), r.PathValue("id"), userID(r)
	m, err := scanMessage(s.DB.QueryRow(ctx, `SELECT `+messageCols+messageFrom+` WHERE m.id = ?`, id))
	if err != nil {
		return err
	}
	if _, _, err := convMembership(ctx, s.DB, m.ConversationID, me); err != nil {
		return err
	}
	if r.Method == http.MethodDelete {
		if _, err := s.DB.Exec(ctx, `DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?`, id, me); err != nil {
			return err
		}
	} else {
		var in struct {
			Emoji string `json:"emoji"`
		}
		if err := decode(r, &in); err != nil {
			return err
		}
		if !allowedReactions[in.Emoji] {
			return badRequest("อิโมจินี้ใช้ตอบข้อความไม่ได้")
		}
		if m.Recalled || m.Type == "system" {
			return badRequest("ตอบข้อความนี้ด้วยอิโมจิไม่ได้")
		}
		if !s.msgLimiter.allow(me, limitMessages) {
			return errf(429, "rate_limited", "กดเร็วเกินไป")
		}
		if _, err := s.DB.Exec(ctx, `INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)
 ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at`, id, me, in.Emoji, now()); err != nil {
			return err
		}
	}
	if err := attachReactions(ctx, s.DB, m); err != nil {
		return err
	}
	members, err := activeMembers(ctx, s.DB, m.ConversationID)
	if err != nil {
		return err
	}
	s.Pub.To(ctx, members, "message.updated", m)
	if r.Method == http.MethodDelete {
		w.WriteHeader(204)
		return nil
	}
	writeJSON(w, 200, m)
	return nil
}

// sendDriveFile posts an org Drive file into chats as a copy: people in the
// chat can open it there even without access to the Drive folder.
func (s *Server) sendDriveFile(w http.ResponseWriter, r *http.Request) error {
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
	f, _, _, _, err := s.orgFileAccess(r, r.PathValue("id"))
	if err != nil {
		return err
	}
	if f.Deleted {
		return errf(410, "gone", "ไฟล์ถูกลบแล้ว")
	}
	me, ctx := userID(r), r.Context()
	if !s.msgLimiter.allow(me, limitMessages) {
		return errf(429, "rate_limited", "ส่งข้อความเร็วเกินไป")
	}
	typ := "file"
	if strings.HasPrefix(f.Mime, "image/") {
		typ = "image"
	}
	out := []*messageDTO{}
	recipients := map[string][]string{}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		for _, conv := range targets {
			if _, _, err := convMembership(ctx, tx, conv, me); err != nil {
				return err
			}
			var secret bool
			if err := tx.QueryRow(ctx, `SELECT secret FROM conversations WHERE id = ?`, conv).Scan(&secret); err != nil {
				return err
			}
			if secret {
				return badRequest("ส่งไฟล์เข้าห้องเข้ารหัสจากที่นี่ไม่ได้")
			}
			copyID := newID()
			res, err := tx.Exec(ctx, `INSERT INTO files (id, uploader_id, conversation_id, name, mime, size, sha256, storage_key, created_at)
 SELECT ?, ?, ?, name, mime, size, sha256, storage_key, ? FROM files WHERE id = ? AND deleted_at IS NULL`, copyID, me, conv, now(), f.ID)
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n != 1 {
				return errf(410, "gone", "ไฟล์ถูกลบแล้ว")
			}
			m, err := s.insertMessage(ctx, tx, conv, &me, nil, typ, "", &copyID, nil)
			if err != nil {
				return err
			}
			out = append(out, m)
			if recipients[conv], err = activeMembers(ctx, tx, conv); err != nil {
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
