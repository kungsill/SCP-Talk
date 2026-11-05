package api

import (
	"context"
	"database/sql"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

// Drive: organization folders with inherited permissions, file versions,
// a 30-day trash and expiring share links.
//
// Access: org admins/owners manage everything. A folder chain without a
// restricted folder is open to every member as editor. The nearest
// restricted folder decides access through its ACL (organization,
// department or person → viewer/editor/manager); its creator manages it.

const trashDays = 30

var driveRank = map[string]int{"": 0, "viewer": 1, "editor": 2, "manager": 3}

func maxRole(a, b string) string {
	if driveRank[b] > driveRank[a] {
		return b
	}
	return a
}

type folderRow struct {
	ID, OrgID, Name string
	Parent          sql.NullString
	Restricted      bool
	CreatedBy       sql.NullString
	Deleted         bool
}

func (s *Server) loadFolder(ctx context.Context, q db.Querier, id string) (*folderRow, error) {
	f := &folderRow{}
	var del sql.NullInt64
	err := q.QueryRow(ctx, `SELECT id, org_id, name, parent_id, restricted, created_by, deleted_at FROM drive_folders WHERE id = ?`, id).
		Scan(&f.ID, &f.OrgID, &f.Name, &f.Parent, &f.Restricted, &f.CreatedBy, &del)
	f.Deleted = del.Valid
	return f, err
}

// folderChain returns the folder and its ancestors, nearest first.
func (s *Server) folderChain(ctx context.Context, q db.Querier, id string) ([]*folderRow, error) {
	var out []*folderRow
	seen := map[string]bool{}
	for id != "" && !seen[id] && len(out) < 64 {
		seen[id] = true
		f, err := s.loadFolder(ctx, q, id)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
		id = f.Parent.String
	}
	return out, nil
}

// driveRole is uid's role on a folder ("" = root) of orgID. Deleted chains give "".
func (s *Server) driveRole(ctx context.Context, q db.Querier, orgID, uid, folderID string) (string, error) {
	role, err := orgRole(ctx, q, orgID, uid)
	if err != nil || role == "" {
		return "", err
	}
	chain, err := s.folderChain(ctx, q, folderID)
	if err != nil {
		if err == sql.ErrNoRows {
			return "", nil
		}
		return "", err
	}
	for _, f := range chain {
		if f.Deleted || f.OrgID != orgID {
			return "", nil
		}
	}
	if roleRank[role] >= roleRank["admin"] {
		return "manager", nil
	}
	for _, f := range chain {
		if !f.Restricted {
			continue
		}
		got := ""
		if f.CreatedBy.Valid && f.CreatedBy.String == uid {
			got = "manager"
		}
		var dept sql.NullString
		if err := q.QueryRow(ctx, `SELECT department_id FROM org_members WHERE org_id = ? AND user_id = ?`, orgID, uid).Scan(&dept); err != nil {
			return "", err
		}
		rows, err := q.Query(ctx, `SELECT role FROM drive_acl WHERE folder_id = ? AND ((principal_type = 'user' AND principal_id = ?) OR (principal_type = 'org' AND principal_id = ?) OR (principal_type = 'department' AND principal_id = ?))`,
			f.ID, uid, orgID, dept.String)
		if err != nil {
			return "", err
		}
		for rows.Next() {
			var r string
			if rows.Scan(&r) == nil {
				got = maxRole(got, r)
			}
		}
		rows.Close()
		return got, nil
	}
	// Open chain: everyone edits; folder creators manage their folders.
	for _, f := range chain {
		if f.CreatedBy.Valid && f.CreatedBy.String == uid {
			return "manager", nil
		}
	}
	return "editor", nil
}

// fileRole adds the uploader's own rights to the folder role.
func (s *Server) fileRole(ctx context.Context, q db.Querier, orgID, folderID, uploader, uid string) (role string, canDelete bool, err error) {
	role, err = s.driveRole(ctx, q, orgID, uid, folderID)
	if err != nil || role == "" {
		return role, false, err
	}
	if uploader == uid {
		role = maxRole(role, "editor")
	}
	return role, role == "manager" || uploader == uid, nil
}

type folderDTO struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	ParentID   *string `json:"parentId"`
	Restricted bool    `json:"restricted"`
	CreatedBy  string  `json:"createdBy"`
	UpdatedAt  int64   `json:"updatedAt"`
	Role       string  `json:"role"`
}

