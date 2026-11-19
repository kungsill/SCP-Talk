package api

import (
	"context"
	"database/sql"
	"net/http"

	"scptalk/server/internal/db"
)

// Knowledge base: spaces hold a tree of pages and a list of files (PDF
// manuals, forms). Pages are collaborative docs (docs.space_id) and inherit
// access from their space: org admins and the creator manage; members follow
// visibility (org_edit / org_view / departments / private) raised by explicit
// space members (viewer / editor / manager). "departments" lets members of the
// chosen departments and their sub-departments read the space.

var spaceRank = map[string]int{"": 0, "viewer": 1, "editor": 2, "manager": 3}

func (s *Server) spaceRole(ctx context.Context, q db.Querier, spaceID, uid string) (string, error) {
	var orgID, vis string
	var creator sql.NullString
	var del sql.NullInt64
	err := q.QueryRow(ctx, `SELECT org_id, visibility, created_by, deleted_at FROM wiki_spaces WHERE id = ?`, spaceID).Scan(&orgID, &vis, &creator, &del)
	if err == sql.ErrNoRows || del.Valid {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	role, err := orgRole(ctx, q, orgID, uid)
	if err != nil || role == "" {
		return "", err
	}
	if roleRank[role] >= roleRank["admin"] || (creator.Valid && creator.String == uid) {
		return "manager", nil
	}
	got := map[string]string{"org_edit": "editor", "org_view": "viewer"}[vis]
	if vis == "departments" {
		in, err := inSpaceDepartments(ctx, q, spaceID, orgID, uid)
		if err != nil {
			return "", err
		}
		if in {
			got = "viewer"
		}
	}
	var m string
	if err := q.QueryRow(ctx, `SELECT role FROM wiki_space_members WHERE space_id = ? AND user_id = ?`, spaceID, uid).Scan(&m); err == nil && spaceRank[m] > spaceRank[got] {
		got = m
	} else if err != nil && err != sql.ErrNoRows {
		return "", err
	}
	return got, nil
}

// inSpaceDepartments: is the member's department, or one above it, among the
// space's departments?
func inSpaceDepartments(ctx context.Context, q db.Querier, spaceID, orgID, uid string) (bool, error) {
	var dep sql.NullString
	if err := q.QueryRow(ctx, `SELECT department_id FROM org_members WHERE org_id = ? AND user_id = ? AND status = 'active'`, orgID, uid).Scan(&dep); err != nil {
		if err == sql.ErrNoRows {
			return false, nil
		}
		return false, err
	}
	seen := map[string]bool{}
	for d := dep.String; d != "" && !seen[d]; {
		seen[d] = true
		var n int
		if err := q.QueryRow(ctx, `SELECT COUNT(*) FROM wiki_space_departments WHERE space_id = ? AND department_id = ?`, spaceID, d).Scan(&n); err != nil {
			return false, err
		}
		if n > 0 {
			return true, nil
		}
		var parent sql.NullString
		if err := q.QueryRow(ctx, `SELECT parent_id FROM departments WHERE id = ?`, d).Scan(&parent); err != nil && err != sql.ErrNoRows {
			return false, err
		}
		d = parent.String
	}
	return false, nil
}

type spaceDept struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func spaceDepartments(ctx context.Context, q db.Querier, spaceID string) ([]spaceDept, error) {
	rows, err := q.Query(ctx, `SELECT d.id, d.name FROM wiki_space_departments sd JOIN departments d ON d.id = sd.department_id WHERE sd.space_id = ? ORDER BY d.sort_order, d.name`, spaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []spaceDept{}
	for rows.Next() {
		var d spaceDept
		if err := rows.Scan(&d.ID, &d.Name); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// checkDepartments: every id is a department of the organization.
func checkDepartments(ctx context.Context, q db.Querier, orgID string, ids []string) error {
	if len(ids) > 100 {
		return badRequest("เลือกหน่วยงานได้ไม่เกิน 100 หน่วย")
	}
	for _, id := range ids {
		var n int
		if err := q.QueryRow(ctx, `SELECT COUNT(*) FROM departments WHERE id = ? AND org_id = ?`, id, orgID).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return badRequest("ไม่พบหน่วยงานที่เลือก")
		}
	}
	return nil
}

func setSpaceDepartments(ctx context.Context, tx *db.Tx, spaceID string, ids []string) error {
	if _, err := tx.Exec(ctx, `DELETE FROM wiki_space_departments WHERE space_id = ?`, spaceID); err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := tx.Exec(ctx, `INSERT INTO wiki_space_departments (space_id, department_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, spaceID, id); err != nil {
			return err
		}
	}
	return nil
}

type spaceDTO struct {
	ID          string      `json:"id"`
	OrgID       string      `json:"orgId"`
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Icon        string      `json:"icon"`
	Visibility  string      `json:"visibility"`
	UpdatedAt   int64       `json:"updatedAt"`
	Role        string      `json:"role"`
	Pages       int         `json:"pages"`
	Files       int         `json:"files"`
	Departments []spaceDept `json:"departments"`
}

func (s *Server) listSpaces(w http.ResponseWriter, r *http.Request) error {
	ctx, me := r.Context(), userID(r)
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT w.id, w.org_id, w.name, w.description, w.icon, w.visibility, w.updated_at,
		(SELECT COUNT(*) FROM docs d WHERE d.space_id = w.id AND d.deleted_at IS NULL),
		(SELECT COUNT(*) FROM wiki_space_files sf JOIN files f ON f.id = sf.file_id AND f.deleted_at IS NULL WHERE sf.space_id = w.id) FROM wiki_spaces w WHERE w.org_id = ? AND w.deleted_at IS NULL ORDER BY w.name`, orgID)
	if err != nil {
		return err
	}
	var all []spaceDTO
	for rows.Next() {
		var sp spaceDTO
		if err := rows.Scan(&sp.ID, &sp.OrgID, &sp.Name, &sp.Description, &sp.Icon, &sp.Visibility, &sp.UpdatedAt, &sp.Pages, &sp.Files); err != nil {
			rows.Close()
			return err
		}
		all = append(all, sp)
	}
	rows.Close()
	out := []spaceDTO{}
	for _, sp := range all {
		if sp.Role, err = s.spaceRole(ctx, s.DB, sp.ID, me); err != nil {
			return err
		}
		if sp.Role != "" {
			if sp.Departments, err = spaceDepartments(ctx, s.DB, sp.ID); err != nil {
				return err
			}
			out = append(out, sp)
		}
	}
	writeJSON(w, 200, out)
	return nil
}

var spaceVisibility = map[string]bool{"org_edit": true, "org_view": true, "departments": true, "private": true}

func (s *Server) createSpace(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID         string   `json:"orgId"`
		Name          string   `json:"name"`
		Description   string   `json:"description"`
		Icon          string   `json:"icon"`
		Visibility    string   `json:"visibility"`
		DepartmentIDs []string `json:"departmentIds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "member"); err != nil {
		return err
	}
	name := clip(in.Name, 100)
	if name == "" {
		return badRequest("กรุณาตั้งชื่อพื้นที่")
	}
	if in.Visibility == "" {
		in.Visibility = "org_view"
	}
	if !spaceVisibility[in.Visibility] {
		return badRequest("การมองเห็นไม่ถูกต้อง")
	}
	if in.Visibility != "departments" {
		in.DepartmentIDs = nil
	} else if len(in.DepartmentIDs) == 0 {
		return badRequest("เลือกหน่วยงานที่ดูได้อย่างน้อย 1 หน่วย")
	}
	ctx := r.Context()
	if err := checkDepartments(ctx, s.DB, in.OrgID, in.DepartmentIDs); err != nil {
		return err
	}
	id := newID()
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO wiki_spaces (id, org_id, name, description, icon, visibility, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, in.OrgID, name, clip(in.Description, 500), clip(in.Icon, 4), in.Visibility, userID(r), now(), now()); err != nil {
			return err
		}
		return setSpaceDepartments(ctx, tx, id, in.DepartmentIDs)
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, in.OrgID, "wiki.space_create", id, name)
	r.SetPathValue("sid", id)
	return s.getSpace(w, r)
}

type pageNode struct {
	ID       string  `json:"id"`
	Title    string  `json:"title"`
	ParentID *string `json:"parentId"`
	Sort     int     `json:"sort"`
	Updated  int64   `json:"updatedAt"`
}

func (s *Server) getSpace(w http.ResponseWriter, r *http.Request) error {
	ctx, sid := r.Context(), r.PathValue("sid")
	role, err := s.spaceRole(ctx, s.DB, sid, userID(r))
	if err != nil {
		return err
	}
	if role == "" {
		return errNotFound
	}
	var sp spaceDTO
	if err := s.DB.QueryRow(ctx, `SELECT id, org_id, name, description, icon, visibility, updated_at FROM wiki_spaces WHERE id = ?`, sid).
		Scan(&sp.ID, &sp.OrgID, &sp.Name, &sp.Description, &sp.Icon, &sp.Visibility, &sp.UpdatedAt); err != nil {
		return err
	}
	sp.Role = role
	if sp.Departments, err = spaceDepartments(ctx, s.DB, sid); err != nil {
		return err
	}
	files, err := s.spaceFiles(ctx, sid)
	if err != nil {
		return err
	}
	sp.Files = len(files)
	rows, err := s.DB.Query(ctx, `SELECT id, title, parent_id, sort, updated_at FROM docs WHERE space_id = ? AND deleted_at IS NULL ORDER BY sort, created_at`, sid)
	if err != nil {
		return err
	}
	pages := []pageNode{}
	for rows.Next() {
		var p pageNode
		var parent sql.NullString
		if err := rows.Scan(&p.ID, &p.Title, &parent, &p.Sort, &p.Updated); err != nil {
			rows.Close()
			return err
		}
		p.ParentID = ptr(parent)
		pages = append(pages, p)
	}
	rows.Close()
	sp.Pages = len(pages)
	members := []map[string]string{}
	if role == "manager" {
		mrows, err := s.DB.Query(ctx, `SELECT m.user_id, u.display_name, m.role FROM wiki_space_members m JOIN users u ON u.id = m.user_id WHERE m.space_id = ? ORDER BY u.display_name`, sid)
		if err != nil {
			return err
		}
		for mrows.Next() {
			var uid, name, rl string
			if mrows.Scan(&uid, &name, &rl) == nil {
				members = append(members, map[string]string{"userId": uid, "displayName": name, "role": rl})
			}
		}
		mrows.Close()
	}
	status := 200
	if r.Method == http.MethodPost {
		status = 201
	}
	writeJSON(w, status, map[string]any{"space": sp, "pages": pages, "members": members, "files": files})
	return nil
}

func (s *Server) updateSpace(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Name          *string   `json:"name"`
		Description   *string   `json:"description"`
		Icon          *string   `json:"icon"`
		Visibility    *string   `json:"visibility"`
		DepartmentIDs *[]string `json:"departmentIds"`
		Members       *[]struct {
			UserID string `json:"userId"`
			Role   string `json:"role"`
		} `json:"members"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, sid := r.Context(), r.PathValue("sid")
	role, err := s.spaceRole(ctx, s.DB, sid, userID(r))
	if err != nil {
		return err
	}
	if role == "" {
		return errNotFound
	}
	if role != "manager" {
		return errf(403, "forbidden", "เฉพาะผู้จัดการพื้นที่")
	}
	var orgID string
	if err := s.DB.QueryRow(ctx, `SELECT org_id FROM wiki_spaces WHERE id = ?`, sid).Scan(&orgID); err != nil {
		return err
	}
	if in.Visibility != nil && !spaceVisibility[*in.Visibility] {
		return badRequest("การมองเห็นไม่ถูกต้อง")
	}
	if in.DepartmentIDs != nil {
		if err := checkDepartments(ctx, s.DB, orgID, *in.DepartmentIDs); err != nil {
			return err
		}
	}
	if in.Visibility != nil && *in.Visibility == "departments" {
		n := 0
		if in.DepartmentIDs != nil {
			n = len(*in.DepartmentIDs)
		} else if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM wiki_space_departments WHERE space_id = ?`, sid).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return badRequest("เลือกหน่วยงานที่ดูได้อย่างน้อย 1 หน่วย")
		}
	}
	if in.Name != nil && clip(*in.Name, 100) == "" {
		return badRequest("กรุณาตั้งชื่อพื้นที่")
	}
	if in.Members != nil {
		for _, m := range *in.Members {
			if spaceRank[m.Role] == 0 {
				return badRequest("บทบาทไม่ถูกต้อง")
			}
			if err := s.validateOrgUsers(ctx, s.DB, orgID, []string{m.UserID}); err != nil {
				return err
			}
		}
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		set := func(col string, v any) error {
			_, err := tx.Exec(ctx, `UPDATE wiki_spaces SET `+col+` = ?, updated_at = ? WHERE id = ?`, v, now(), sid)
			return err
		}
		if in.Name != nil {
			if err := set("name", clip(*in.Name, 100)); err != nil {
				return err
			}
		}
		if in.Description != nil {
			if err := set("description", clip(*in.Description, 500)); err != nil {
				return err
			}
		}
		if in.Icon != nil {
			if err := set("icon", clip(*in.Icon, 4)); err != nil {
				return err
			}
		}
		if in.Visibility != nil {
			if err := set("visibility", *in.Visibility); err != nil {
				return err
			}
		}
		if in.DepartmentIDs != nil {
			if err := setSpaceDepartments(ctx, tx, sid, *in.DepartmentIDs); err != nil {
				return err
			}
		}
		if in.Members != nil {
			if _, err := tx.Exec(ctx, `DELETE FROM wiki_space_members WHERE space_id = ?`, sid); err != nil {
				return err
			}
			for _, m := range *in.Members {
				if _, err := tx.Exec(ctx, `INSERT INTO wiki_space_members (space_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT (space_id, user_id) DO UPDATE SET role = excluded.role`, sid, m.UserID, m.Role); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "wiki.space_update", sid, "")
	return s.getSpace(w, r)
}

func (s *Server) deleteSpace(w http.ResponseWriter, r *http.Request) error {
	ctx, sid := r.Context(), r.PathValue("sid")
	role, err := s.spaceRole(ctx, s.DB, sid, userID(r))
	if err != nil {
		return err
	}
	if role != "manager" {
		return errNotFound
	}
	if _, err := s.DB.Exec(ctx, `UPDATE wiki_spaces SET deleted_at = ? WHERE id = ?`, now(), sid); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}
