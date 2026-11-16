package api

import (
	"context"
	"crypto/rand"
	"database/sql"
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"time"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

// Superadmin is a system-wide flag set only from the server command line
// (make-superadmin). It is deliberately not an organization role: anyone can
// create an organization, so an org role must never reach other people's
// accounts.

var errSelf = badRequest("ใช้กับบัญชีของตัวเองไม่ได้ ให้ใช้เมนูของตัวเองแทน")

func (s *Server) requireSuperadmin(r *http.Request) error {
	var ok bool
	if err := s.DB.QueryRow(r.Context(), `SELECT is_superadmin FROM users WHERE id = ?`, userID(r)).Scan(&ok); err != nil {
		return err
	}
	if !ok {
		return errForbidden
	}
	return nil
}

type adminUserDTO struct {
	ID                 string `json:"id"`
	DisplayName        string `json:"displayName"`
	Email              string `json:"email"`
	Title              string `json:"title"`
	Disabled           bool   `json:"disabled"`
	Superadmin         bool   `json:"superadmin"`
	Managed            bool   `json:"managed"`
	MustChangePassword bool   `json:"mustChangePassword"`
	CreatedAt          int64  `json:"createdAt"`
}

func (s *Server) adminUsers(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSuperadmin(r); err != nil {
		return err
	}
	q := `SELECT id, display_name, email, title, disabled, is_superadmin, managed_org_id IS NOT NULL, must_change_password, created_at FROM users`
	var args []any
	var where []string
	if term := strings.TrimSpace(r.URL.Query().Get("q")); term != "" {
		p := likePattern(term)
		where = append(where, `(LOWER(display_name) LIKE ? ESCAPE '\' OR LOWER(email) LIKE ? ESCAPE '\' OR LOWER(title) LIKE ? ESCAPE '\')`)
		args = append(args, p, p, p)
	}
	switch r.URL.Query().Get("status") {
	case "active":
		where = append(where, `disabled = FALSE`)
	case "disabled":
		where = append(where, `disabled = TRUE`)
	case "mustChange":
		where = append(where, `must_change_password = TRUE`)
	case "superadmin":
		where = append(where, `is_superadmin = TRUE`)
	}
	if len(where) > 0 {
		q += ` WHERE ` + strings.Join(where, ` AND `)
	}
	rows, err := s.DB.Query(r.Context(), q+` ORDER BY display_name LIMIT 500`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []adminUserDTO{}
	for rows.Next() {
		var u adminUserDTO
		if err := rows.Scan(&u.ID, &u.DisplayName, &u.Email, &u.Title, &u.Disabled, &u.Superadmin, &u.Managed, &u.MustChangePassword, &u.CreatedAt); err != nil {
			return err
		}
		u.Email = publicEmail(u.Email)
		out = append(out, u)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

// adminSummary counts every account for the cards on top of the page.
func (s *Server) adminSummary(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSuperadmin(r); err != nil {
		return err
	}
	var total, disabled, mustChange, supers int
	if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*),
		COALESCE(SUM(CASE WHEN disabled THEN 1 ELSE 0 END), 0),
		COALESCE(SUM(CASE WHEN must_change_password THEN 1 ELSE 0 END), 0),
		COALESCE(SUM(CASE WHEN is_superadmin THEN 1 ELSE 0 END), 0) FROM users`).Scan(&total, &disabled, &mustChange, &supers); err != nil {
		return err
	}
	writeJSON(w, 200, map[string]int{"total": total, "active": total - disabled, "disabled": disabled, "mustChange": mustChange, "superadmins": supers})
	return nil
}

// target loads the account an admin action applies to; never the caller.
func (s *Server) adminTarget(r *http.Request) (string, error) {
	if err := s.requireSuperadmin(r); err != nil {
		return "", err
	}
	id := r.PathValue("id")
	var n int
	if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM users WHERE id = ?`, id).Scan(&n); err != nil {
		return "", err
	}
	if n == 0 {
		return "", errNotFound
	}
	if id == userID(r) {
		return "", errSelf
	}
	return id, nil
}

// revokeAll ends every live session of uid and returns their ids for kicking.
func revokeAll(ctx context.Context, tx *db.Tx, uid string) ([]string, error) {
	rows, err := tx.Query(ctx, `SELECT id FROM sessions WHERE user_id = ? AND revoked_at IS NULL`, uid)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	_, err = tx.Exec(ctx, `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`, now(), uid)
	return ids, err
}

// tempPasswordChars leaves out look-alikes (0/O, 1/l/I) so it can be read out.
const tempPasswordChars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"

func randomTempPassword() (string, error) {
	for {
		b := make([]byte, 10)
		for i := range b {
			n, err := rand.Int(rand.Reader, big.NewInt(int64(len(tempPasswordChars))))
			if err != nil {
				return "", err
			}
			b[i] = tempPasswordChars[n.Int64()]
		}
		p := string(b)
		if strings.ContainsAny(p, "23456789") && strings.IndexFunc(p, func(c rune) bool { return c > '9' }) >= 0 {
			return p, nil
		}
	}
}

// adminResetPassword: imported staff go back to their org's temporary
// password; anyone else gets a random one, returned once. Either way the
// password must be changed at the next login and stops working in 14 days.
func (s *Server) adminResetPassword(w http.ResponseWriter, r *http.Request) error {
	target, err := s.adminTarget(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	var staffHash sql.NullString
	if err := s.DB.QueryRow(ctx, `SELECT o.staff_password_hash FROM users u LEFT JOIN organizations o ON o.id = u.managed_org_id WHERE u.id = ?`, target).Scan(&staffHash); err != nil {
		return err
	}
	temp, hash := "", staffHash.String
	if !staffHash.Valid {
		if temp, err = randomTempPassword(); err != nil {
			return err
		}
		if hash, err = auth.HashPassword(temp); err != nil {
			return err
		}
	}
	var sessions []string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = ?, must_change_password = TRUE, initial_password_expires_at = ?, updated_at = ? WHERE id = ?`,
			hash, time.Now().Add(staffPasswordDays*24*time.Hour).UnixMilli(), now(), target); err != nil {
			return err
		}
		var err error
		if sessions, err = revokeAll(ctx, tx, target); err != nil {
			return err
		}
		s.audit(ctx, tx, r, "", "admin.password_reset", target, "")
		return nil
	})
	if err != nil {
		return err
	}
	for _, sid := range sessions {
		s.kickSession(ctx, target, sid)
	}
	writeJSON(w, 200, map[string]string{"temporaryPassword": temp})
	return nil
}

func (s *Server) adminSetDisabled(disabled bool) handler {
	action := "admin.user_enabled"
	if disabled {
		action = "admin.user_disabled"
	}
	return func(w http.ResponseWriter, r *http.Request) error {
		target, err := s.adminTarget(r)
		if err != nil {
			return err
		}
		ctx := r.Context()
		var sessions []string
		err = s.DB.InTx(ctx, func(tx *db.Tx) error {
			if _, err := tx.Exec(ctx, `UPDATE users SET disabled = ?, updated_at = ? WHERE id = ?`, disabled, now(), target); err != nil {
				return err
			}
			if disabled {
				var err error
				if sessions, err = revokeAll(ctx, tx, target); err != nil {
					return err
				}
			}
			s.audit(ctx, tx, r, "", action, target, "")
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
}

type auditDTO struct {
	ID         string  `json:"id"`
	OrgName    *string `json:"orgName"`
	ActorID    *string `json:"actorId"`
	ActorName  *string `json:"actorName"`
	Action     string  `json:"action"`
	Target     string  `json:"target"`
	TargetName *string `json:"targetName"`
	Detail     string  `json:"detail"`
	IP         string  `json:"ip"`
	CreatedAt  int64   `json:"createdAt"`
}

func (s *Server) adminAudit(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireSuperadmin(r); err != nil {
		return err
	}
	qs := r.URL.Query()
	q := `SELECT a.id, o.name, a.actor_id, ua.display_name, a.action, a.target, ut.display_name, a.detail, a.ip, a.created_at
		FROM audit_logs a
		LEFT JOIN organizations o ON o.id = a.org_id
		LEFT JOIN users ua ON ua.id = a.actor_id
		LEFT JOIN users ut ON ut.id = a.target
		WHERE 1 = 1`
	var args []any
	if u := qs.Get("user"); u != "" {
		q += ` AND (a.actor_id = ? OR a.target = ?)`
		args = append(args, u, u)
	}
	if a := qs.Get("action"); a != "" {
		q += ` AND a.action LIKE ? ESCAPE '\'`
		args = append(args, strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(a)+"%")
	}
	if b, err := strconv.ParseInt(qs.Get("before"), 10, 64); err == nil {
		q += ` AND a.created_at < ?`
		args = append(args, b)
	}
	limit, err := strconv.Atoi(qs.Get("limit"))
	if err != nil || limit <= 0 {
		limit = 100
	}
	if limit > 200 {
		limit = 200
	}
	q += ` ORDER BY a.created_at DESC, a.id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.DB.Query(r.Context(), q, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []auditDTO{}
	for rows.Next() {
		var a auditDTO
		var org, actor, actorName, targetName sql.NullString
		if err := rows.Scan(&a.ID, &org, &actor, &actorName, &a.Action, &a.Target, &targetName, &a.Detail, &a.IP, &a.CreatedAt); err != nil {
			return err
		}
		a.OrgName, a.ActorID, a.ActorName, a.TargetName = nullable(org), nullable(actor), nullable(actorName), nullable(targetName)
		out = append(out, a)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func nullable(n sql.NullString) *string {
	if !n.Valid {
		return nil
	}
	return &n.String
}
