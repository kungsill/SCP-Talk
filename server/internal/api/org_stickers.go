package api

import (
	"context"
	"database/sql"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"
)

// An organization's own stickers: admins upload them, members pick them.
// Chats refer to one as "org/<id>".

const maxStickerBytes = 2 << 20

var stickerTypes = map[string]bool{"image/png": true, "image/gif": true, "image/webp": true, "image/jpeg": true}

type orgStickerDTO struct {
	ID    string `json:"id"`
	Pack  string `json:"pack"`
	Label string `json:"label"`
}

func (s *Server) listOrgStickers(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT id, pack, label FROM org_stickers WHERE org_id = ? AND deleted_at IS NULL ORDER BY pack, created_at`, orgID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []orgStickerDTO{}
	for rows.Next() {
		var d orgStickerDTO
		if err := rows.Scan(&d.ID, &d.Pack, &d.Label); err != nil {
			return err
		}
		out = append(out, d)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) uploadOrgSticker(w http.ResponseWriter, r *http.Request) error {
	ctx, orgID, me := r.Context(), r.PathValue("id"), userID(r)
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxStickerBytes+64<<10)
	mr, err := r.MultipartReader()
	if err != nil {
		return badRequest("ต้องส่งแบบ multipart/form-data")
	}
	var pack, label string
	var data []byte
	for {
		p, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return errf(413, "too_large", "รูปใหญ่เกิน 2 MB")
		}
		switch p.FormName() {
		case "pack":
			pack = readField(p)
		case "label":
			label = readField(p)
		case "file":
			data, err = io.ReadAll(io.LimitReader(p, maxStickerBytes+1))
			if err != nil {
				return errf(413, "too_large", "รูปใหญ่เกิน 2 MB")
			}
		}
		p.Close()
	}
	pack, label = strings.TrimSpace(pack), strings.TrimSpace(label)
	if pack == "" || utf8.RuneCountInString(pack) > 40 || utf8.RuneCountInString(label) > 40 {
		return badRequest("ต้องตั้งชื่อชุด (ไม่เกิน 40 ตัวอักษร) และคำอธิบายไม่เกิน 40 ตัวอักษร")
	}
	if len(data) == 0 {
		return badRequest("ไม่พบรูปในคำขอ (field: file)")
	}
	if len(data) > maxStickerBytes {
		return errf(413, "too_large", "รูปใหญ่เกิน 2 MB")
	}
	mime := http.DetectContentType(data)
	if !stickerTypes[mime] {
		return errf(415, "unsupported_type", "รองรับเฉพาะรูป PNG, GIF, WebP หรือ JPG")
	}
	id := newID()
	key := time.Now().UTC().Format("2006/01") + "/" + id
	dst := s.storagePath(key)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	if err := os.WriteFile(dst, data, 0o640); err != nil {
		return err
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO org_stickers (id, org_id, pack, label, mime, size, storage_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, orgID, pack, label, mime, len(data), key, me, now()); err != nil {
		os.Remove(dst)
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "sticker.add", id, pack)
	writeJSON(w, 201, orgStickerDTO{ID: id, Pack: pack, Label: label})
	return nil
}

func readField(p *multipart.Part) string {
	b, _ := io.ReadAll(io.LimitReader(p, 1024))
	return string(b)
}

func (s *Server) deleteOrgSticker(w http.ResponseWriter, r *http.Request) error {
	ctx, orgID := r.Context(), r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	res, err := s.DB.Exec(ctx, `UPDATE org_stickers SET deleted_at = ? WHERE id = ? AND org_id = ? AND deleted_at IS NULL`, now(), r.PathValue("sid"), orgID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	s.audit(ctx, s.DB, r, orgID, "sticker.remove", r.PathValue("sid"), "")
	w.WriteHeader(204)
	return nil
}

// orgSticker returns a sticker's org, picture and whether it was removed.
func (s *Server) orgSticker(ctx context.Context, id string) (org, mime, key string, removed bool, err error) {
	var deleted sql.NullInt64
	err = s.DB.QueryRow(ctx, `SELECT org_id, mime, storage_key, deleted_at FROM org_stickers WHERE id = ?`, id).Scan(&org, &mime, &key, &deleted)
	return org, mime, key, deleted.Valid, err
}

// orgStickerImage serves the picture to members of the sticker's organization,
// removed or not (old messages keep showing it).
func (s *Server) orgStickerImage(w http.ResponseWriter, r *http.Request) error {
	org, mime, key, _, err := s.orgSticker(r.Context(), r.PathValue("id"))
	if err != nil {
		return err
	}
	if _, err := s.requireOrg(r, org, "member"); err != nil {
		return errNotFound
	}
	f, err := os.Open(s.storagePath(key))
	if err != nil {
		return errNotFound
	}
	defer f.Close()
	h := w.Header()
	h.Set("Content-Type", mime)
	h.Set("Cache-Control", "private, max-age=2592000")
	h.Set("X-Content-Type-Options", "nosniff")
	_, err = io.Copy(w, f)
	return err
}

// checkStickerRef refuses a sticker the sender may not use.
func (s *Server) checkStickerRef(ctx context.Context, ref, me string) error {
	if !stickerRe.MatchString(ref) {
		return badRequest("ไม่พบสติกเกอร์นี้")
	}
	id, ok := strings.CutPrefix(ref, "org/")
	if !ok {
		return nil // a built-in pack shipped with the web app
	}
	org, _, _, removed, err := s.orgSticker(ctx, id)
	if err != nil || removed {
		return badRequest("ไม่พบสติกเกอร์นี้")
	}
	if role, err := orgRole(ctx, s.DB, org, me); err != nil || role == "" {
		return badRequest("ไม่พบสติกเกอร์นี้")
	}
	return nil
}
