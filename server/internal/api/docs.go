package api

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"scptalk/server/internal/db"
)

// Collaborative documents. Content is a Yjs document: browsers send binary
// updates (base64) that the server orders with a per-document sequence and
// relays; a client periodically uploads a merged snapshot that replaces the
// updates it covers. The server never interprets content, only access.
//
// Access: org admins and the creator own a document. Wiki pages (space_id)
// take their role from the space. Other documents follow their visibility:
// org_edit (members edit), org_view (members read), private (listed members).

var docRank = map[string]int{"": 0, "viewer": 1, "editor": 2, "owner": 3}

const (
	maxUpdateB64   = 1 << 20  // one batched update
	maxSnapshotB64 = 12 << 20 // whole document state
	presenceWindow = 45 * time.Second
)

func decodeDocState(r *http.Request, value any) error {
	decoder := json.NewDecoder(io.LimitReader(r.Body, maxSnapshotB64+4096))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(value); err != nil {
		return badRequest("ข้อมูลเอกสารไม่ถูกต้อง")
	}
	return nil
}

type docRow struct {
	ID, OrgID, Title, Visibility string
	SpaceID, ParentID, CreatedBy sql.NullString
	LastSeq                      int64
	Deleted                      bool
}

func (s *Server) loadDoc(ctx context.Context, q db.Querier, id string) (*docRow, error) {
	d := &docRow{}
	var del sql.NullInt64
	err := q.QueryRow(ctx, `SELECT id, org_id, title, visibility, space_id, parent_id, created_by, last_seq, deleted_at FROM docs WHERE id = ?`, id).
		Scan(&d.ID, &d.OrgID, &d.Title, &d.Visibility, &d.SpaceID, &d.ParentID, &d.CreatedBy, &d.LastSeq, &del)
	d.Deleted = del.Valid
	return d, err
}

func (s *Server) docRole(ctx context.Context, q db.Querier, d *docRow, uid string) (string, error) {
	role, err := orgRole(ctx, q, d.OrgID, uid)
	if err != nil || role == "" || d.Deleted {
		return "", err
	}
	if d.SpaceID.Valid {
		sr, err := s.spaceRole(ctx, q, d.SpaceID.String, uid)
		if err != nil {
			return "", err
		}
		return map[string]string{"viewer": "viewer", "editor": "editor", "manager": "owner"}[sr], nil
	}
	if roleRank[role] >= roleRank["admin"] || (d.CreatedBy.Valid && d.CreatedBy.String == uid) {
		return "owner", nil
	}
	got := ""
	switch d.Visibility {
	case "org_edit":
		got = "editor"
	case "org_view":
		got = "viewer"
	}
	var m string
	if err := q.QueryRow(ctx, `SELECT role FROM doc_members WHERE doc_id = ? AND user_id = ?`, d.ID, uid).Scan(&m); err == nil && docRank[m] > docRank[got] {
		got = m
	} else if err != nil && err != sql.ErrNoRows {
		return "", err
	}
	return got, nil
}

// docAccess loads a document and requires at least min for the caller.
func (s *Server) docAccess(r *http.Request, min string) (*docRow, string, error) {
	d, err := s.loadDoc(r.Context(), s.DB, r.PathValue("id"))
	if err != nil {
		return nil, "", err
	}
	role, err := s.docRole(r.Context(), s.DB, d, userID(r))
	if err != nil {
		return nil, "", err
	}
	if role == "" {
		return nil, "", errNotFound
	}
	if docRank[role] < docRank[min] {
		return nil, "", errf(403, "forbidden", "ไม่มีสิทธิ์แก้ไขเอกสารนี้")
	}
	return d, role, nil
}

type docDTO struct {
	ID         string  `json:"id"`
	OrgID      string  `json:"orgId"`
	Title      string  `json:"title"`
	Visibility string  `json:"visibility"`
	SpaceID    *string `json:"spaceId"`
	ParentID   *string `json:"parentId"`
	Sort       int     `json:"sort"`
	CreatedBy  string  `json:"createdBy"`
	Creator    string  `json:"creatorName"`
	UpdatedBy  string  `json:"updatedByName"`
	CreatedAt  int64   `json:"createdAt"`
	UpdatedAt  int64   `json:"updatedAt"`
	Snippet    string  `json:"snippet,omitempty"`
	Role       string  `json:"role"`
}

