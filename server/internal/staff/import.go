// Package staff imports an organization's staff list from HR: accounts that
// log in with a national ID and a temporary password that must be changed.
package staff

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

// Row is one person, holding only the fields SCP Talk needs. Nothing else from
// the HR file (salary, bank, address, birthdate…) is ever read into it.
type Row struct {
	NationalID string `json:"nationalId"`
	Prefix     string `json:"prefix"`
	FirstName  string `json:"firstName"`
	LastName   string `json:"lastName"`
	Position   string `json:"position"`
	Unit       string `json:"unit"`     // หน่วยงาน
	Division   string `json:"division"` // ฝ่าย/แผนก
	Mission    string `json:"mission"`  // กลุ่มภารกิจ
	Phone      string `json:"phone"`
	Email      string `json:"email"`
}

type Options struct {
	Days   int // how long the temporary password works; 14 if zero
	DryRun bool
	Now    time.Time
}

// Report holds counts only, so it can be printed without exposing anyone.
type Report struct {
	Created     int   `json:"created"`
	Updated     int   `json:"updated"`
	Linked      int   `json:"linked"`
	Skipped     int   `json:"skipped"`
	SkippedRows []int `json:"skippedRows"` // 1-based positions in the input
	Departments int   `json:"departmentsCreated"`
}

var errDryRun = errors.New("dry run")

// CheckPassword applies the server's password rule to the temporary password.
func CheckPassword(pw string) error {
	if utf8.RuneCountInString(pw) < 8 || len(pw) > 72 {
		return errors.New("temporary password must be 8 to 72 characters")
	}
	var letter, digit bool
	for _, c := range pw {
		switch {
		case c >= '0' && c <= '9':
			digit = true
		case c > ' ':
			letter = true
		}
	}
	if !letter || !digit {
		return errors.New("temporary password needs letters and digits")
	}
	return nil
}

