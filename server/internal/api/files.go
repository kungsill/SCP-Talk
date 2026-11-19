package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"scptalk/server/internal/db"
	"strings"
	"time"
)

func (s *Server) storagePath(key string) string {
	return filepath.Join(s.Cfg.StorageDir, filepath.FromSlash(key))
}

// voiceMime marks recorded voice messages as audio: the browser records them
// as .webm/.ogg, which the extension table calls video.
func voiceMime(name, ctype string) string {
	if !strings.HasPrefix(name, "ข้อความเสียง-") {
		return ctype
	}
	switch strings.ToLower(filepath.Ext(name)) {
	case ".webm":
		return "audio/webm"
	case ".ogg":
		return "audio/ogg"
	case ".m4a", ".mp4":
		return "audio/mp4"
	}
	return ctype
}

// setFileThumb links a picture to a video the caller just uploaded to the same
// chat: PUT /api/v1/files/{id}/thumb {"thumbId": "..."}.
func (s *Server) setFileThumb(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		ThumbID string `json:"thumbId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	type row struct {
		uploader, mime string
		conv           sql.NullString
		deleted        sql.NullInt64
	}
	load := func(id string) (row, error) {
		var x row
		err := s.DB.QueryRow(ctx, `SELECT uploader_id, mime, conversation_id, deleted_at FROM files WHERE id = ?`, id).Scan(&x.uploader, &x.mime, &x.conv, &x.deleted)
		if err == sql.ErrNoRows {
			return x, errNotFound
		}
		return x, err
	}
	video, err := load(r.PathValue("id"))
	if err != nil {
		return err
	}
	pic, err := load(in.ThumbID)
	if err != nil {
		return err
	}
	me := userID(r)
	if video.uploader != me || pic.uploader != me || video.deleted.Valid || pic.deleted.Valid {
		return errNotFound
	}
	if !video.conv.Valid || video.conv != pic.conv || !strings.HasPrefix(video.mime, "video/") || !inlineSafe[pic.mime] || !strings.HasPrefix(pic.mime, "image/") {
		return badRequest("ใช้เป็นภาพตัวอย่างของวิดีโอนี้ไม่ได้")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE files SET thumb_file_id = ? WHERE id = ?`, in.ThumbID, r.PathValue("id")); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