const docCols = `d.id, d.org_id, d.title, d.visibility, d.space_id, d.parent_id, d.sort, COALESCE(d.created_by, ''), COALESCE(c.display_name, ''), COALESCE(u.display_name, ''), d.created_at, d.updated_at, d.search_text`
const docFrom = ` FROM docs d LEFT JOIN users c ON c.id = d.created_by LEFT JOIN users u ON u.id = d.updated_by `

func scanDoc(sc scanner) (*docDTO, string, error) {
	d := &docDTO{}
	var space, parent sql.NullString
	var text string
	if err := sc.Scan(&d.ID, &d.OrgID, &d.Title, &d.Visibility, &space, &parent, &d.Sort, &d.CreatedBy, &d.Creator, &d.UpdatedBy, &d.CreatedAt, &d.UpdatedAt, &text); err != nil {
		return nil, "", err
	}
	d.SpaceID, d.ParentID = ptr(space), ptr(parent)
	return d, text, nil
}

func snippet(text, q string) string {
	text = strings.Join(strings.Fields(text), " ")
	if q == "" {
		return clip(text, 140)
	}
	i := strings.Index(strings.ToLower(text), strings.ToLower(q))
	if i < 0 {
		return clip(text, 140)
	}
	start := i - 60
	if start < 0 {
		start = 0
	}
	// Move to a rune boundary.
	for start > 0 && start < len(text) && (text[start]&0xC0) == 0x80 {
		start--
	}
	return "…" + clip(text[start:], 160)
}

// listDocs: GET /docs?orgId=&q=&spaceId= — only documents the caller may read.
func (s *Server) listDocs(w http.ResponseWriter, r *http.Request) error {
	ctx, me := r.Context(), userID(r)
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	space := r.URL.Query().Get("spaceId")
	where := ` WHERE d.org_id = ? AND d.deleted_at IS NULL`
	args := []any{orgID}
	switch {
	case space != "":
		where += ` AND d.space_id = ?`
		args = append(args, space)
	case q == "":
		where += ` AND d.space_id IS NULL`
	}
	if q != "" {
		term := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(strings.ToLower(q)) + "%"
		where += ` AND (LOWER(d.title) LIKE ? ESCAPE '!' OR LOWER(d.search_text) LIKE ? ESCAPE '!')`
		args = append(args, term, term)
	}
	order := ` ORDER BY d.updated_at DESC`
	if space != "" {
		order = ` ORDER BY d.sort, d.created_at`
	}
	rows, err := s.DB.Query(ctx, `SELECT `+docCols+docFrom+where+order+` LIMIT 500`, args...)
	if err != nil {
		return err
	}
	type item struct {
		d    *docDTO
		text string
	}
	var all []item
	for rows.Next() {
		d, text, err := scanDoc(rows)
		if err != nil {
			rows.Close()
			return err
		}
		all = append(all, item{d, text})
	}
	rows.Close()
	out := []*docDTO{}
	for _, it := range all {
		row, err := s.loadDoc(ctx, s.DB, it.d.ID)
		if err != nil {
			return err
		}
		if it.d.Role, err = s.docRole(ctx, s.DB, row, me); err != nil {
			return err
		}
		if it.d.Role == "" {
			continue
		}
		it.d.Snippet = snippet(it.text, q)
		out = append(out, it.d)
	}
	writeJSON(w, 200, out)
	return nil
}

var docVisibility = map[string]bool{"org_edit": true, "org_view": true, "private": true}