// Import creates or updates the accounts in rows as members of orgID.
// Existing passwords are never touched; only new accounts get the temporary
// password, which expires after opt.Days.
func Import(ctx context.Context, d *db.DB, key []byte, orgID, password string, rows []Row, opt Options) (Report, error) {
	var rep Report
	if err := CheckPassword(password); err != nil {
		return rep, err
	}
	if opt.Days <= 0 {
		opt.Days = 14
	}
	if opt.Now.IsZero() {
		opt.Now = time.Now()
	}
	nowMs := opt.Now.UnixMilli()
	expires := opt.Now.Add(time.Duration(opt.Days) * 24 * time.Hour).UnixMilli()

	err := d.InTx(ctx, func(tx *db.Tx) error {
		var orgHash sql.NullString
		if err := tx.QueryRow(ctx, `SELECT staff_password_hash FROM organizations WHERE id = ?`, orgID).Scan(&orgHash); err == sql.ErrNoRows {
			return fmt.Errorf("organization %s not found", orgID)
		} else if err != nil {
			return err
		}
		hash := orgHash.String
		if !orgHash.Valid || !auth.CheckPassword(hash, password) {
			h, err := auth.HashPassword(password)
			if err != nil {
				return err
			}
			hash = h
			if _, err := tx.Exec(ctx, `UPDATE organizations SET staff_password_hash = ? WHERE id = ?`, hash, orgID); err != nil {
				return err
			}
		}
		deps, err := newDepartments(ctx, tx, orgID, nowMs)
		if err != nil {
			return err
		}
		usedEmails := map[string]bool{}
		for i, r := range rows {
			id, ok := auth.NormalizeNationalID(r.NationalID)
			first := strings.TrimSpace(r.FirstName)
			if !ok || !auth.ValidNationalID(id) || first == "" {
				rep.Skipped++
				rep.SkippedRows = append(rep.SkippedRows, i+1)
				continue
			}
			lk := auth.LoginKey(key, id)
			sealed, err := auth.SealNationalID(key, id)
			if err != nil {
				return err
			}
			name := clip(strings.TrimSpace(strings.TrimSpace(r.Prefix)+first+" "+strings.TrimSpace(r.LastName)), 80)
			title := clip(strings.TrimSpace(r.Position), 80)
			phone := clip(strings.TrimSpace(r.Phone), 30)
			email := strings.ToLower(strings.TrimSpace(r.Email))
			if !strings.Contains(email, "@") || usedEmails[email] {
				email = ""
			}
			if email != "" {
				usedEmails[email] = true
			}
			depID, err := deps.path(strings.TrimSpace(r.Mission), strings.TrimSpace(r.Division), strings.TrimSpace(r.Unit))
			if err != nil {
				return err
			}

			var uid string
			err = tx.QueryRow(ctx, `SELECT id FROM users WHERE login_key = ?`, lk).Scan(&uid)
			switch {
			case err == nil:
				rep.Updated++
				q := `UPDATE users SET display_name = ?, title = ?, national_id_enc = ?, updated_at = ?`
				args := []any{name, title, sealed, nowMs}
				if phone != "" {
					q += `, phone = ?`
					args = append(args, phone)
				}
				if _, err := tx.Exec(ctx, q+` WHERE id = ?`, append(args, uid)...); err != nil {
					return err
				}
			case err != sql.ErrNoRows:
				return err
			default:
				linked := false
				if email != "" {
					var existingKey sql.NullString
					e := tx.QueryRow(ctx, `SELECT id, login_key FROM users WHERE email = ?`, email).Scan(&uid, &existingKey)
					if e != nil && e != sql.ErrNoRows {
						return e
					}
					if e == nil && !existingKey.Valid {
						// Their own account: attach the ID login, keep their password.
						if _, err := tx.Exec(ctx, `UPDATE users SET login_key = ?, national_id_enc = ?, updated_at = ? WHERE id = ?`, lk, sealed, nowMs, uid); err != nil {
							return err
						}
						linked = true
						rep.Linked++
					} else if e == nil {
						email = "" // taken by someone else
					}
				}
				if !linked {
					uid = uuid.NewString()
					if email == "" {
						email = "staff-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12] + "@scp.local"
					}
					if _, err := tx.Exec(ctx, `INSERT INTO users (id, email, password_hash, display_name, phone, title, login_key, national_id_enc, must_change_password, initial_password_expires_at, managed_org_id, created_at, updated_at)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, TRUE, ?, ?, ?, ?)`, uid, email, hash, name, phone, title, lk, sealed, expires, orgID, nowMs, nowMs); err != nil {
						return err
					}
					rep.Created++
				}
			}

			var status string
			err = tx.QueryRow(ctx, `SELECT status FROM org_members WHERE org_id = ? AND user_id = ?`, orgID, uid).Scan(&status)
			switch {
			case err == sql.ErrNoRows:
				if _, err := tx.Exec(ctx, `INSERT INTO org_members (org_id, user_id, role, department_id, title, joined_at) VALUES (?, ?, 'member', ?, ?, ?)`, orgID, uid, depID, title, nowMs); err != nil {
					return err
				}
			case err != nil:
				return err
			case status == "active":
				// Someone an admin removed stays removed.
				if _, err := tx.Exec(ctx, `UPDATE org_members SET department_id = ?, title = ? WHERE org_id = ? AND user_id = ?`, depID, title, orgID, uid); err != nil {
					return err
				}
			}
		}
		rep.Departments = deps.created
		if opt.DryRun {
			return errDryRun
		}
		return nil
	})
	if errors.Is(err, errDryRun) {
		err = nil
	}
	return rep, err
}

type departments struct {
	ctx     context.Context
	tx      *db.Tx
	org     string
	now     int64
	byKey   map[string]string // parent id + "\x00" + name -> id
	created int
}

func newDepartments(ctx context.Context, tx *db.Tx, org string, now int64) (*departments, error) {
	d := &departments{ctx: ctx, tx: tx, org: org, now: now, byKey: map[string]string{}}
	rows, err := tx.Query(ctx, `SELECT id, COALESCE(parent_id, ''), name FROM departments WHERE org_id = ?`, org)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id, parent, name string
		if err := rows.Scan(&id, &parent, &name); err != nil {
			return nil, err
		}
		d.byKey[parent+"\x00"+name] = id
	}
	return d, rows.Err()
}

// path finds or creates mission > division > unit and returns the deepest one.
// Empty levels, and a level named like its parent, are skipped.
func (d *departments) path(levels ...string) (any, error) {
	parent, last := "", ""
	for _, name := range levels {
		name = clip(name, 80)
		if name == "" || name == last {
			continue
		}
		k := parent + "\x00" + name
		id, ok := d.byKey[k]
		if !ok {
			id = uuid.NewString()
			var p any
			if parent != "" {
				p = parent
			}
			if _, err := d.tx.Exec(d.ctx, `INSERT INTO departments (id, org_id, parent_id, name, created_at) VALUES (?, ?, ?, ?, ?)`, id, d.org, p, name, d.now); err != nil {
				return nil, err
			}
			d.byKey[k] = id
			d.created++
		}
		parent, last = id, name
	}
	if parent == "" {
		return nil, nil
	}
	return parent, nil
}

func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}