func sanitizeFilename(name string) string {
	name = path.Base(strings.ReplaceAll(name, `\`, "/"))
	name = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." {
		name = "file"
	}
	return clip(name, 200)
}

// uploadFile: POST /api/v1/files?conversationId=... | ?orgId=...&folderId=... |
// ?replace=<fileId> (new version of a Drive file). Multipart field "file".
func (s *Server) uploadFile(w http.ResponseWriter, r *http.Request) error {
	convID := r.URL.Query().Get("conversationId")
	orgID := r.URL.Query().Get("orgId")
	folderID := r.URL.Query().Get("folderId")
	replace := r.URL.Query().Get("replace")
	forAnnouncement := r.URL.Query().Get("announcementOrg") // a file to attach to an announcement
	forSpace := r.URL.Query().Get("wikiSpace")              // a file to keep in a knowledge-base space
	forKB := r.URL.Query().Get("assistantKb")               // a document for น้องชมพู's knowledge base (admins)
	ctx := r.Context()
	switch {
	case forKB != "":
		if convID != "" || orgID != "" || replace != "" || forAnnouncement != "" || forSpace != "" {
			return badRequest("เอกสารคลังความรู้อัปโหลดแยกจากแชตและไฟล์องค์กร")
		}
		if _, err := s.requireOrg(r, forKB, "admin"); err != nil {
			return err
		}
	case forSpace != "":
		if convID != "" || orgID != "" || replace != "" || forAnnouncement != "" {
			return badRequest("ไฟล์คลังความรู้อัปโหลดแยกจากแชตและไฟล์องค์กร")
		}
		if _, err := s.spaceEditor(r, forSpace); err != nil {
			return err
		}
	case forAnnouncement != "":
		if convID != "" || orgID != "" || replace != "" {
			return badRequest("ไฟล์ประกาศอัปโหลดแยกจากแชตและไฟล์องค์กร")
		}
		if _, err := s.requireOrg(r, forAnnouncement, "admin"); err != nil {
			return err
		}
	case replace != "":
		if convID != "" || orgID != "" {
			return badRequest("ระบุไฟล์ที่จะแทนที่อย่างเดียว")
		}
		f, folder, role, _, err := s.orgFileAccess(r, replace)
		if err != nil {
			return err
		}
		if driveRank[role] < driveRank["editor"] || f.Deleted {
			return errf(403, "forbidden", "ไม่มีสิทธิ์อัปโหลดรุ่นใหม่")
		}
		orgID, folderID = f.OrgID.String, folder
	case orgID != "":
		if convID != "" {
			return badRequest("เลือกห้องแชตหรือองค์กรอย่างใดอย่างหนึ่ง")
		}
		if _, err := s.requireOrg(r, orgID, "member"); err != nil {
			return err
		}
		role, err := s.driveRole(ctx, s.DB, orgID, userID(r), folderID)
		if err != nil {
			return err
		}
		if driveRank[role] < driveRank["editor"] {
			return errf(403, "forbidden", "ไม่มีสิทธิ์อัปโหลดไฟล์ในโฟลเดอร์นี้")
		}
	default:
		if _, _, err := convMembership(ctx, s.DB, convID, userID(r)); err != nil {
			return err
		}
	}
	if convID != "" {
		var secret bool
		if err := s.DB.QueryRow(ctx, `SELECT secret FROM conversations WHERE id = ?`, convID).Scan(&secret); err != nil {
			return err
		}
		if secret {
			return badRequest("ห้องเข้ารหัสรองรับเฉพาะข้อความ")
		}
	}
	r.Body = http.MaxBytesReader(w, r.Body, s.Cfg.MaxUploadBytes+(1<<20))
	mr, err := r.MultipartReader()
	if err != nil {
		return badRequest("ต้องส่งแบบ multipart/form-data")
	}
	var part interface {
		io.Reader
		FileName() string
		Close() error
	}
	for {
		p, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			return badRequest("อ่านไฟล์ไม่สำเร็จ")
		}
		if p.FormName() == "file" {
			part = p
			break
		}
		p.Close()
	}
	if part == nil {
		return badRequest("ไม่พบไฟล์ในคำขอ (field: file)")
	}
	defer part.Close()
	name := sanitizeFilename(part.FileName())
	ext := strings.ToLower(filepath.Ext(name))
	if s.Cfg.BlockedExts[ext] {
		return errf(415, "blocked_type", "ไม่อนุญาตให้ส่งไฟล์ประเภท "+ext)
	}

	id := newID()
	key := time.Now().UTC().Format("2006/01") + "/" + id
	dst := s.storagePath(key)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	tmp := dst + ".part"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	cleanup := func() { f.Close(); os.Remove(tmp) }
	h := sha256.New()
	head := make([]byte, 512)
	n, _ := io.ReadFull(part, head)
	head = head[:n]
	limited := io.LimitReader(io.MultiReader(strings.NewReader(string(head)), part), s.Cfg.MaxUploadBytes+1)
	size, err := io.Copy(io.MultiWriter(f, h), limited)
	if err != nil {
		cleanup()
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return errf(413, "too_large", "ไฟล์มีขนาดใหญ่เกินกำหนด")
		}
		return badRequest("อัปโหลดไม่สำเร็จ")
	}
	if size > s.Cfg.MaxUploadBytes {
		cleanup()
		return errf(413, "too_large", "ไฟล์มีขนาดใหญ่เกินกำหนด")
	}
	if size == 0 {
		cleanup()
		return badRequest("ไฟล์ว่าง")
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		os.Remove(tmp)
		return err
	}
	ctype := mime.TypeByExtension(ext)
	if ctype == "" {
		ctype = http.DetectContentType(head)
	}
	if i := strings.Index(ctype, ";"); i > 0 {
		ctype = ctype[:i]
	}
	ctype = voiceMime(name, ctype)
	sum := hex.EncodeToString(h.Sum(nil))
	if replace != "" {
		err := s.DB.InTx(ctx, func(tx *db.Tx) error {
			cur, err := archiveCurrent(ctx, tx, replace)
			if err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `UPDATE files SET name = ?, mime = ?, size = ?, sha256 = ?, storage_key = ?, version_no = ?, updated_at = ? WHERE id = ?`,
				name, ctype, size, sum, key, cur+1, now(), replace)
			return err
		})
		if err != nil {
			os.Remove(dst)
			return err
		}
		s.audit(ctx, s.DB, r, orgID, "drive.version", replace, name)
		writeJSON(w, 201, fileDTO{ID: replace, Name: name, Mime: ctype, Size: size})
		return nil
	}
	var conv, org, folder any
	if convID != "" {
		conv = convID
	}
	if orgID != "" {
		org = orgID
		if folderID != "" {
			folder = folderID
		}
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO files (id, uploader_id, conversation_id, name, mime, size, sha256, storage_key, created_at, org_id, folder_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, userID(r), conv, name, ctype, size, sum, key, now(), org, folder); err != nil {
		os.Remove(dst)
		return err
	}
	writeJSON(w, 201, fileDTO{ID: id, Name: name, Mime: ctype, Size: size})
	return nil
}

type storedFile struct {
	fileDTO
	Uploader string
	ConvID   sql.NullString
	OrgID    sql.NullString
	Key      string
	Deleted  bool
	Created  int64
}

func (s *Server) authorizeFile(r *http.Request) (*storedFile, error) {
	ctx := r.Context()
	f := &storedFile{}
	var deleted sql.NullInt64
	err := s.DB.QueryRow(ctx, `SELECT id, name, mime, size, uploader_id, conversation_id, storage_key, deleted_at, created_at, org_id FROM files WHERE id = ?`, r.PathValue("id")).
		Scan(&f.ID, &f.Name, &f.Mime, &f.Size, &f.Uploader, &f.ConvID, &f.Key, &deleted, &f.Created, &f.OrgID)
	if err != nil {
		return nil, err
	}
	if deleted.Valid {
		return nil, errf(410, "gone", "ไฟล์ถูกลบแล้ว")
	}
	var expired int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM messages WHERE file_id = ? AND expires_at IS NOT NULL AND expires_at <= ?`, f.ID, now()).Scan(&expired); err != nil {
		return nil, err
	}
	if expired > 0 {
		return nil, errf(410, "gone", "ไฟล์หมดอายุ")
	}
	if f.OrgID.Valid {
		var folder sql.NullString
		if err := s.DB.QueryRow(ctx, `SELECT folder_id FROM files WHERE id = ?`, f.ID).Scan(&folder); err != nil {
			return nil, err
		}
		role, _, err := s.fileRole(ctx, s.DB, f.OrgID.String, folder.String, f.Uploader, userID(r))
		if err != nil {
			return nil, err
		}
		if role == "" {
			return nil, errNotFound
		}
		return f, nil
	}
	if f.Uploader != userID(r) {
		if !f.ConvID.Valid {
			if s.canSeeAnnouncementFile(ctx, f.ID, userID(r)) || s.canSeeSpaceFile(ctx, f.ID, userID(r)) || s.canSeeKBFile(ctx, f.ID, userID(r)) {
				return f, nil
			}
			return nil, errNotFound
		}
		if _, _, err := convMembership(ctx, s.DB, f.ConvID.String, userID(r)); err != nil {
			return nil, errNotFound
		}
	}
	return f, nil
}

func (s *Server) fileMeta(w http.ResponseWriter, r *http.Request) error {
	f, err := s.authorizeFile(r)
	if err != nil {
		return err
	}
	writeJSON(w, 200, f.fileDTO)
	return nil
}

var inlineSafe = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "application/pdf": true,
	// Media cannot run script; a real type lets every browser play it in the chat.
	"audio/webm": true, "audio/ogg": true, "audio/mpeg": true, "audio/mp4": true, "audio/x-m4a": true, "audio/aac": true, "audio/wav": true,
	"video/mp4": true, "video/webm": true, "video/quicktime": true, "video/ogg": true}