func (s *Server) createDoc(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID      string `json:"orgId"`
		Title      string `json:"title"`
		Visibility string `json:"visibility"`
		SpaceID    string `json:"spaceId"`
		ParentID   string `json:"parentId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	if _, err := s.requireOrg(r, in.OrgID, "member"); err != nil {
		return err
	}
	if !s.limiter.allow("doc:"+me, 60) {
		return errf(429, "rate_limited", "สร้างเอกสารบ่อยเกินไป")
	}
	title := clip(in.Title, 200)
	if title == "" {
		title = "เอกสารไม่มีชื่อ"
	}
	if in.Visibility == "" {
		in.Visibility = "org_edit"
	}
	if !docVisibility[in.Visibility] {
		return badRequest("การมองเห็นไม่ถูกต้อง")
	}
	var space, parent any
	sort := 0
	if in.SpaceID != "" {
		role, err := s.spaceRole(ctx, s.DB, in.SpaceID, me)
		if err != nil {
			return err
		}
		if role != "editor" && role != "manager" {
			return errf(403, "forbidden", "ไม่มีสิทธิ์เขียนในพื้นที่นี้")
		}
		var spaceOrg string
		if err := s.DB.QueryRow(ctx, `SELECT org_id FROM wiki_spaces WHERE id = ?`, in.SpaceID).Scan(&spaceOrg); err != nil || spaceOrg != in.OrgID {
			return errNotFound
		}
		space = in.SpaceID
		if in.ParentID != "" {
			var n int
			if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM docs WHERE id = ? AND space_id = ? AND deleted_at IS NULL`, in.ParentID, in.SpaceID).Scan(&n); err != nil || n == 0 {
				return badRequest("หน้าแม่ไม่ถูกต้อง")
			}
			parent = in.ParentID
		}
		_ = s.DB.QueryRow(ctx, `SELECT COALESCE(MAX(sort), 0) + 1 FROM docs WHERE space_id = ?`, in.SpaceID).Scan(&sort)
	}
	id := newID()
	if _, err := s.DB.Exec(ctx, `INSERT INTO docs (id, org_id, title, visibility, space_id, parent_id, sort, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, in.OrgID, title, in.Visibility, space, parent, sort, me, me, now(), now()); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, in.OrgID, "doc.create", id, title)
	return s.writeDoc(w, r, id, 201)
}

func (s *Server) writeDoc(w http.ResponseWriter, r *http.Request, id string, status int) error {
	ctx := r.Context()
	d, _, err := scanDoc(s.DB.QueryRow(ctx, `SELECT `+docCols+docFrom+` WHERE d.id = ?`, id))
	if err != nil {
		return err
	}
	row, err := s.loadDoc(ctx, s.DB, id)
	if err != nil {
		return err
	}
	if d.Role, err = s.docRole(ctx, s.DB, row, userID(r)); err != nil {
		return err
	}
	if d.Role == "" {
		return errNotFound
	}
	members := []map[string]string{}
	rows, err := s.DB.Query(ctx, `SELECT m.user_id, u.display_name, m.role FROM doc_members m JOIN users u ON u.id = m.user_id WHERE m.doc_id = ? ORDER BY u.display_name`, id)
	if err != nil {
		return err
	}
	for rows.Next() {
		var uid, name, role string
		if rows.Scan(&uid, &name, &role) == nil {
			members = append(members, map[string]string{"userId": uid, "displayName": name, "role": role})
		}
	}
	rows.Close()
	writeJSON(w, status, map[string]any{"doc": d, "members": members, "lastSeq": row.LastSeq})
	return nil
}

func (s *Server) getDoc(w http.ResponseWriter, r *http.Request) error {
	d, _, err := s.docAccess(r, "viewer")
	if err != nil {
		return err
	}
	return s.writeDoc(w, r, d.ID, 200)
}

func (s *Server) updateDoc(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Title      *string `json:"title"`
		Visibility *string `json:"visibility"`
		ParentID   *string `json:"parentId"`
		Sort       *int    `json:"sort"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	d, role, err := s.docAccess(r, "editor")
	if err != nil {
		return err
	}
	if in.Visibility != nil {
		if role != "owner" {
			return errf(403, "forbidden", "เปลี่ยนการแชร์ได้เฉพาะเจ้าของเอกสาร")
		}
		if !docVisibility[*in.Visibility] || d.SpaceID.Valid {
			return badRequest("การมองเห็นไม่ถูกต้อง")
		}
	}
	if in.Title != nil && clip(*in.Title, 200) == "" {
		return badRequest("กรุณาตั้งชื่อเอกสาร")
	}
	if in.ParentID != nil && !d.SpaceID.Valid {
		return badRequest("เอกสารนี้ไม่ใช่หน้า Wiki")
	}
	if in.Sort != nil && *in.Sort < 0 {
		return badRequest("ลำดับไม่ถูกต้อง")
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		columns := []string{"updated_at = ?", "updated_by = ?"}
		args := []any{now(), userID(r)}
		set := func(col string, value any) { columns = append(columns, col+" = ?"); args = append(args, value) }
		if in.Title != nil {
			set("title", clip(*in.Title, 200))
		}
		if in.Visibility != nil {
			set("visibility", *in.Visibility)
		}
		if in.Sort != nil {
			set("sort", *in.Sort)
		}
		if in.ParentID != nil {
			var parent any
			cur := *in.ParentID
			for i := 0; cur != "" && i < 64; i++ {
				if cur == d.ID {
					return badRequest("ย้ายหน้าไปไว้ใต้ตัวเองไม่ได้")
				}
				var next, space sql.NullString
				if err := tx.QueryRow(ctx, `SELECT parent_id, space_id FROM docs WHERE id = ? AND deleted_at IS NULL`, cur).Scan(&next, &space); err != nil || space.String != d.SpaceID.String {
					return badRequest("หน้าแม่ไม่ถูกต้อง")
				}
				cur = next.String
			}
			if cur != "" {
				return badRequest("ลำดับชั้นลึกเกินไป")
			}
			if *in.ParentID != "" {
				parent = *in.ParentID
			}
			set("parent_id", parent)
		}
		args = append(args, d.ID)
		_, err := tx.Exec(ctx, `UPDATE docs SET `+strings.Join(columns, ", ")+` WHERE id = ?`, args...)
		return err
	})
	if err != nil {
		return err
	}
	s.publishDoc(ctx, d.ID, "doc.meta", nil)
	return s.writeDoc(w, r, d.ID, 200)
}

