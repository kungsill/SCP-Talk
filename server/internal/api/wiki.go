package api

import (
	"context"
	"database/sql"
	"net/http"

	"scptalk/server/internal/db"
)

// Knowledge base: spaces hold a tree of pages. Pages are collaborative docs
// (docs.space_id) and inherit access from their space: org admins and the
// creator manage; members follow visibility (org_edit / org_view / private)
// raised by explicit space members (viewer / editor / manager).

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
	var m string
	if err := q.QueryRow(ctx, `SELECT role FROM wiki_space_members WHERE space_id = ? AND user_id = ?`, spaceID, uid).Scan(&m); err == nil && spaceRank[m] > spaceRank[got] {
		got = m
	} else if err != nil && err != sql.ErrNoRows {
		return "", err
	}
	return got, nil
}

type spaceDTO struct {
	ID          string `json:"id"`
	OrgID       string `json:"orgId"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Icon        string `json:"icon"`
	Visibility  string `json:"visibility"`
	UpdatedAt   int64  `json:"updatedAt"`
	Role        string `json:"role"`
	Pages       int    `json:"pages"`
}

func (s *Server) listSpaces(w http.ResponseWriter, r *http.Request) error {
	ctx, me := r.Context(), userID(r)
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT w.id, w.org_id, w.name, w.description, w.icon, w.visibility, w.updated_at,
		(SELECT COUNT(*) FROM docs d WHERE d.space_id = w.id AND d.deleted_at IS NULL) FROM wiki_spaces w WHERE w.org_id = ? AND w.deleted_at IS NULL ORDER BY w.name`, orgID)
	if err != nil {
		return err
	}
	var all []spaceDTO
	for rows.Next() {
		var sp spaceDTO
		if err := rows.Scan(&sp.ID, &sp.OrgID, &sp.Name, &sp.Description, &sp.Icon, &sp.Visibility, &sp.UpdatedAt, &sp.Pages); err != nil {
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
			out = append(out, sp)
		}
	}
	writeJSON(w, 200, out)
	return nil
}

var spaceVisibility = map[string]bool{"org_edit": true, "org_view": true, "private": true}

func (s *Server) createSpace(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID       string `json:"orgId"`
		Name        string `json:"name"`
		Description string `json:"description"`
		Icon        string `json:"icon"`
		Visibility  string `json:"visibility"`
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
	id := newID()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO wiki_spaces (id, org_id, name, description, icon, visibility, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, in.OrgID, name, clip(in.Description, 500), clip(in.Icon, 4), in.Visibility, userID(r), now(), now()); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, in.OrgID, "wiki.space_create", id, name)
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
	writeJSON(w, status, map[string]any{"space": sp, "pages": pages, "members": members})
	return nil
}

func (s *Server) updateSpace(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		Icon        *string `json:"icon"`
		Visibility  *string `json:"visibility"`
		Members     *[]struct {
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
