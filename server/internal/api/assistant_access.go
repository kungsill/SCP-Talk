package api

import (
	"context"
	"database/sql"
	"net/http"

	"scptalk/server/internal/db"
)

func (s *Server) assistantAllowed(ctx context.Context, q db.Querier, org, uid, role string) bool {
	if roleRank[role] >= roleRank["admin"] {
		return true
	}
	var pilot bool
	err := q.QueryRow(ctx, `SELECT pilot_only FROM ai_access_policy WHERE org_id=?`, org).Scan(&pilot)
	if err == sql.ErrNoRows || (err == nil && !pilot) {
		return true
	}
	if err != nil {
		return false
	}
	var n int
	return q.QueryRow(ctx, `SELECT COUNT(*) FROM ai_pilot_members WHERE org_id=? AND user_id=?`, org, uid).Scan(&n) == nil && n > 0
}

func (s *Server) getAssistantAccess(w http.ResponseWriter, r *http.Request) error {
	org := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, org, "admin"); err != nil {
		return err
	}
	var pilot bool
	err := s.DB.QueryRow(r.Context(), `SELECT pilot_only FROM ai_access_policy WHERE org_id=?`, org).Scan(&pilot)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT user_id FROM ai_pilot_members WHERE org_id=? ORDER BY user_id`, org)
	if err != nil {
		return err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	writeJSON(w, 200, map[string]any{"pilotOnly": pilot, "userIds": ids})
	return rows.Err()
}

func (s *Server) setAssistantAccess(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID     string   `json:"orgId"`
		PilotOnly bool     `json:"pilotOnly"`
		UserIDs   []string `json:"userIds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "admin"); err != nil {
		return err
	}
	if len(in.UserIDs) > 500 {
		return badRequest("เลือกกลุ่มทดลองไม่เกิน 500 คน")
	}
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		for _, uid := range in.UserIDs {
			if _, err := orgRole(r.Context(), tx, in.OrgID, uid); err != nil {
				return err
			}
			var n int
			if err := tx.QueryRow(r.Context(), `SELECT COUNT(*) FROM org_members WHERE org_id=? AND user_id=? AND status='active'`, in.OrgID, uid).Scan(&n); err != nil {
				return err
			}
			if n != 1 {
				return badRequest("เลือกได้เฉพาะสมาชิกองค์กรนี้")
			}
		}
		if _, err := tx.Exec(r.Context(), `INSERT INTO ai_access_policy(org_id,pilot_only) VALUES(?,?) ON CONFLICT(org_id) DO UPDATE SET pilot_only=excluded.pilot_only`, in.OrgID, in.PilotOnly); err != nil {
			return err
		}
		if _, err := tx.Exec(r.Context(), `DELETE FROM ai_pilot_members WHERE org_id=?`, in.OrgID); err != nil {
			return err
		}
		for _, uid := range in.UserIDs {
			if _, err := tx.Exec(r.Context(), `INSERT INTO ai_pilot_members(org_id,user_id) VALUES(?,?) ON CONFLICT DO NOTHING`, in.OrgID, uid); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, in.OrgID, "assistant.access", in.OrgID, "")
	writeJSON(w, 200, map[string]bool{"ok": true})
	return nil
}
