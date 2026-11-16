package api

import (
	"database/sql"
	"net/http"
	"time"

	"scptalk/server/internal/db"
)

// staffPasswordDays is how long a temporary staff password works.
const staffPasswordDays = 14

// resetStaffPassword lets HRD (an org owner/admin) put an account the org's
// staff import created back on the temporary password for another 14 days.
// Accounts people registered themselves are never touched.
func (s *Server) resetStaffPassword(w http.ResponseWriter, r *http.Request) error {
	orgID, target := r.PathValue("id"), r.PathValue("uid")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	ctx := r.Context()
	var hash sql.NullString
	if err := s.DB.QueryRow(ctx, `SELECT o.staff_password_hash FROM organizations o
		JOIN users u ON u.managed_org_id = o.id
		JOIN org_members m ON m.org_id = o.id AND m.user_id = u.id AND m.status = 'active'
		WHERE o.id = ? AND u.id = ?`, orgID, target).Scan(&hash); err == sql.ErrNoRows || (err == nil && !hash.Valid) {
		return errNotFound
	} else if err != nil {
		return err
	}
	var sessions []string
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		t := now()
		if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = ?, must_change_password = TRUE, initial_password_expires_at = ?, updated_at = ? WHERE id = ?`,
			hash.String, time.Now().Add(staffPasswordDays*24*time.Hour).UnixMilli(), t, target); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id FROM sessions WHERE user_id = ? AND revoked_at IS NULL`, target)
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			sessions = append(sessions, id)
		}
		rows.Close()
		if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`, t, target); err != nil {
			return err
		}
		s.audit(ctx, tx, r, orgID, "member.password_reset", target, "")
		return nil
	})
	if err != nil {
		return err
	}
	for _, sid := range sessions {
		s.kickSession(ctx, target, sid)
	}
	w.WriteHeader(204)
	return nil
}
