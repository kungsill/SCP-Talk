package api

import (
	"context"
	"database/sql"
	"net/http"
	"scptalk/server/internal/db"
)

func (s *Server) getAssistantNotifyRoutes(w http.ResponseWriter, r *http.Request) error {
	org := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT a.id,a.name,COALESCE(n.to_assistant,FALSE) FROM notify_apps a LEFT JOIN ai_notify_routes n ON n.app_id=a.id WHERE a.org_id=? AND a.revoked_at IS NULL ORDER BY a.name`, org)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name string
		var to bool
		if err := rows.Scan(&id, &name, &to); err != nil {
			return err
		}
		out = append(out, map[string]any{"appId": id, "name": name, "toAssistant": to})
	}
	writeJSON(w, 200, out)
	return rows.Err()
}
func (s *Server) setAssistantNotifyRoute(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID       string `json:"orgId"`
		AppID       string `json:"appId"`
		ToAssistant bool   `json:"toAssistant"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	var n int
	if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM notify_apps WHERE id=? AND org_id=? AND revoked_at IS NULL`, in.AppID, in.OrgID).Scan(&n); err != nil {
		return err
	}
	if n != 1 {
		return errNotFound
	}
	_, err := s.DB.Exec(r.Context(), `INSERT INTO ai_notify_routes(app_id,org_id,to_assistant) VALUES(?,?,?) ON CONFLICT(app_id) DO UPDATE SET to_assistant=excluded.to_assistant`, in.AppID, in.OrgID, in.ToAssistant)
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, in.OrgID, "assistant.notify-route", in.AppID, "")
	writeJSON(w, 200, map[string]bool{"ok": true})
	return nil
}

// Preserve normal Notify consent and idempotency. Only the chosen recipient's room is opened.
func (s *Server) mirrorNotifyToAssistant(ctx context.Context, tx *db.Tx, appID, uid, text string) (*messageDTO, error) {
	var org string
	err := tx.QueryRow(ctx, `SELECT org_id FROM ai_notify_routes WHERE app_id=? AND to_assistant=TRUE`, appID).Scan(&org)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	a, err := s.loadAssistant(ctx, tx, org)
	if err != nil || a == nil || !a.Enabled {
		return nil, err
	}
	role, err := orgRole(ctx, tx, org, uid)
	if err != nil {
		return nil, err
	}
	if role == "" || !s.assistantAllowed(ctx, tx, org, uid, role) {
		return nil, nil
	}
	cid, err := s.assistantRoomFor(ctx, tx, a, uid)
	if err != nil {
		return nil, err
	}
	return s.insertMessage(ctx, tx, cid, &a.UserID, nil, "text", clip(text, 5000), nil, nil)
}

func (s *Server) assistantRoomFor(ctx context.Context, tx *db.Tx, a *assistantRow, uid string) (string, error) {
	org := a.OrgID
	if _, err := tx.Exec(ctx, `UPDATE ai_assistants SET updated_at=updated_at WHERE org_id=?`, org); err != nil {
		return "", err
	}
	var cid string
	err := tx.QueryRow(ctx, `SELECT conversation_id FROM ai_rooms WHERE org_id=? AND user_id=?`, org, uid).Scan(&cid)
	if err == sql.ErrNoRows {
		cid = newID()
		if _, err := tx.Exec(ctx, `INSERT INTO conversations(id,type,org_id,name,direct_key,created_by,created_at,updated_at) VALUES(?,'direct',?,?,?,?,?,?)`, cid, org, a.Name, "assistant:"+org+":"+uid, uid, now(), now()); err != nil {
			return "", err
		}
		for _, member := range []string{uid, a.UserID} {
			if _, err := tx.Exec(ctx, `INSERT INTO conversation_members(conversation_id,user_id,role,joined_at) VALUES(?,?,'member',?)`, cid, member, now()); err != nil {
				return "", err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO ai_rooms(org_id,user_id,conversation_id) VALUES(?,?,?)`, org, uid, cid); err != nil {
			return "", err
		}
	} else if err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `UPDATE conversation_members SET left_at=NULL WHERE conversation_id=? AND user_id=?`, cid, uid); err != nil {
		return "", err
	}
	return cid, nil
}
