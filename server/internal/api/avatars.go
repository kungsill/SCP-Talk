package api

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"scptalk/server/internal/db"
)

// Profile pictures. The browser crops and shrinks the photo first; the server
// accepts only real JPEG/PNG/WebP up to 2 MB and shows it only to the person
// and to people who share an organization with them.

const maxAvatarBytes = 10 << 20

var avatarTypes = map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}

func (s *Server) setAvatar(w http.ResponseWriter, r *http.Request) error {
	return s.setAvatarFor(w, r, userID(r), true)
}

func (s *Server) setAvatarFor(w http.ResponseWriter, r *http.Request, target string, self bool) error {
	ctx := r.Context()
	me := target
	if !s.limiter.allow("avatar:"+me, 20) {
		return errf(429, "rate_limited", "เปลี่ยนรูปบ่อยเกินไป")
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, maxAvatarBytes+1))
	if err != nil {
		return badRequest("อ่านรูปไม่สำเร็จ")
	}
	if len(data) > maxAvatarBytes {
		return errf(413, "too_large", "รูปใหญ่เกิน 10 MB")
	}
	mime := http.DetectContentType(data)
	ext, ok := avatarTypes[mime]
	if !ok {
		return errf(415, "unsupported_type", "รองรับเฉพาะรูป JPG, PNG หรือ WebP")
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
	sum := sha256.Sum256(data)
	var old sql.NullString
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT avatar_file_id FROM users WHERE id = ?`, me).Scan(&old); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO files (id, uploader_id, name, mime, size, sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			id, me, "avatar"+ext, mime, len(data), hex.EncodeToString(sum[:]), key, now()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE users SET avatar_file_id = ?, updated_at = ? WHERE id = ?`, id, now(), me)
		return err
	})
	if err != nil {
		os.Remove(dst)
		return err
	}
	s.dropAvatarFile(r, old)
	if self {
		return s.getMe(w, r)
	}
	writeJSON(w, 200, map[string]string{"avatarFileId": id})
	return nil
}

func (s *Server) deleteAvatar(w http.ResponseWriter, r *http.Request) error {
	var old sql.NullString
	if err := s.DB.QueryRow(r.Context(), `SELECT avatar_file_id FROM users WHERE id = ?`, userID(r)).Scan(&old); err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE users SET avatar_file_id = NULL, updated_at = ? WHERE id = ?`, now(), userID(r)); err != nil {
		return err
	}
	s.dropAvatarFile(r, old)
	return s.getMe(w, r)
}

func (s *Server) dropAvatarFile(r *http.Request, id sql.NullString) {
	if !id.Valid {
		return
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE files SET deleted_at = ? WHERE id = ?`, now(), id.String); err == nil {
		s.removeStoredFile(r.Context(), id.String)
	}
}

// getAvatar serves someone's picture to themselves and to colleagues.
func (s *Server) getAvatar(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	target, me := r.PathValue("id"), userID(r)
	if target != me {
		var shared int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM org_members a JOIN org_members b ON a.org_id = b.org_id
			WHERE a.user_id = ? AND b.user_id = ? AND a.status = 'active' AND b.status = 'active'`, me, target).Scan(&shared); err != nil {
			return err
		}
		if shared == 0 {
			if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM chat_bots b JOIN org_members m ON m.org_id=b.org_id AND m.user_id=? AND m.status='active' WHERE b.user_id=?`, me, target).Scan(&shared); err != nil {
				return err
			}
		}
		if shared == 0 { // น้องชมพู: shown to the members of its organization
			if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM ai_assistants a JOIN org_members m ON m.org_id=a.org_id AND m.user_id=? AND m.status='active' WHERE a.user_id=?`, me, target).Scan(&shared); err != nil {
				return err
			}
			if shared == 0 {
				return errNotFound
			}
		}
	}
	var fid, mime, key sql.NullString
	var created int64
	err := s.DB.QueryRow(ctx, `SELECT f.id, f.mime, f.storage_key, f.created_at FROM users u JOIN files f ON f.id = u.avatar_file_id
		WHERE u.id = ? AND f.deleted_at IS NULL`, target).Scan(&fid, &mime, &key, &created)
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	fh, err := os.Open(s.storagePath(key.String))
	if err != nil {
		return errNotFound
	}
	defer fh.Close()
	if _, ok := avatarTypes[mime.String]; !ok {
		return errNotFound
	}
	w.Header().Set("Content-Type", mime.String)
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Header().Set("ETag", `"`+fid.String+`"`)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", time.UnixMilli(created), fh)
	return nil
}