func (s *Server) downloadFile(w http.ResponseWriter, r *http.Request) error {
	f, err := s.authorizeFile(r)
	if err != nil {
		return err
	}
	fh, err := os.Open(s.storagePath(f.Key))
	if err != nil {
		if os.IsNotExist(err) {
			return errf(410, "gone", "ไม่พบไฟล์บนเซิร์ฟเวอร์")
		}
		return err
	}
	defer fh.Close()
	ctype := f.Mime
	disp := "attachment"
	if inlineSafe[ctype] && r.URL.Query().Get("inline") == "1" {
		disp = "inline"
	}
	if !inlineSafe[ctype] {
		// Never let a browser render uploaded HTML/SVG/etc.
		ctype = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Disposition", disp+`; filename="`+asciiName(f.Name)+`"; filename*=UTF-8''`+url.PathEscape(f.Name))
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	http.ServeContent(w, r, "", time.UnixMilli(f.Created), fh)
	return nil
}

func asciiName(n string) string {
	return strings.Map(func(r rune) rune {
		if r < 32 || r > 126 || r == '"' || r == '\\' {
			return '_'
		}
		return r
	}, n)
}

func (s *Server) removeStoredFile(ctx context.Context, id string) {
	// A deleted video takes its thumbnail with it.
	var thumb sql.NullString
	if s.DB.QueryRow(ctx, `SELECT thumb_file_id FROM files WHERE id = ? AND deleted_at IS NOT NULL`, id).Scan(&thumb) == nil && thumb.Valid && thumb.String != id {
		if _, err := s.DB.Exec(ctx, `UPDATE files SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`, now(), thumb.String); err == nil {
			s.removeStoredFile(ctx, thumb.String)
		}
	}
	var key string
	if s.DB.QueryRow(ctx, `SELECT storage_key FROM files WHERE id = ?`, id).Scan(&key) == nil {
		var references int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM files WHERE storage_key = ? AND deleted_at IS NULL`, key).Scan(&references); err != nil || references > 0 {
			return
		}
		if err := os.Remove(s.storagePath(key)); err != nil && !os.IsNotExist(err) {
			s.Log.Warn("remove stored file", "id", id, "err", err)
		}
	}
}
