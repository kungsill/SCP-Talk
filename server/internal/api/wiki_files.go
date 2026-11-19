package api

import (
	"context"
	"net/http"

	"scptalk/server/internal/db"
)

// Files kept in a knowledge-base space: PDF manuals, forms, slides. Editors
// upload them (POST /files?wikiSpace=<id>) and add them here; anyone who can
// read the space can open them.

const maxSpaceFiles = 50

type spaceFileDTO struct {
	fileDTO
	AddedBy string `json:"addedBy"`
	AddedAt int64  `json:"addedAt"`
}

func (s *Server) spaceFiles(ctx context.Context, spaceID string) ([]spaceFileDTO, error) {
	rows, err := s.DB.Query(ctx, `SELECT f.id, f.name, f.mime, f.size, COALESCE(u.display_name, ''), sf.added_at
		FROM wiki_space_files sf JOIN files f ON f.id = sf.file_id AND f.deleted_at IS NULL
		LEFT JOIN users u ON u.id = sf.added_by
		WHERE sf.space_id = ? ORDER BY sf.position, sf.added_at`, spaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []spaceFileDTO{}
	for rows.Next() {
		var f spaceFileDTO
		if err := rows.Scan(&f.ID, &f.Name, &f.Mime, &f.Size, &f.AddedBy, &f.AddedAt); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// canSeeSpaceFile: the file is kept in a live space the user can read.
func (s *Server) canSeeSpaceFile(ctx context.Context, fileID, uid string) bool {
	rows, err := s.DB.Query(ctx, `SELECT sf.space_id FROM wiki_space_files sf JOIN wiki_spaces w ON w.id = sf.space_id AND w.deleted_at IS NULL WHERE sf.file_id = ?`, fileID)
	if err != nil {
		return false
	}
	var spaces []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			spaces = append(spaces, id)
		}
	}
	rows.Close()
	for _, id := range spaces {
		if role, err := s.spaceRole(ctx, s.DB, id, uid); err == nil && role != "" {
			return true
		}
	}
	return false
}

// spaceEditor returns the space's org when the caller may change it.
func (s *Server) spaceEditor(r *http.Request, sid string) (string, error) {
	ctx := r.Context()
	role, err := s.spaceRole(ctx, s.DB, sid, userID(r))
	if err != nil {
		return "", err
	}
	if role == "" {
		return "", errNotFound
	}
	if spaceRank[role] < spaceRank["editor"] {
		return "", errf(403, "forbidden", "ไม่มีสิทธิ์เพิ่มหรือลบไฟล์ในพื้นที่นี้")
	}
	var orgID string
	err = s.DB.QueryRow(ctx, `SELECT org_id FROM wiki_spaces WHERE id = ?`, sid).Scan(&orgID)
	return orgID, err
}

// addSpaceFiles: POST /wiki/spaces/{sid}/files {fileIds}: files the caller
// just uploaded for this space.
func (s *Server) addSpaceFiles(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		FileIDs []string `json:"fileIds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, sid, me := r.Context(), r.PathValue("sid"), userID(r)
	orgID, err := s.spaceEditor(r, sid)
	if err != nil {
		return err
	}
	if len(in.FileIDs) == 0 {
		return badRequest("เลือกไฟล์อย่างน้อย 1 ไฟล์")
	}
	var have int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM wiki_space_files sf JOIN files f ON f.id = sf.file_id AND f.deleted_at IS NULL WHERE sf.space_id = ?`, sid).Scan(&have); err != nil {
		return err
	}
	if have+len(in.FileIDs) > maxSpaceFiles {
		return badRequest("พื้นที่หนึ่งเก็บไฟล์ได้ไม่เกิน 50 ไฟล์")
	}
	for _, fid := range in.FileIDs {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM files f WHERE f.id = ? AND f.uploader_id = ? AND f.deleted_at IS NULL
			AND f.conversation_id IS NULL AND f.org_id IS NULL
			AND NOT EXISTS (SELECT 1 FROM announcement_files af WHERE af.file_id = f.id)
			AND NOT EXISTS (SELECT 1 FROM wiki_space_files sf WHERE sf.file_id = f.id)`, fid, me).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return badRequest("ไฟล์ไม่ถูกต้อง อัปโหลดใหม่อีกครั้ง")
		}
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		for i, fid := range in.FileIDs {
			if _, err := tx.Exec(ctx, `INSERT INTO wiki_space_files (space_id, file_id, position, added_by, added_at) VALUES (?, ?, ?, ?, ?)`, sid, fid, have+i, me, now()); err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE wiki_spaces SET updated_at = ? WHERE id = ?`, now(), sid)
		return err
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "wiki.file_add", sid, "")
	files, err := s.spaceFiles(ctx, sid)
	if err != nil {
		return err
	}
	writeJSON(w, 200, files)
	return nil
}

// removeSpaceFile: DELETE /wiki/spaces/{sid}/files/{fid}.
func (s *Server) removeSpaceFile(w http.ResponseWriter, r *http.Request) error {
	ctx, sid, fid := r.Context(), r.PathValue("sid"), r.PathValue("fid")
	orgID, err := s.spaceEditor(r, sid)
	if err != nil {
		return err
	}
	res, err := s.DB.Exec(ctx, `DELETE FROM wiki_space_files WHERE space_id = ? AND file_id = ?`, sid, fid)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	if _, err := s.DB.Exec(ctx, `UPDATE files SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`, now(), fid); err != nil {
		return err
	}
	s.removeStoredFile(ctx, fid)
	s.audit(ctx, s.DB, r, orgID, "wiki.file_remove", sid, fid)
	w.WriteHeader(204)
	return nil
}