type driveFileDTO struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Mime         string  `json:"mime"`
	Size         int64   `json:"size"`
	FolderID     *string `json:"folderId"`
	UploaderID   string  `json:"uploaderId"`
	UploaderName string  `json:"uploaderName"`
	CreatedAt    int64   `json:"createdAt"`
	UpdatedAt    int64   `json:"updatedAt"`
	VersionNo    int     `json:"versionNo"`
	Role         string  `json:"role"`
	CanDelete    bool    `json:"canDelete"`
}

const driveFileCols = `f.id, f.name, f.mime, f.size, f.folder_id, f.uploader_id, u.display_name, f.created_at, COALESCE(f.updated_at, f.created_at), f.version_no`
const driveFileFrom = ` FROM files f JOIN users u ON u.id = f.uploader_id `

func scanDriveFile(sc scanner) (*driveFileDTO, error) {
	d := &driveFileDTO{}
	var folder sql.NullString
	if err := sc.Scan(&d.ID, &d.Name, &d.Mime, &d.Size, &folder, &d.UploaderID, &d.UploaderName, &d.CreatedAt, &d.UpdatedAt, &d.VersionNo); err != nil {
		return nil, err
	}
	if folder.Valid {
		d.FolderID = &folder.String
	}
	return d, nil
}

func ptr(s sql.NullString) *string {
	if s.Valid {
		return &s.String
	}
	return nil
}