func (s *Server) deleteDoc(w http.ResponseWriter, r *http.Request) error {
	d, _, err := s.docAccess(r, "owner")
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE docs SET deleted_at = ? WHERE id = ?`, now(), d.ID); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, d.OrgID, "doc.delete", d.ID, d.Title)
	w.WriteHeader(204)
	return nil
}

func (s *Server) setDocMembers(w http.ResponseWriter, r *http.Request) error {
	var in []struct {
		UserID string `json:"userId"`
		Role   string `json:"role"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	d, _, err := s.docAccess(r, "owner")
	if err != nil {
		return err
	}
	if len(in) > 200 {
		return badRequest("สมาชิกมากเกินไป")
	}
	for _, m := range in {
		if m.Role != "viewer" && m.Role != "editor" {
			return badRequest("บทบาทไม่ถูกต้อง")
		}
		if err := s.validateOrgUsers(ctx, s.DB, d.OrgID, []string{m.UserID}); err != nil {
			return err
		}
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM doc_members WHERE doc_id = ?`, d.ID); err != nil {
			return err
		}
		for _, m := range in {
			if _, err := tx.Exec(ctx, `INSERT INTO doc_members (doc_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT (doc_id, user_id) DO UPDATE SET role = excluded.role`, d.ID, m.UserID, m.Role); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, d.OrgID, "doc.share", d.ID, strconv.Itoa(len(in)))
	return s.writeDoc(w, r, d.ID, 200)
}

// ---------- content sync ----------

func validB64(v string, max int) bool {
	if v == "" || len(v) > max {
		return false
	}
	_, err := base64.StdEncoding.DecodeString(v)
	return err == nil
}

func (s *Server) docUpdates(w http.ResponseWriter, r *http.Request) error {
	d, _, err := s.docAccess(r, "viewer")
	if err != nil {
		return err
	}
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	rows, err := s.DB.Query(r.Context(), `SELECT seq, data FROM doc_updates WHERE doc_id = ? AND seq > ? ORDER BY seq`, d.ID, after)
	if err != nil {
		return err
	}
	defer rows.Close()
	type upd struct {
		Seq  int64  `json:"seq"`
		Data string `json:"data"`
	}
	out := []upd{}
	last := after
	for rows.Next() {
		var u upd
		if err := rows.Scan(&u.Seq, &u.Data); err != nil {
			return err
		}
		out = append(out, u)
		last = u.Seq
	}
	writeJSON(w, 200, map[string]any{"updates": out, "lastSeq": last})
	return rows.Err()
}

func (s *Server) postDocUpdate(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Update   string  `json:"update"`
		ClientID string  `json:"clientId"`
		Text     *string `json:"text"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !validB64(in.Update, maxUpdateB64) {
		return badRequest("ข้อมูลการแก้ไขไม่ถูกต้อง")
	}
	ctx, me := r.Context(), userID(r)
	d, _, err := s.docAccess(r, "editor")
	if err != nil {
		return err
	}
	if !s.limiter.allow("docupd:"+me, 1200) {
		return errf(429, "rate_limited", "ส่งการแก้ไขถี่เกินไป")
	}
	var seq int64
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if err := tx.QueryRow(ctx, `UPDATE docs SET last_seq = last_seq + 1, updated_at = ?, updated_by = ? WHERE id = ? RETURNING last_seq`, now(), me, d.ID).Scan(&seq); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO doc_updates (doc_id, seq, data, user_id, created_at) VALUES (?, ?, ?, ?, ?)`, d.ID, seq, in.Update, me, now())
		if err == nil && in.Text != nil {
			_, err = tx.Exec(ctx, `UPDATE docs SET search_text = ? WHERE id = ?`, clip(*in.Text, 50000), d.ID)
		}
		return err
	})
	if err != nil {
		return err
	}
	s.publishDoc(ctx, d.ID, "doc.update", map[string]any{"seq": seq, "clientId": clip(in.ClientID, 64)})
	writeJSON(w, 201, map[string]any{"seq": seq})
	return nil
}

// indexDoc accepts only the text for the exact durable revision the client read.
// A stale editor cannot replace the search index for a newer merged document.
func (s *Server) indexDoc(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Text string `json:"text"`
		UpTo int64  `json:"upTo"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	d, _, err := s.docAccess(r, "editor")
	if err != nil {
		return err
	}
	if in.UpTo < 1 {
		return badRequest("รุ่นเอกสารไม่ถูกต้อง")
	}
	result, err := s.DB.Exec(r.Context(), `UPDATE docs SET search_text = ? WHERE id = ? AND last_seq = ? AND deleted_at IS NULL`, clip(in.Text, 50000), d.ID, in.UpTo)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	writeJSON(w, 200, map[string]bool{"indexed": n > 0})
	return nil
}

// postDocSnapshot replaces the updates up to upTo with one merged state.
func (s *Server) postDocSnapshot(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		State string `json:"state"`
		UpTo  int64  `json:"upTo"`
		Text  string `json:"text"`
	}
	if err := decodeDocState(r, &in); err != nil {
		return err
	}
	if !validB64(in.State, maxSnapshotB64) {
		return badRequest("ข้อมูลเอกสารไม่ถูกต้อง")
	}
	ctx := r.Context()
	d, _, err := s.docAccess(r, "editor")
	if err != nil {
		return err
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		var last int64
		if err := tx.QueryRow(ctx, `SELECT last_seq FROM docs WHERE id = ?`, d.ID).Scan(&last); err != nil {
			return err
		}
		if in.UpTo < 1 || in.UpTo > last {
			return badRequest("ตำแหน่ง snapshot ไม่ถูกต้อง")
		}
		if _, err := tx.Exec(ctx, `DELETE FROM doc_updates WHERE doc_id = ? AND seq <= ?`, d.ID, in.UpTo); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO doc_updates (doc_id, seq, data, user_id, created_at) VALUES (?, ?, ?, ?, ?)`, d.ID, in.UpTo, in.State, userID(r), now()); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE docs SET search_text = ? WHERE id = ?`, clip(in.Text, 50000), d.ID)
		return err
	})
	if err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

