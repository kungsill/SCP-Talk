package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/db"
)

// Group board beside a chat: notes (a post with pictures and comments), photo
// albums, and lists of the chat's pictures, files and links, plus saving the
// chat as text. Everything is for the conversation's members only; authors
// and the group's admins may edit or delete.

const (
	maxNoteChars    = 5000
	maxCommentChars = 1000
	maxNoteFiles    = 20
	maxAlbumPhotos  = 100 // per request
)

type boardUser struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (s *Server) boardMember(r *http.Request) (convID, role string, err error) {
	convID = r.PathValue("id")
	role, _, err = convMembership(r.Context(), s.DB, convID, userID(r))
	return convID, role, err
}

func canManage(role, author, me string) bool {
	return author == me || role == "owner" || role == "admin"
}

// convPictures checks that every file is a picture (or video) of this chat.
func (s *Server) convPictures(ctx context.Context, convID string, ids []string, videos bool) error {
	for _, id := range ids {
		var conv sql.NullString
		var mime string
		var deleted sql.NullInt64
		err := s.DB.QueryRow(ctx, `SELECT conversation_id, mime, deleted_at FROM files WHERE id = ?`, id).Scan(&conv, &mime, &deleted)
		if errors.Is(err, sql.ErrNoRows) || (err == nil && (!conv.Valid || conv.String != convID || deleted.Valid)) {
			return badRequest("ไฟล์ไม่ถูกต้อง (ต้องอัปโหลดในแชตนี้)")
		}
		if err != nil {
			return err
		}
		if !strings.HasPrefix(mime, "image/") && !(videos && strings.HasPrefix(mime, "video/")) {
			return badRequest("เลือกได้เฉพาะรูปภาพ" + map[bool]string{true: "หรือวิดีโอ", false: ""}[videos])
		}
	}
	return nil
}