// listDrive: GET /orgs/{id}/drive?folder=&q=
func (s *Server) listDrive(w http.ResponseWriter, r *http.Request) error {
	ctx, me, orgID := r.Context(), userID(r), r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	folderID := r.URL.Query().Get("folder")
	role, err := s.driveRole(ctx, s.DB, orgID, me, folderID)
	if err != nil {
		return err
	}
	if role == "" {
		return errNotFound
	}
	out := map[string]any{"role": role}
	// Breadcrumb path.
	path := []map[string]string{}
	if folderID != "" {
		chain, err := s.folderChain(ctx, s.DB, folderID)
		if err != nil {
			return err
		}
		for i := len(chain) - 1; i >= 0; i-- {
			path = append(path, map[string]string{"id": chain[i].ID, "name": chain[i].Name})
		}
		out["folder"] = map[string]any{"id": chain[0].ID, "name": chain[0].Name, "restricted": chain[0].Restricted, "parentId": ptr(chain[0].Parent)}
	}
	out["path"] = path
	roles := map[string]string{folderID: role}
	roleOf := func(fid string) (string, error) {
		if r, ok := roles[fid]; ok {
			return r, nil
		}
		r, err := s.driveRole(ctx, s.DB, orgID, me, fid)
		roles[fid] = r
		return r, err
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	folders := []folderDTO{}
	files := []*driveFileDTO{}
	if q == "" {
		var frows *sql.Rows
		if folderID == "" {
			frows, err = s.DB.Query(ctx, `SELECT id, name, parent_id, restricted, COALESCE(created_by, ''), updated_at FROM drive_folders WHERE org_id = ? AND parent_id IS NULL AND deleted_at IS NULL ORDER BY name`, orgID)
		} else {
			frows, err = s.DB.Query(ctx, `SELECT id, name, parent_id, restricted, COALESCE(created_by, ''), updated_at FROM drive_folders WHERE org_id = ? AND parent_id = ? AND deleted_at IS NULL ORDER BY name`, orgID, folderID)
		}
		if err != nil {
			return err
		}
		var list []folderDTO
		for frows.Next() {
			var f folderDTO
			var parent sql.NullString
			if err := frows.Scan(&f.ID, &f.Name, &parent, &f.Restricted, &f.CreatedBy, &f.UpdatedAt); err != nil {
				frows.Close()
				return err
			}
			f.ParentID = ptr(parent)
			list = append(list, f)
		}
		frows.Close()
		for _, f := range list {
			if f.Role, err = roleOf(f.ID); err != nil {
				return err
			}
			if f.Role != "" {
				folders = append(folders, f)
			}
		}
	}
	var rows *sql.Rows
	switch {
	case q != "":
		term := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(strings.ToLower(q)) + "%"
		rows, err = s.DB.Query(ctx, `SELECT `+driveFileCols+driveFileFrom+` WHERE f.org_id = ? AND f.deleted_at IS NULL AND LOWER(f.name) LIKE ? ESCAPE '!' ORDER BY f.name LIMIT 300`, orgID, term)
	case folderID == "":
		rows, err = s.DB.Query(ctx, `SELECT `+driveFileCols+driveFileFrom+` WHERE f.org_id = ? AND f.folder_id IS NULL AND f.deleted_at IS NULL ORDER BY f.name`, orgID)
	default:
		rows, err = s.DB.Query(ctx, `SELECT `+driveFileCols+driveFileFrom+` WHERE f.org_id = ? AND f.folder_id = ? AND f.deleted_at IS NULL ORDER BY f.name`, orgID, folderID)
	}
	if err != nil {
		return err
	}
	var all []*driveFileDTO
	for rows.Next() {
		d, err := scanDriveFile(rows)
		if err != nil {
			rows.Close()
			return err
		}
		all = append(all, d)
	}
	rows.Close()
	for _, d := range all {
		fr, err := roleOf(deref(d.FolderID))
		if err != nil {
			return err
		}
		if fr == "" {
			continue
		}
		if d.UploaderID == me {
			fr = maxRole(fr, "editor")
		}
		d.Role, d.CanDelete = fr, fr == "manager" || d.UploaderID == me
		files = append(files, d)
	}
	out["folders"], out["files"] = folders, files
	writeJSON(w, 200, out)
	return nil
}

func deref(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func (s *Server) createFolder(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Name     string `json:"name"`
		ParentID string `json:"parentId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me, orgID := r.Context(), userID(r), r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	name := sanitizeFilename(in.Name)
	if strings.TrimSpace(in.Name) == "" {
		return badRequest("กรุณาตั้งชื่อโฟลเดอร์")
	}
	role, err := s.driveRole(ctx, s.DB, orgID, me, in.ParentID)
	if err != nil {
		return err
	}
	if driveRank[role] < driveRank["editor"] {
		return errf(403, "forbidden", "ไม่มีสิทธิ์สร้างโฟลเดอร์ที่นี่")
	}
	var parent any
	if in.ParentID != "" {
		parent = in.ParentID
	}
	id := newID()
	if _, err := s.DB.Exec(ctx, `INSERT INTO drive_folders (id, org_id, parent_id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, orgID, parent, name, me, now(), now()); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "drive.folder_create", id, name)
	writeJSON(w, 201, map[string]any{"id": id, "name": name, "parentId": parent})
	return nil
}

// updateFolder renames or moves a folder.
func (s *Server) updateFolder(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Name     *string `json:"name"`
		ParentID *string `json:"parentId"` // "" = root
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me, orgID, fid := r.Context(), userID(r), r.PathValue("id"), r.PathValue("fid")
	f, err := s.loadFolder(ctx, s.DB, fid)
	if err != nil || f.OrgID != orgID {
		return errNotFound
	}
	role, err := s.driveRole(ctx, s.DB, orgID, me, fid)
	if err != nil {
		return err
	}
	if in.Name != nil {
		if driveRank[role] < driveRank["editor"] {
			return errForbidden
		}
		if strings.TrimSpace(*in.Name) == "" {
			return badRequest("กรุณาตั้งชื่อโฟลเดอร์")
		}
		if _, err := s.DB.Exec(ctx, `UPDATE drive_folders SET name = ?, updated_at = ? WHERE id = ?`, sanitizeFilename(*in.Name), now(), fid); err != nil {
			return err
		}
	}
	if in.ParentID != nil {
		if role != "manager" {
			return errf(403, "forbidden", "ย้ายโฟลเดอร์ได้เฉพาะผู้จัดการโฟลเดอร์")
		}
		target := *in.ParentID
		if t, err := s.driveRole(ctx, s.DB, orgID, me, target); err != nil || driveRank[t] < driveRank["editor"] {
			return errf(403, "forbidden", "ไม่มีสิทธิ์ย้ายเข้าโฟลเดอร์ปลายทาง")
		}
		chain, err := s.folderChain(ctx, s.DB, target)
		if err != nil {
			return err
		}
		for _, c := range chain {
			if c.ID == fid {
				return badRequest("ย้ายโฟลเดอร์เข้าไปในตัวเองไม่ได้")
			}
		}
		var parent any
		if target != "" {
			parent = target
		}
		if _, err := s.DB.Exec(ctx, `UPDATE drive_folders SET parent_id = ?, updated_at = ? WHERE id = ?`, parent, now(), fid); err != nil {
			return err
		}
	}
	s.audit(ctx, s.DB, r, orgID, "drive.folder_update", fid, "")
	w.WriteHeader(204)
	return nil
}

func (s *Server) deleteFolder(w http.ResponseWriter, r *http.Request) error {
	ctx, me, orgID, fid := r.Context(), userID(r), r.PathValue("id"), r.PathValue("fid")
	f, err := s.loadFolder(ctx, s.DB, fid)
	if err != nil || f.OrgID != orgID {
		return errNotFound
	}
	role, err := s.driveRole(ctx, s.DB, orgID, me, fid)
	if err != nil {
		return err
	}
	if role != "manager" {
		return errf(403, "forbidden", "ลบโฟลเดอร์ได้เฉพาะผู้จัดการโฟลเดอร์")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE drive_folders SET deleted_at = ?, deleted_by = ? WHERE id = ?`, now(), me, fid); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "drive.folder_trash", fid, f.Name)
	w.WriteHeader(204)
	return nil
}

type aclEntry struct {
	PrincipalType string `json:"principalType"` // org | department | user
	PrincipalID   string `json:"principalId"`
	Role          string `json:"role"` // viewer | editor | manager
	Name          string `json:"name,omitempty"`
}

func (s *Server) getFolderACL(w http.ResponseWriter, r *http.Request) error {
	ctx, me, orgID, fid := r.Context(), userID(r), r.PathValue("id"), r.PathValue("fid")
	f, err := s.loadFolder(ctx, s.DB, fid)
	if err != nil || f.OrgID != orgID {
		return errNotFound
	}
	if role, err := s.driveRole(ctx, s.DB, orgID, me, fid); err != nil || role != "manager" {
		return errForbidden
	}
	rows, err := s.DB.Query(ctx, `SELECT a.principal_type, a.principal_id, a.role,
		CASE a.principal_type WHEN 'user' THEN (SELECT display_name FROM users WHERE id = a.principal_id)
		WHEN 'department' THEN (SELECT name FROM departments WHERE id = a.principal_id) ELSE 'ทั้งองค์กร' END
		FROM drive_acl a WHERE a.folder_id = ? ORDER BY a.principal_type, a.principal_id`, fid)
	if err != nil {
		return err
	}
	defer rows.Close()
	entries := []aclEntry{}
	for rows.Next() {
		var e aclEntry
		var name sql.NullString
		if err := rows.Scan(&e.PrincipalType, &e.PrincipalID, &e.Role, &name); err != nil {
			return err
		}
		e.Name = name.String
		entries = append(entries, e)
	}
	writeJSON(w, 200, map[string]any{"restricted": f.Restricted, "entries": entries})
	return rows.Err()
}

func (s *Server) putFolderACL(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Restricted bool       `json:"restricted"`
		Entries    []aclEntry `json:"entries"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me, orgID, fid := r.Context(), userID(r), r.PathValue("id"), r.PathValue("fid")
	f, err := s.loadFolder(ctx, s.DB, fid)
	if err != nil || f.OrgID != orgID {
		return errNotFound
	}
	if role, err := s.driveRole(ctx, s.DB, orgID, me, fid); err != nil || role != "manager" {
		return errf(403, "forbidden", "ตั้งสิทธิ์ได้เฉพาะผู้จัดการโฟลเดอร์")
	}
	if len(in.Entries) > 200 {
		return badRequest("สิทธิ์มากเกินไป")
	}
	for _, e := range in.Entries {
		if driveRank[e.Role] == 0 {
			return badRequest("บทบาทไม่ถูกต้อง")
		}
		switch e.PrincipalType {
		case "org":
			if e.PrincipalID != orgID {
				return badRequest("องค์กรไม่ถูกต้อง")
			}
		case "department":
			var n int
			if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM departments WHERE id = ? AND org_id = ?`, e.PrincipalID, orgID).Scan(&n); err != nil || n == 0 {
				return badRequest("แผนกไม่ถูกต้อง")
			}
		case "user":
			if err := s.validateOrgUsers(ctx, s.DB, orgID, []string{e.PrincipalID}); err != nil {
				return err
			}
		default:
			return badRequest("ประเภทผู้รับสิทธิ์ไม่ถูกต้อง")
		}
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE drive_folders SET restricted = ?, updated_at = ? WHERE id = ?`, in.Restricted, now(), fid); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM drive_acl WHERE folder_id = ?`, fid); err != nil {
			return err
		}
		for _, e := range in.Entries {
			if _, err := tx.Exec(ctx, `INSERT INTO drive_acl (folder_id, principal_type, principal_id, role) VALUES (?, ?, ?, ?) ON CONFLICT (folder_id, principal_type, principal_id) DO UPDATE SET role = excluded.role`,
				fid, e.PrincipalType, e.PrincipalID, e.Role); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "drive.acl", fid, f.Name)
	return s.getFolderACL(w, r)
}

// ---------- files ----------

// orgFileAccess loads an org file and the caller's rights on it.
func (s *Server) orgFileAccess(r *http.Request, id string) (f *storedFile, folder string, role string, canDelete bool, err error) {
	ctx := r.Context()
	f = &storedFile{}
	var del sql.NullInt64
	var fold sql.NullString
	err = s.DB.QueryRow(ctx, `SELECT id, name, mime, size, uploader_id, storage_key, deleted_at, created_at, org_id, folder_id FROM files WHERE id = ?`, id).
		Scan(&f.ID, &f.Name, &f.Mime, &f.Size, &f.Uploader, &f.Key, &del, &f.Created, &f.OrgID, &fold)
	if err != nil {
		return nil, "", "", false, err
	}
	if !f.OrgID.Valid {
		return nil, "", "", false, badRequest("ใช้ได้เฉพาะไฟล์องค์กร")
	}
	f.Deleted = del.Valid
	role, canDelete, err = s.fileRole(ctx, s.DB, f.OrgID.String, fold.String, f.Uploader, userID(r))
	if err != nil {
		return nil, "", "", false, err
	}
	if role == "" {
		return nil, "", "", false, errNotFound
	}
	return f, fold.String, role, canDelete, nil
}

// updateDriveFile renames or moves a file (PATCH) or sends it to the trash (DELETE).
func (s *Server) updateDriveFile(w http.ResponseWriter, r *http.Request) error {
	ctx, me := r.Context(), userID(r)
	f, folder, role, canDelete, err := s.orgFileAccess(r, r.PathValue("id"))
	if err != nil {
		return err
	}
	if f.Deleted {
		return errf(410, "gone", "ไฟล์อยู่ในถังขยะ")
	}
	if r.Method == http.MethodDelete {
		if !canDelete {
			return errf(403, "forbidden", "ลบได้เฉพาะผู้อัปโหลดหรือผู้จัดการโฟลเดอร์")
		}
		if _, err := s.DB.Exec(ctx, `UPDATE files SET deleted_at = ?, deleted_by = ? WHERE id = ?`, now(), me, f.ID); err != nil {
			return err
		}
		s.audit(ctx, s.DB, r, f.OrgID.String, "drive.trash", f.ID, f.Name)
		w.WriteHeader(204)
		return nil
	}
	var in struct {
		Name     *string `json:"name"`
		FolderID *string `json:"folderId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if driveRank[role] < driveRank["editor"] {
		return errForbidden
	}
	if in.Name != nil {
		if strings.TrimSpace(*in.Name) == "" {
			return badRequest("กรุณาระบุชื่อไฟล์")
		}
		name := sanitizeFilename(*in.Name)
		if _, err := s.DB.Exec(ctx, `UPDATE files SET name = ?, updated_at = ? WHERE id = ?`, name, now(), f.ID); err != nil {
			return err
		}
		s.audit(ctx, s.DB, r, f.OrgID.String, "drive.rename", f.ID, name)
	}
	if in.FolderID != nil && *in.FolderID != folder {
		if !canDelete {
			return errf(403, "forbidden", "ย้ายได้เฉพาะผู้อัปโหลดหรือผู้จัดการโฟลเดอร์")
		}
		if t, err := s.driveRole(ctx, s.DB, f.OrgID.String, me, *in.FolderID); err != nil || driveRank[t] < driveRank["editor"] {
			return errf(403, "forbidden", "ไม่มีสิทธิ์ย้ายเข้าโฟลเดอร์ปลายทาง")
		}
		var target any
		if *in.FolderID != "" {
			target = *in.FolderID
		}
		if _, err := s.DB.Exec(ctx, `UPDATE files SET folder_id = ?, updated_at = ? WHERE id = ?`, target, now(), f.ID); err != nil {
			return err
		}
		s.audit(ctx, s.DB, r, f.OrgID.String, "drive.move", f.ID, *in.FolderID)
	}
	w.WriteHeader(204)
	return nil
}

type versionDTO struct {
	ID         string `json:"id"`
	VersionNo  int    `json:"versionNo"`
	Name       string `json:"name"`
	Size       int64  `json:"size"`
	UploadedBy string `json:"uploadedBy"`
	CreatedAt  int64  `json:"createdAt"`
}

func (s *Server) listVersions(w http.ResponseWriter, r *http.Request) error {
	f, _, _, _, err := s.orgFileAccess(r, r.PathValue("id"))
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT v.id, v.version_no, v.name, v.size, COALESCE(u.display_name, ''), v.created_at FROM file_versions v LEFT JOIN users u ON u.id = v.uploaded_by
		WHERE v.file_id = ? ORDER BY v.version_no DESC`, f.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []versionDTO{}
	for rows.Next() {
		var v versionDTO
		if err := rows.Scan(&v.ID, &v.VersionNo, &v.Name, &v.Size, &v.UploadedBy, &v.CreatedAt); err != nil {
			return err
		}
		out = append(out, v)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

// archiveCurrent moves the file's current content into its version history.
func archiveCurrent(ctx context.Context, tx *db.Tx, fileID string) (int, error) {
	var no int
	var name, mime, sha, key string
	var size int64
	var by sql.NullString
	var at, created int64
	if err := tx.QueryRow(ctx, `SELECT version_no, name, mime, size, sha256, storage_key, COALESCE(updated_at, created_at), uploader_id, created_at FROM files WHERE id = ?`, fileID).
		Scan(&no, &name, &mime, &size, &sha, &key, &at, &by, &created); err != nil {
		return 0, err
	}
	_, err := tx.Exec(ctx, `INSERT INTO file_versions (id, file_id, version_no, name, mime, size, sha256, storage_key, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		newID(), fileID, no, name, mime, size, sha, key, by, at)
	return no, err
}

func (s *Server) restoreVersion(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	f, _, role, _, err := s.orgFileAccess(r, r.PathValue("id"))
	if err != nil {
		return err
	}
	if driveRank[role] < driveRank["editor"] || f.Deleted {
		return errForbidden
	}
	var v struct {
		no         int
		name, mime string
		sha, key   string
		size       int64
	}
	if err := s.DB.QueryRow(ctx, `SELECT version_no, name, mime, size, sha256, storage_key FROM file_versions WHERE id = ? AND file_id = ?`, r.PathValue("vid"), f.ID).
		Scan(&v.no, &v.name, &v.mime, &v.size, &v.sha, &v.key); err != nil {
		return err
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		cur, err := archiveCurrent(ctx, tx, f.ID)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE files SET name = ?, mime = ?, size = ?, sha256 = ?, storage_key = ?, version_no = ?, updated_at = ?, uploader_id = uploader_id WHERE id = ?`,
			v.name, v.mime, v.size, v.sha, v.key, cur+1, now(), f.ID)
		return err
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, f.OrgID.String, "drive.version_restore", f.ID, "")
	w.WriteHeader(204)
	return nil
}

// ---------- trash ----------

func (s *Server) listTrash(w http.ResponseWriter, r *http.Request) error {
	ctx, me, orgID := r.Context(), userID(r), r.PathValue("id")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	admin := roleRank[role] >= roleRank["admin"]
	cut := time.Now().AddDate(0, 0, -trashDays).UnixMilli()
	type item struct {
		Type      string `json:"type"`
		ID        string `json:"id"`
		Name      string `json:"name"`
		DeletedAt int64  `json:"deletedAt"`
		DeletedBy string `json:"deletedBy"`
	}
	out := []item{}
	q := func(query string, typ string) error {
		rows, err := s.DB.Query(ctx, query, orgID, cut, me, admin)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var it item
			if err := rows.Scan(&it.ID, &it.Name, &it.DeletedAt, &it.DeletedBy); err != nil {
				return err
			}
			it.Type = typ
			out = append(out, it)
		}
		return rows.Err()
	}
	if err := q(`SELECT d.id, d.name, d.deleted_at, COALESCE(u.display_name, '') FROM drive_folders d LEFT JOIN users u ON u.id = d.deleted_by
		WHERE d.org_id = ? AND d.deleted_at IS NOT NULL AND d.deleted_at > ? AND (d.deleted_by = ? OR ?) ORDER BY d.deleted_at DESC`, "folder"); err != nil {
		return err
	}
	if err := q(`SELECT f.id, f.name, f.deleted_at, COALESCE(u.display_name, '') FROM files f LEFT JOIN users u ON u.id = f.deleted_by
		WHERE f.org_id = ? AND f.deleted_at IS NOT NULL AND f.deleted_at > ? AND (f.deleted_by = ? OR ?) ORDER BY f.deleted_at DESC`, "file"); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) trashAction(w http.ResponseWriter, r *http.Request) error {
	ctx, me, orgID := r.Context(), userID(r), r.PathValue("id")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	admin := roleRank[role] >= roleRank["admin"]
	typ, id := r.PathValue("type"), r.PathValue("item")
	table := map[string]string{"file": "files", "folder": "drive_folders"}[typ]
	if table == "" {
		return errNotFound
	}
	var deletedBy sql.NullString
	var deleted sql.NullInt64
	if err := s.DB.QueryRow(ctx, `SELECT deleted_by, deleted_at FROM `+table+` WHERE id = ? AND org_id = ?`, id, orgID).Scan(&deletedBy, &deleted); err != nil {
		return err
	}
	if !deleted.Valid {
		return errNotFound
	}
	if !admin && deletedBy.String != me {
		return errForbidden
	}
	if r.Method == http.MethodDelete { // purge for good
		if !admin {
			return errf(403, "forbidden", "ลบถาวรได้เฉพาะผู้ดูแลองค์กร")
		}
		if typ == "file" {
			s.purgeFile(ctx, id)
		} else if _, err := s.DB.Exec(ctx, `DELETE FROM drive_folders WHERE id = ?`, id); err != nil {
			return err
		}
		s.audit(ctx, s.DB, r, orgID, "drive.purge", id, typ)
		w.WriteHeader(204)
		return nil
	}
	// Restore; a file whose folder is gone comes back at the top level.
	if typ == "file" {
		var folder sql.NullString
		_ = s.DB.QueryRow(ctx, `SELECT folder_id FROM files WHERE id = ?`, id).Scan(&folder)
		if folder.Valid {
			if r, _ := s.driveRole(ctx, s.DB, orgID, me, folder.String); r == "" {
				if _, err := s.DB.Exec(ctx, `UPDATE files SET folder_id = NULL WHERE id = ?`, id); err != nil {
					return err
				}
			}
		}
	}
	if _, err := s.DB.Exec(ctx, `UPDATE `+table+` SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`, id); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "drive.restore", id, typ)
	w.WriteHeader(204)
	return nil
}

// purgeFile deletes a file row and every stored version no longer referenced.
func (s *Server) purgeFile(ctx context.Context, id string) {
	keys, _ := queryStrings(ctx, s.DB, `SELECT storage_key FROM file_versions WHERE file_id = ? UNION SELECT storage_key FROM files WHERE id = ?`, id, id)
	if _, err := s.DB.Exec(ctx, `UPDATE messages SET file_id = NULL WHERE file_id = ?`, id); err != nil {
		s.Log.Warn("purge detach", "err", err)
	}
	if _, err := s.DB.Exec(ctx, `DELETE FROM files WHERE id = ?`, id); err != nil {
		s.Log.Warn("purge file", "err", err)
		return
	}
	for _, k := range keys {
		var n int
		if s.DB.QueryRow(ctx, `SELECT (SELECT COUNT(*) FROM files WHERE storage_key = ?) + (SELECT COUNT(*) FROM file_versions WHERE storage_key = ?)`, k, k).Scan(&n) == nil && n == 0 {
			if err := os.Remove(s.storagePath(k)); err != nil && !os.IsNotExist(err) {
				s.Log.Warn("remove stored file", "err", err)
			}
		}
	}
}

// purgeOldTrash permanently removes items kept in the trash for 30 days.
func (s *Server) purgeOldTrash(ctx context.Context) {
	cut := time.Now().AddDate(0, 0, -trashDays).UnixMilli()
	ids, _ := queryStrings(ctx, s.DB, `SELECT id FROM files WHERE org_id IS NOT NULL AND deleted_at IS NOT NULL AND deleted_at < ?`, cut)
	for _, id := range ids {
		s.purgeFile(ctx, id)
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM drive_folders WHERE deleted_at IS NOT NULL AND deleted_at < ?`, cut)
}

// ---------- share links ----------

func (s *Server) createLink(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		ExpiresInDays int `json:"expiresInDays"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	f, _, role, _, err := s.orgFileAccess(r, r.PathValue("id"))
	if err != nil {
		return err
	}
	if driveRank[role] < driveRank["editor"] || f.Deleted {
		return errf(403, "forbidden", "สร้างลิงก์ได้เฉพาะผู้มีสิทธิ์แก้ไข")
	}
	if in.ExpiresInDays < 1 || in.ExpiresInDays > 30 {
		return badRequest("อายุลิงก์ต้องอยู่ระหว่าง 1–30 วัน")
	}
	token := randomToken()
	id := newID()
	exp := time.Now().AddDate(0, 0, in.ExpiresInDays).UnixMilli()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO drive_links (id, token_hash, file_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
		id, auth.HashToken(token), f.ID, userID(r), now(), exp); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, f.OrgID.String, "drive.link_create", f.ID, "")
	path := "/api/v1/drive-links/" + token
	out := map[string]any{"id": id, "path": path, "expiresAt": exp}
	if s.Cfg.PublicURL != "" {
		out["url"] = s.Cfg.PublicURL + path
	}
	writeJSON(w, 201, out)
	return nil
}

func (s *Server) listLinks(w http.ResponseWriter, r *http.Request) error {
	f, _, role, _, err := s.orgFileAccess(r, r.PathValue("id"))
	if err != nil {
		return err
	}
	if driveRank[role] < driveRank["editor"] {
		return errForbidden
	}
	rows, err := s.DB.Query(r.Context(), `SELECT l.id, COALESCE(u.display_name, ''), l.created_at, l.expires_at, l.revoked_at, l.downloads FROM drive_links l LEFT JOIN users u ON u.id = l.created_by
		WHERE l.file_id = ? ORDER BY l.created_at DESC`, f.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, by string
		var created, exp int64
		var revoked sql.NullInt64
		var dl int
		if err := rows.Scan(&id, &by, &created, &exp, &revoked, &dl); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "createdBy": by, "createdAt": created, "expiresAt": exp, "revoked": revoked.Valid, "active": !revoked.Valid && exp > now(), "downloads": dl})
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) revokeLink(w http.ResponseWriter, r *http.Request) error {
	f, _, role, _, err := s.orgFileAccess(r, r.PathValue("id"))
	if err != nil {
		return err
	}
	if driveRank[role] < driveRank["editor"] {
		return errForbidden
	}
	res, err := s.DB.Exec(r.Context(), `UPDATE drive_links SET revoked_at = ? WHERE id = ? AND file_id = ? AND revoked_at IS NULL`, now(), r.PathValue("lid"), f.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	s.audit(r.Context(), s.DB, r, f.OrgID.String, "drive.link_revoke", f.ID, "")
	w.WriteHeader(204)
	return nil
}

// publicLink serves a shared file to anyone holding a valid, unexpired link.
func (s *Server) publicLink(w http.ResponseWriter, r *http.Request) error {
	if !s.limiter.allow("link:"+s.clientIP(r), 60) {
		return errf(429, "rate_limited", "ดาวน์โหลดบ่อยเกินไป")
	}
	ctx := r.Context()
	var lid, fid, name, key, orgID string
	var exp, created int64
	var revoked, deleted sql.NullInt64
	var folder sql.NullString
	err := s.DB.QueryRow(ctx, `SELECT l.id, f.id, f.name, f.storage_key, f.org_id, f.folder_id, l.expires_at, l.revoked_at, f.deleted_at, COALESCE(f.updated_at, f.created_at)
		FROM drive_links l JOIN files f ON f.id = l.file_id WHERE l.token_hash = ?`, auth.HashToken(r.PathValue("token"))).
		Scan(&lid, &fid, &name, &key, &orgID, &folder, &exp, &revoked, &deleted, &created)
	gone := errf(404, "link_invalid", "ลิงก์หมดอายุ ถูกยกเลิก หรือไม่ถูกต้อง")
	if err != nil || revoked.Valid || deleted.Valid || exp < now() {
		return gone
	}
	if folder.Valid {
		chain, err := s.folderChain(ctx, s.DB, folder.String)
		if err != nil {
			return gone
		}
		for _, f := range chain {
			if f.Deleted {
				return gone
			}
		}
	}
	fh, err := os.Open(s.storagePath(key))
	if err != nil {
		return gone
	}
	defer fh.Close()
	_, _ = s.DB.Exec(ctx, `UPDATE drive_links SET downloads = downloads + 1 WHERE id = ?`, lid)
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", `attachment; filename="`+asciiName(name)+`"; filename*=UTF-8''`+url.PathEscape(name))
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Robots-Tag", "noindex")
	http.ServeContent(w, r, "", time.UnixMilli(created), fh)
	return nil
}
