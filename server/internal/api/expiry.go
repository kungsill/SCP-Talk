package api

import (
	"context"
	"net/http"
	"time"
)

func (s *Server) setRetention(w http.ResponseWriter, r *http.Request) error {
	id := r.PathValue("id")
	role, typ, err := convMembership(r.Context(), s.DB, id, userID(r))
	if err != nil {
		return err
	}
	if typ == "group" && roleRank[role] < roleRank["admin"] {
		return errForbidden
	}
	var in struct {
		Seconds int `json:"seconds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Seconds != 0 && (in.Seconds < 60 || in.Seconds > 604800) {
		return badRequest("เลือกเวลา 1 นาทีถึง 7 วัน หรือ 0 เพื่อปิด")
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE conversations SET retention_seconds = ?,updated_at = ? WHERE id = ?`, in.Seconds, now(), id); err != nil {
		return err
	}
	members, err := activeMembers(r.Context(), s.DB, id)
	if err != nil {
		return err
	}
	s.Pub.To(r.Context(), members, "conversation.updated", map[string]string{"conversationId": id})
	return s.getConversation(w, r)
}
func (s *Server) ExpireOnce(ctx context.Context) {
	s.purgeAttendancePhotos(ctx)
	s.sendBackoffice(ctx)
	s.syncAllAutoGroups(ctx)
	rows, err := s.DB.Query(ctx, `SELECT id,conversation_id,seq,file_id FROM messages WHERE expires_at <= ? AND recalled_at IS NULL LIMIT 500`, now())
	if err != nil {
		return
	}
	type expired struct {
		id, conv string
		seq      int64
		file     *string
	}
	var out []expired
	for rows.Next() {
		var e expired
		if err := rows.Scan(&e.id, &e.conv, &e.seq, &e.file); err == nil {
			out = append(out, e)
		}
	}
	rows.Close()
	for _, e := range out {
		res, err := s.DB.Exec(ctx, `UPDATE messages SET body = '', sticker = '', recalled_at = ? WHERE id = ? AND recalled_at IS NULL AND expires_at <= ?`, now(), e.id, now())
		if err != nil {
			continue
		}
		if n, _ := res.RowsAffected(); n == 0 {
			continue
		}
		if e.file != nil {
			_, _ = s.DB.Exec(ctx, `UPDATE files SET deleted_at = ? WHERE id = ?`, now(), *e.file)
			s.removeStoredFile(ctx, *e.file)
		}
		members, _ := activeMembers(ctx, s.DB, e.conv)
		s.Pub.To(ctx, members, "message.recalled", map[string]any{"conversationId": e.conv, "messageId": e.id, "seq": e.seq, "expired": true})
	}
}
func (s *Server) RunExpiry(ctx context.Context) {
	t := time.NewTicker(5 * time.Second)
	defer t.Stop()
	for {
		s.ExpireOnce(ctx)
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