func cleanIDs(ids []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, id := range ids {
		if id = strings.TrimSpace(id); id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

func shortText(t string, n int) string {
	t = strings.Join(strings.Fields(t), " ")
	if utf8.RuneCountInString(t) > n {
		return string([]rune(t)[:n]) + "…"
	}
	return t
}

// ---------- notes ----------

type noteComment struct {
	ID        string    `json:"id"`
	Author    boardUser `json:"author"`
	Body      string    `json:"body"`
	CreatedAt int64     `json:"createdAt"`
}

type noteOut struct {
	ID        string        `json:"id"`
	Author    boardUser     `json:"author"`
	Body      string        `json:"body"`
	Files     []string      `json:"files"`
	CreatedAt int64         `json:"createdAt"`
	UpdatedAt int64         `json:"updatedAt"`
	Comments  []noteComment `json:"comments"`
}

func (s *Server) loadNotes(ctx context.Context, convID, only string) ([]*noteOut, error) {
	q := `SELECT n.id, n.author_id, u.display_name, n.body, n.files, n.created_at, n.updated_at FROM conv_notes n JOIN users u ON u.id = n.author_id
		WHERE n.conversation_id = ? AND n.deleted_at IS NULL`
	args := []any{convID}
	if only != "" {
		q += ` AND n.id = ?`
		args = append(args, only)
	}
	rows, err := s.DB.Query(ctx, q+` ORDER BY n.created_at DESC LIMIT 300`, args...)
	if err != nil {
		return nil, err
	}
	var notes []*noteOut
	byID := map[string]*noteOut{}
	for rows.Next() {
		n := &noteOut{Comments: []noteComment{}}
		var files string
		if err := rows.Scan(&n.ID, &n.Author.ID, &n.Author.Name, &n.Body, &files, &n.CreatedAt, &n.UpdatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		if json.Unmarshal([]byte(files), &n.Files) != nil || n.Files == nil {
			n.Files = []string{}
		}
		notes = append(notes, n)
		byID[n.ID] = n
	}
	rows.Close()
	if len(notes) == 0 {
		return []*noteOut{}, nil
	}
	crows, err := s.DB.Query(ctx, `SELECT c.id, c.note_id, c.author_id, u.display_name, c.body, c.created_at FROM conv_note_comments c
		JOIN conv_notes n ON n.id = c.note_id JOIN users u ON u.id = c.author_id
		WHERE n.conversation_id = ? AND c.deleted_at IS NULL ORDER BY c.created_at`, convID)
	if err != nil {
		return nil, err
	}
	defer crows.Close()
	for crows.Next() {
		var c noteComment
		var noteID string
		if err := crows.Scan(&c.ID, &noteID, &c.Author.ID, &c.Author.Name, &c.Body, &c.CreatedAt); err != nil {
			return nil, err
		}
		if n := byID[noteID]; n != nil {
			n.Comments = append(n.Comments, c)
		}
	}
	return notes, crows.Err()
}

func (s *Server) listNotes(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	notes, err := s.loadNotes(r.Context(), convID, "")
	if err != nil {
		return err
	}
	writeJSON(w, 200, notes)
	return nil
}

func (s *Server) createNote(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	var in struct {
		Body    string   `json:"body"`
		FileIDs []string `json:"fileIds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	body := strings.TrimSpace(in.Body)
	files := cleanIDs(in.FileIDs)
	if (body == "" && len(files) == 0) || utf8.RuneCountInString(body) > maxNoteChars || len(files) > maxNoteFiles {
		return badRequest(fmt.Sprintf("โน้ตต้องมีข้อความ (ไม่เกิน %d ตัวอักษร) หรือรูป (ไม่เกิน %d รูป)", maxNoteChars, maxNoteFiles))
	}
	if err := s.convPictures(ctx, convID, files, true); err != nil {
		return err
	}
	fj, _ := json.Marshal(append([]string{}, files...))
	id, t := newID(), now()
	if _, err := s.DB.Exec(ctx, `INSERT INTO conv_notes (id, conversation_id, author_id, body, files, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, convID, me, body, string(fj), t, t); err != nil {
		return err
	}
	what := shortText(body, 60)
	if what == "" {
		what = fmt.Sprintf("รูป %d รูป", len(files))
	}
	s.systemMessage(ctx, convID, "📝 "+s.displayNames(ctx, []string{me})+" สร้างโน้ต: "+what)
	notes, err := s.loadNotes(ctx, convID, id)
	if err != nil {
		return err
	}
	writeJSON(w, 201, notes[0])
	return nil
}

func (s *Server) noteAuthor(ctx context.Context, convID, noteID string) (string, error) {
	var author string
	err := s.DB.QueryRow(ctx, `SELECT author_id FROM conv_notes WHERE id = ? AND conversation_id = ? AND deleted_at IS NULL`, noteID, convID).Scan(&author)
	if errors.Is(err, sql.ErrNoRows) {
		return "", errNotFound
	}
	return author, err
}

func (s *Server) updateNote(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx, me, nid := r.Context(), userID(r), r.PathValue("nid")
	author, err := s.noteAuthor(ctx, convID, nid)
	if err != nil {
		return err
	}
	if author != me {
		return errf(403, "forbidden", "แก้ไขได้เฉพาะผู้เขียนโน้ต")
	}
	var in struct {
		Body string `json:"body"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	body := strings.TrimSpace(in.Body)
	if utf8.RuneCountInString(body) > maxNoteChars {
		return badRequest(fmt.Sprintf("ข้อความยาวเกิน %d ตัวอักษร", maxNoteChars))
	}
	if _, err := s.DB.Exec(ctx, `UPDATE conv_notes SET body = ?, updated_at = ? WHERE id = ?`, body, now(), nid); err != nil {
		return err
	}
	notes, err := s.loadNotes(ctx, convID, nid)
	if err != nil {
		return err
	}
	writeJSON(w, 200, notes[0])
	return nil
}

func (s *Server) deleteNote(w http.ResponseWriter, r *http.Request) error {
	convID, role, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx, nid := r.Context(), r.PathValue("nid")
	author, err := s.noteAuthor(ctx, convID, nid)
	if err != nil {
		return err
	}
	if !canManage(role, author, userID(r)) {
		return errf(403, "forbidden", "ลบได้เฉพาะผู้เขียนหรือผู้ดูแลกลุ่ม")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE conv_notes SET deleted_at = ? WHERE id = ?`, now(), nid); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) addNoteComment(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx, me, nid := r.Context(), userID(r), r.PathValue("nid")
	if _, err := s.noteAuthor(ctx, convID, nid); err != nil {
		return err
	}
	var in struct {
		Body string `json:"body"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	body := strings.TrimSpace(in.Body)
	if body == "" || utf8.RuneCountInString(body) > maxCommentChars {
		return badRequest(fmt.Sprintf("ความเห็นต้องมี 1–%d ตัวอักษร", maxCommentChars))
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO conv_note_comments (id, note_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)`, newID(), nid, me, body, now()); err != nil {
		return err
	}
	notes, err := s.loadNotes(ctx, convID, nid)
	if err != nil {
		return err
	}
	writeJSON(w, 201, notes[0])
	return nil
}

func (s *Server) deleteNoteComment(w http.ResponseWriter, r *http.Request) error {
	convID, role, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	var author string
	err = s.DB.QueryRow(ctx, `SELECT c.author_id FROM conv_note_comments c JOIN conv_notes n ON n.id = c.note_id
		WHERE c.id = ? AND n.id = ? AND n.conversation_id = ? AND c.deleted_at IS NULL`, r.PathValue("cid"), r.PathValue("nid"), convID).Scan(&author)
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if !canManage(role, author, userID(r)) {
		return errf(403, "forbidden", "ลบได้เฉพาะผู้เขียนหรือผู้ดูแลกลุ่ม")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE conv_note_comments SET deleted_at = ? WHERE id = ?`, now(), r.PathValue("cid")); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

// ---------- albums ----------

type albumOut struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	CreatedBy boardUser `json:"createdBy"`
	Count     int       `json:"count"`
	Cover     *string   `json:"cover"`
	UpdatedAt int64     `json:"updatedAt"`
}

type albumPhoto struct {
	FileID  string    `json:"fileId"`
	AddedBy boardUser `json:"addedBy"`
	AddedAt int64     `json:"addedAt"`
}

func (s *Server) listAlbums(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT a.id, a.name, a.created_by, u.display_name, a.updated_at,
			(SELECT COUNT(*) FROM conv_album_photos p WHERE p.album_id = a.id),
			(SELECT p.file_id FROM conv_album_photos p WHERE p.album_id = a.id ORDER BY p.added_at DESC LIMIT 1)
		FROM conv_albums a JOIN users u ON u.id = a.created_by WHERE a.conversation_id = ? AND a.deleted_at IS NULL ORDER BY a.updated_at DESC`, convID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []albumOut{}
	for rows.Next() {
		var a albumOut
		var cover sql.NullString
		if err := rows.Scan(&a.ID, &a.Name, &a.CreatedBy.ID, &a.CreatedBy.Name, &a.UpdatedAt, &a.Count, &cover); err != nil {
			return err
		}
		if cover.Valid {
			a.Cover = &cover.String
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) albumOwner(ctx context.Context, convID, aid string) (owner, name string, err error) {
	err = s.DB.QueryRow(ctx, `SELECT created_by, name FROM conv_albums WHERE id = ? AND conversation_id = ? AND deleted_at IS NULL`, aid, convID).Scan(&owner, &name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", errNotFound
	}
	return owner, name, err
}

func (s *Server) addAlbumPhotos(ctx context.Context, convID, aid, me string, files []string) (int, error) {
	if err := s.convPictures(ctx, convID, files, false); err != nil {
		return 0, err
	}
	added := 0
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		t := now()
		for _, f := range files {
			res, err := tx.Exec(ctx, `INSERT INTO conv_album_photos (album_id, file_id, added_by, added_at) VALUES (?, ?, ?, ?) ON CONFLICT (album_id, file_id) DO NOTHING`, aid, f, me, t)
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				added++
			}
		}
		_, err := tx.Exec(ctx, `UPDATE conv_albums SET updated_at = ? WHERE id = ?`, t, aid)
		return err
	})
	return added, err
}

func (s *Server) createAlbum(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	var in struct {
		Name    string   `json:"name"`
		FileIDs []string `json:"fileIds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	name := strings.TrimSpace(in.Name)
	files := cleanIDs(in.FileIDs)
	if name == "" || utf8.RuneCountInString(name) > 100 {
		return badRequest("ชื่ออัลบั้มต้องมี 1–100 ตัวอักษร")
	}
	if len(files) > maxAlbumPhotos {
		return badRequest(fmt.Sprintf("เพิ่มได้ครั้งละไม่เกิน %d รูป", maxAlbumPhotos))
	}
	if err := s.convPictures(ctx, convID, files, false); err != nil {
		return err
	}
	id, t := newID(), now()
	if _, err := s.DB.Exec(ctx, `INSERT INTO conv_albums (id, conversation_id, name, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`, id, convID, name, me, t, t); err != nil {
		return err
	}
	n, err := s.addAlbumPhotos(ctx, convID, id, me, files)
	if err != nil {
		return err
	}
	s.systemMessage(ctx, convID, fmt.Sprintf("🖼️ %s สร้างอัลบั้ม \"%s\" (%d รูป)", s.displayNames(ctx, []string{me}), name, n))
	return s.listAlbums(w, r)
}

func (s *Server) getAlbum(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	aid := r.PathValue("aid")
	if _, _, err := s.albumOwner(r.Context(), convID, aid); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT p.file_id, p.added_by, u.display_name, p.added_at FROM conv_album_photos p JOIN users u ON u.id = p.added_by
		JOIN files f ON f.id = p.file_id WHERE p.album_id = ? AND f.deleted_at IS NULL ORDER BY p.added_at DESC`, aid)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []albumPhoto{}
	for rows.Next() {
		var p albumPhoto
		if err := rows.Scan(&p.FileID, &p.AddedBy.ID, &p.AddedBy.Name, &p.AddedAt); err != nil {
			return err
		}
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) postAlbumPhotos(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx, me, aid := r.Context(), userID(r), r.PathValue("aid")
	_, name, err := s.albumOwner(ctx, convID, aid)
	if err != nil {
		return err
	}
	var in struct {
		FileIDs []string `json:"fileIds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	files := cleanIDs(in.FileIDs)
	if len(files) == 0 || len(files) > maxAlbumPhotos {
		return badRequest(fmt.Sprintf("เลือกรูป 1–%d รูป", maxAlbumPhotos))
	}
	n, err := s.addAlbumPhotos(ctx, convID, aid, me, files)
	if err != nil {
		return err
	}
	if n > 0 {
		s.systemMessage(ctx, convID, fmt.Sprintf("🖼️ %s เพิ่มรูป %d รูปในอัลบั้ม \"%s\"", s.displayNames(ctx, []string{me}), n, name))
	}
	return s.getAlbum(w, r)
}

func (s *Server) removeAlbumPhoto(w http.ResponseWriter, r *http.Request) error {
	convID, role, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx, aid, fid := r.Context(), r.PathValue("aid"), r.PathValue("fid")
	if _, _, err := s.albumOwner(ctx, convID, aid); err != nil {
		return err
	}
	var addedBy string
	err = s.DB.QueryRow(ctx, `SELECT added_by FROM conv_album_photos WHERE album_id = ? AND file_id = ?`, aid, fid).Scan(&addedBy)
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if !canManage(role, addedBy, userID(r)) {
		return errf(403, "forbidden", "นำรูปออกได้เฉพาะคนที่เพิ่มหรือผู้ดูแลกลุ่ม")
	}
	if _, err := s.DB.Exec(ctx, `DELETE FROM conv_album_photos WHERE album_id = ? AND file_id = ?`, aid, fid); err != nil {
		return err
	}
	return s.getAlbum(w, r)
}

func (s *Server) updateAlbum(w http.ResponseWriter, r *http.Request) error {
	convID, role, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx, aid := r.Context(), r.PathValue("aid")
	owner, _, err := s.albumOwner(ctx, convID, aid)
	if err != nil {
		return err
	}
	if !canManage(role, owner, userID(r)) {
		return errf(403, "forbidden", "แก้ไขได้เฉพาะคนสร้างอัลบั้มหรือผู้ดูแลกลุ่ม")
	}
	if r.Method == http.MethodDelete {
		if _, err := s.DB.Exec(ctx, `UPDATE conv_albums SET deleted_at = ? WHERE id = ?`, now(), aid); err != nil {
			return err
		}
		return s.listAlbums(w, r)
	}
	var in struct {
		Name string `json:"name"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || utf8.RuneCountInString(name) > 100 {
		return badRequest("ชื่ออัลบั้มต้องมี 1–100 ตัวอักษร")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE conv_albums SET name = ?, updated_at = ? WHERE id = ?`, name, now(), aid); err != nil {
		return err
	}
	return s.listAlbums(w, r)
}

// ---------- pictures, files and links of a chat ----------

type mediaItem struct {
	MessageID string `json:"messageId"`
	Seq       int64  `json:"seq"`
	FileID    string `json:"fileId,omitempty"`
	Name      string `json:"name,omitempty"`
	Mime      string `json:"mime,omitempty"`
	Size      int64  `json:"size,omitempty"`
	URL       string `json:"url,omitempty"`
	Sender    string `json:"sender"`
	At        int64  `json:"at"`
}

var linkRe = regexp.MustCompile(`https?://[^\s<>"']+`)

func (s *Server) convMedia(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx, kind := r.Context(), r.URL.Query().Get("kind")
	live := `m.conversation_id = ? AND m.recalled_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > ?)`
	out := []mediaItem{}
	switch kind {
	case "image", "file":
		cond := `(f.mime LIKE 'image/%' OR f.mime LIKE 'video/%')`
		if kind == "file" {
			cond = `NOT ` + cond
		}
		rows, err := s.DB.Query(ctx, `SELECT m.id, m.seq, f.id, f.name, f.mime, f.size, u.display_name, m.created_at FROM messages m
			JOIN files f ON f.id = m.file_id JOIN users u ON u.id = m.sender_id
			WHERE `+live+` AND f.deleted_at IS NULL AND `+cond+` ORDER BY m.created_at DESC LIMIT 300`, convID, now())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var it mediaItem
			if err := rows.Scan(&it.MessageID, &it.Seq, &it.FileID, &it.Name, &it.Mime, &it.Size, &it.Sender, &it.At); err != nil {
				return err
			}
			out = append(out, it)
		}
		if err := rows.Err(); err != nil {
			return err
		}
	case "link":
		rows, err := s.DB.Query(ctx, `SELECT m.id, m.seq, m.body, u.display_name, m.created_at FROM messages m JOIN users u ON u.id = m.sender_id
			WHERE `+live+` AND m.type = 'text' AND (m.body LIKE '%http://%' OR m.body LIKE '%https://%') ORDER BY m.created_at DESC LIMIT 300`, convID, now())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, body, sender string
			var seq, at int64
			if err := rows.Scan(&id, &seq, &body, &sender, &at); err != nil {
				return err
			}
			for _, u := range linkRe.FindAllString(body, 5) {
				out = append(out, mediaItem{MessageID: id, Seq: seq, URL: strings.TrimRight(u, ".,)!?"), Sender: sender, At: at})
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
	default:
		return badRequest("kind ต้องเป็น image, file หรือ link")
	}
	writeJSON(w, 200, out)
	return nil
}

// exportChat saves the chat as a text file (not for secret chats).
func (s *Server) exportChat(w http.ResponseWriter, r *http.Request) error {
	convID, _, err := s.boardMember(r)
	if err != nil {
		return err
	}
	ctx := r.Context()
	var name string
	var secret bool
	if err := s.DB.QueryRow(ctx, `SELECT name, secret FROM conversations WHERE id = ?`, convID).Scan(&name, &secret); err != nil {
		return err
	}
	if secret {
		return errf(403, "secret_chat", "แชตลับบันทึกเป็นไฟล์ไม่ได้")
	}
	rows, err := s.DB.Query(ctx, `SELECT m.type, m.body, m.sticker, COALESCE(f.name, ''), COALESCE(u.display_name, ''), m.created_at FROM messages m
		LEFT JOIN users u ON u.id = m.sender_id LEFT JOIN files f ON f.id = m.file_id
		WHERE m.conversation_id = ? AND m.recalled_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > ?) ORDER BY m.created_at LIMIT 50000`, convID, now())
	if err != nil {
		return err
	}
	defer rows.Close()
	var b strings.Builder
	b.WriteString("\uFEFFบันทึกแชต: " + name + "\r\nบันทึกเมื่อ " + time.Now().In(bangkok).Format("2006-01-02 15:04") + "\r\n\r\n")
	for rows.Next() {
		var typ, body, sticker, file, sender string
		var at int64
		if err := rows.Scan(&typ, &body, &sticker, &file, &sender, &at); err != nil {
			return err
		}
		text := body
		switch {
		case typ == "system":
			sender = "ระบบ"
		case sticker != "":
			text = "[สติกเกอร์]"
		case file != "" && typ == "image":
			text = "[รูป] " + file
		case file != "":
			text = "[ไฟล์] " + file
		}
		fmt.Fprintf(&b, "[%s] %s: %s\r\n", time.UnixMilli(at).In(bangkok).Format("2006-01-02 15:04"), sender, strings.ReplaceAll(text, "\n", "\r\n    "))
	}
	if err := rows.Err(); err != nil {
		return err
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="chat.txt"`)
	_, _ = w.Write([]byte(b.String()))
	return nil
}