// docPresence records the caller as viewing and returns who else is here.
func (s *Server) docPresence(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		ClientID string `json:"clientId"`
		Leave    bool   `json:"leave"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	d, _, err := s.docAccess(r, "viewer")
	if err != nil {
		return err
	}
	cid := clip(in.ClientID, 64)
	if in.Leave {
		_, err = s.DB.Exec(ctx, `DELETE FROM doc_presence WHERE doc_id = ? AND user_id = ? AND client_id = ?`, d.ID, me, cid)
	} else {
		_, err = s.DB.Exec(ctx, `INSERT INTO doc_presence (doc_id, user_id, client_id, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT (doc_id, user_id, client_id) DO UPDATE SET seen_at = excluded.seen_at`, d.ID, me, cid, now())
	}
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT DISTINCT p.user_id, u.display_name FROM doc_presence p JOIN users u ON u.id = p.user_id WHERE p.doc_id = ? AND p.seen_at > ? ORDER BY u.display_name`,
		d.ID, time.Now().Add(-presenceWindow).UnixMilli())
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]string{}
	for rows.Next() {
		var uid, name string
		if rows.Scan(&uid, &name) == nil {
			out = append(out, map[string]string{"userId": uid, "displayName": name})
		}
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

// publishDoc notifies people currently viewing the document.
func (s *Server) publishDoc(ctx context.Context, docID, typ string, extra map[string]any) {
	users, err := queryStrings(ctx, s.DB, `SELECT DISTINCT user_id FROM doc_presence WHERE doc_id = ? AND seen_at > ?`, docID, time.Now().Add(-presenceWindow).UnixMilli())
	if err != nil || len(users) == 0 {
		return
	}
	data := map[string]any{"docId": docID}
	for k, v := range extra {
		data[k] = v
	}
	d, err := s.loadDoc(ctx, s.DB, docID)
	if err != nil {
		return
	}
	allowed := []string{}
	for _, uid := range users {
		if role, err := s.docRole(ctx, s.DB, d, uid); err == nil && role != "" {
			allowed = append(allowed, uid)
		}
	}
	s.Pub.To(ctx, allowed, typ, data)
}

// ---------- versions and comments ----------

func (s *Server) listDocVersions(w http.ResponseWriter, r *http.Request) error {
	d, _, err := s.docAccess(r, "viewer")
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT v.id, v.label, v.title, COALESCE(u.display_name, ''), v.created_at FROM doc_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.doc_id = ? ORDER BY v.created_at DESC LIMIT 200`, d.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, label, title, by string
		var at int64
		if err := rows.Scan(&id, &label, &title, &by, &at); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "label": label, "title": title, "createdBy": by, "createdAt": at})
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) createDocVersion(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		State string `json:"state"`
		Label string `json:"label"`
	}
	if err := decodeDocState(r, &in); err != nil {
		return err
	}
	if !validB64(in.State, maxSnapshotB64) {
		return badRequest("ข้อมูลเอกสารไม่ถูกต้อง")
	}
	d, _, err := s.docAccess(r, "editor")
	if err != nil {
		return err
	}
	id := newID()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO doc_versions (id, doc_id, label, title, state, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		id, d.ID, clip(in.Label, 100), d.Title, in.State, userID(r), now()); err != nil {
		return err
	}
	writeJSON(w, 201, map[string]string{"id": id})
	return nil
}

func (s *Server) getDocVersion(w http.ResponseWriter, r *http.Request) error {
	d, _, err := s.docAccess(r, "viewer")
	if err != nil {
		return err
	}
	var state, title string
	if err := s.DB.QueryRow(r.Context(), `SELECT state, title FROM doc_versions WHERE id = ? AND doc_id = ?`, r.PathValue("vid"), d.ID).Scan(&state, &title); err != nil {
		return err
	}
	writeJSON(w, 200, map[string]string{"state": state, "title": title})
	return nil
}

func (s *Server) docComments(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	d, _, err := s.docAccess(r, "viewer")
	if err != nil {
		return err
	}
	if r.Method == http.MethodPost {
		var in struct {
			Quote string `json:"quote"`
			Body  string `json:"body"`
		}
		if err := decode(r, &in); err != nil {
			return err
		}
		body := clip(in.Body, 2000)
		if body == "" {
			return badRequest("ความเห็นว่าง")
		}
		if _, err := s.DB.Exec(ctx, `INSERT INTO doc_comments (id, doc_id, user_id, quote, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`, newID(), d.ID, userID(r), clip(in.Quote, 300), body, now()); err != nil {
			return err
		}
		if ownerRole, _ := s.docRole(ctx, s.DB, d, d.CreatedBy.String); d.CreatedBy.Valid && d.CreatedBy.String != userID(r) && ownerRole != "" {
			s.notify(ctx, []string{d.CreatedBy.String}, "doc.comment", "ความเห็นในเอกสาร", s.displayNames(ctx, []string{userID(r)})+" ใน \""+d.Title+"\": "+clip(body, 80), map[string]string{"docId": d.ID})
		}
		s.publishDoc(ctx, d.ID, "doc.meta", nil)
	}
	rows, err := s.DB.Query(ctx, `SELECT c.id, COALESCE(u.display_name, ''), c.quote, c.body, c.resolved, c.created_at FROM doc_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.doc_id = ? ORDER BY c.created_at`, d.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, by, quote, body string
		var resolved bool
		var at int64
		if err := rows.Scan(&id, &by, &quote, &body, &resolved, &at); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "by": by, "quote": quote, "body": body, "resolved": resolved, "createdAt": at})
	}
	status := 200
	if r.Method == http.MethodPost {
		status = 201
	}
	writeJSON(w, status, out)
	return rows.Err()
}

func (s *Server) resolveDocComment(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Resolved bool `json:"resolved"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	d, _, err := s.docAccess(r, "editor")
	if err != nil {
		return err
	}
	res, err := s.DB.Exec(r.Context(), `UPDATE doc_comments SET resolved = ? WHERE id = ? AND doc_id = ?`, in.Resolved, r.PathValue("cid"), d.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	w.WriteHeader(204)
	return nil
}
