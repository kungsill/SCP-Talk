package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"scptalk/server/internal/db"
)

// Announcements (ประกาศ): an org owner/admin posts to everyone or to chosen
// departments (including their sub-departments). Recipients are fixed when
// it is posted. Each gets a notification, sees it pop up until read (or
// acknowledged, when asked), and the org's admins see who has not.

type announcementStats struct {
	Recipients int `json:"recipients"`
	Read       int `json:"read"`
	Acked      int `json:"acked"`
}

type announcementDTO struct {
	ID         string             `json:"id"`
	OrgID      string             `json:"orgId"`
	Title      string             `json:"title"`
	Body       string             `json:"body"`
	AuthorID   string             `json:"authorId"`
	AuthorName string             `json:"authorName"`
	RequireAck bool               `json:"requireAck"`
	Pinned     bool               `json:"pinned"`
	Audience   []string           `json:"audience"` // department names; empty = whole organization
	CreatedAt  int64              `json:"createdAt"`
	Recipient  bool               `json:"recipient"`
	ReadAt     *int64             `json:"readAt"`
	AckedAt    *int64             `json:"ackedAt"`
	Stats      *announcementStats `json:"stats,omitempty"` // admins only
	Files      []fileDTO          `json:"files"`
	Links      []annLink          `json:"links"`
}

// annLink is a web link attached to an announcement (title optional).
type annLink struct {
	URL   string `json:"url"`
	Title string `json:"title,omitempty"`
}

const maxAnnouncementLinks = 10

// cleanLinks keeps http(s) links only, trimmed and limited.
func cleanLinks(in []annLink) ([]annLink, error) {
	if len(in) > maxAnnouncementLinks {
		return nil, badRequest("แนบลิงก์ได้ไม่เกิน 10 ลิงก์")
	}
	out := []annLink{}
	for _, l := range in {
		raw := strings.TrimSpace(l.URL)
		if raw == "" {
			continue
		}
		u, err := url.Parse(raw)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || len(raw) > 2000 {
			return nil, badRequest("ลิงก์ไม่ถูกต้อง: " + clip(raw, 60) + " (ต้องขึ้นต้นด้วย http:// หรือ https://)")
		}
		out = append(out, annLink{URL: u.String(), Title: clip(strings.TrimSpace(l.Title), 120)})
	}
	return out, nil
}

const maxAnnouncementFiles = 10

// canSeeAnnouncementFile: a file attached to a live announcement opens for
// its recipients and the organization's admins.
func (s *Server) canSeeAnnouncementFile(ctx context.Context, fileID, uid string) bool {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM announcement_files af JOIN announcements a ON a.id = af.announcement_id AND a.deleted_at IS NULL
		WHERE af.file_id = ? AND (
			EXISTS (SELECT 1 FROM announcement_receipts r WHERE r.announcement_id = a.id AND r.user_id = ?)
			OR EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = a.org_id AND m.user_id = ? AND m.status = 'active' AND m.role IN ('owner','admin')))`,
		fileID, uid, uid).Scan(&n)
	return err == nil && n > 0
}

func (s *Server) createAnnouncement(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in struct {
		Title         string    `json:"title"`
		Body          string    `json:"body"`
		RequireAck    bool      `json:"requireAck"`
		Pinned        bool      `json:"pinned"`
		DepartmentIDs []string  `json:"departmentIds"`
		FileIDs       []string  `json:"fileIds"`
		Links         []annLink `json:"links"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return badRequest("กรุณาใส่หัวข้อประกาศ")
	}
	if len(in.FileIDs) > maxAnnouncementFiles {
		return badRequest("แนบไฟล์ได้ไม่เกิน 10 ไฟล์")
	}
	links, err := cleanLinks(in.Links)
	if err != nil {
		return err
	}
	linksJSON, _ := json.Marshal(links)
	ctx := r.Context()
	// Only files the author just uploaded for an announcement, not used elsewhere.
	for _, fid := range in.FileIDs {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM files f WHERE f.id = ? AND f.uploader_id = ? AND f.deleted_at IS NULL
			AND f.conversation_id IS NULL AND f.org_id IS NULL
			AND NOT EXISTS (SELECT 1 FROM announcement_files af WHERE af.file_id = f.id)
			AND NOT EXISTS (SELECT 1 FROM wiki_space_files sf WHERE sf.file_id = f.id)`, fid, userID(r)).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			return badRequest("ไฟล์แนบไม่ถูกต้อง อัปโหลดใหม่อีกครั้ง")
		}
	}
	recipients, depNames, err := s.announcementAudience(ctx, orgID, in.DepartmentIDs)
	if err != nil {
		return err
	}
	if len(recipients) == 0 {
		return badRequest("ไม่มีสมาชิกในหน่วยงานที่เลือก")
	}
	id, t, me := newID(), now(), userID(r)
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO announcements (id, org_id, author_id, title, body, require_ack, pinned, created_at, links) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, orgID, me, clip(in.Title, 200), clip(strings.TrimSpace(in.Body), 10000), in.RequireAck, in.Pinned, t, string(linksJSON)); err != nil {
			return err
		}
		for depID, name := range depNames {
			if _, err := tx.Exec(ctx, `INSERT INTO announcement_departments (announcement_id, department_id, name) VALUES (?, ?, ?)`, id, depID, name); err != nil {
				return err
			}
		}
		for _, uid := range recipients {
			// The author has read and acknowledged their own announcement.
			var seen any
			if uid == me {
				seen = t
			}
			if _, err := tx.Exec(ctx, `INSERT INTO announcement_receipts (announcement_id, user_id, read_at, acked_at) VALUES (?, ?, ?, ?)`, id, uid, seen, seen); err != nil {
				return err
			}
		}
		for i, fid := range in.FileIDs {
			if _, err := tx.Exec(ctx, `INSERT INTO announcement_files (announcement_id, file_id, position) VALUES (?, ?, ?)`, id, fid, i); err != nil {
				return err
			}
		}
		s.audit(ctx, tx, r, orgID, "announcement.create", id, clip(in.Title, 100))
		return nil
	})
	if err != nil {
		return err
	}
	others := make([]string, 0, len(recipients))
	for _, uid := range recipients {
		if uid != me {
			others = append(others, uid)
		}
	}
	s.notify(ctx, others, "announcement.new", "ประกาศ: "+clip(in.Title, 80), clip(strings.TrimSpace(in.Body), 140), map[string]string{"announcementId": id, "orgId": orgID})
	a, err := s.loadAnnouncement(ctx, id, me, true)
	if err != nil {
		return err
	}
	writeJSON(w, 201, a)
	return nil
}

// announcementAudience returns the active members to receive an
// announcement: everyone, or the members of the chosen departments and all
// departments below them. depNames maps each chosen department to its name.
func (s *Server) announcementAudience(ctx context.Context, orgID string, depIDs []string) ([]string, map[string]string, error) {
	depNames := map[string]string{}
	var allowed map[string]bool
	if len(depIDs) > 0 {
		rows, err := s.DB.Query(ctx, `SELECT id, COALESCE(parent_id, ''), name FROM departments WHERE org_id = ?`, orgID)
		if err != nil {
			return nil, nil, err
		}
		children := map[string][]string{}
		names := map[string]string{}
		for rows.Next() {
			var id, parent, name string
			if err := rows.Scan(&id, &parent, &name); err != nil {
				rows.Close()
				return nil, nil, err
			}
			children[parent] = append(children[parent], id)
			names[id] = name
		}
		rows.Close()
		allowed = map[string]bool{}
		queue := []string{}
		for _, d := range depIDs {
			name, ok := names[d]
			if !ok {
				return nil, nil, badRequest("ไม่พบหน่วยงานที่เลือก")
			}
			depNames[d] = name
			queue = append(queue, d)
		}
		for len(queue) > 0 {
			d := queue[0]
			queue = queue[1:]
			if allowed[d] {
				continue
			}
			allowed[d] = true
			queue = append(queue, children[d]...)
		}
	}
	rows, err := s.DB.Query(ctx, `SELECT m.user_id, COALESCE(m.department_id, '') FROM org_members m JOIN users u ON u.id = m.user_id
		WHERE m.org_id = ? AND m.status = 'active' AND u.disabled = FALSE`, orgID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var uid, dep string
		if err := rows.Scan(&uid, &dep); err != nil {
			return nil, nil, err
		}
		if allowed == nil || allowed[dep] {
			out = append(out, uid)
		}
	}
	return out, depNames, rows.Err()
}

const announcementSelect = `SELECT a.id, a.org_id, a.title, a.body, a.author_id, u.display_name, a.require_ack, a.pinned, a.created_at, a.links,
	r.user_id IS NOT NULL, r.read_at, r.acked_at
	FROM announcements a JOIN users u ON u.id = a.author_id
	LEFT JOIN announcement_receipts r ON r.announcement_id = a.id AND r.user_id = ?
	WHERE a.deleted_at IS NULL`

func (s *Server) scanAnnouncements(ctx context.Context, rows *sql.Rows, admin bool) ([]announcementDTO, error) {
	defer rows.Close()
	out := []announcementDTO{}
	for rows.Next() {
		var a announcementDTO
		var read, acked sql.NullInt64
		var links string
		if err := rows.Scan(&a.ID, &a.OrgID, &a.Title, &a.Body, &a.AuthorID, &a.AuthorName, &a.RequireAck, &a.Pinned, &a.CreatedAt, &links, &a.Recipient, &read, &acked); err != nil {
			return nil, err
		}
		a.Links = []annLink{}
		_ = json.Unmarshal([]byte(links), &a.Links)
		if read.Valid {
			a.ReadAt = &read.Int64
		}
		if acked.Valid {
			a.AckedAt = &acked.Int64
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	for i := range out {
		a := &out[i]
		a.Audience = []string{}
		drows, err := s.DB.Query(ctx, `SELECT name FROM announcement_departments WHERE announcement_id = ? ORDER BY name`, a.ID)
		if err != nil {
			return nil, err
		}
		for drows.Next() {
			var n string
			if err := drows.Scan(&n); err != nil {
				drows.Close()
				return nil, err
			}
			a.Audience = append(a.Audience, n)
		}
		drows.Close()
		a.Files = []fileDTO{}
		frows, err := s.DB.Query(ctx, `SELECT f.id, f.name, f.mime, f.size FROM announcement_files af JOIN files f ON f.id = af.file_id
			WHERE af.announcement_id = ? AND f.deleted_at IS NULL ORDER BY af.position`, a.ID)
		if err != nil {
			return nil, err
		}
		for frows.Next() {
			var f fileDTO
			if err := frows.Scan(&f.ID, &f.Name, &f.Mime, &f.Size); err != nil {
				frows.Close()
				return nil, err
			}
			a.Files = append(a.Files, f)
		}
		frows.Close()
		if admin {
			st := &announcementStats{}
			if err := s.DB.QueryRow(ctx, `SELECT COUNT(*), COUNT(read_at), COUNT(acked_at) FROM announcement_receipts WHERE announcement_id = ?`, a.ID).
				Scan(&st.Recipients, &st.Read, &st.Acked); err != nil {
				return nil, err
			}
			a.Stats = st
		}
	}
	return out, nil
}

func (s *Server) loadAnnouncement(ctx context.Context, id, uid string, admin bool) (*announcementDTO, error) {
	rows, err := s.DB.Query(ctx, announcementSelect+` AND a.id = ?`, uid, id)
	if err != nil {
		return nil, err
	}
	list, err := s.scanAnnouncements(ctx, rows, admin)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, errNotFound
	}
	return &list[0], nil
}

// listAnnouncements: admins see all of the org's announcements with counts;
// members see the ones sent to them. Pinned first, then newest.
func (s *Server) listAnnouncements(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	admin := roleRank[role] >= roleRank["admin"]
	q := announcementSelect + ` AND a.org_id = ?`
	if !admin {
		q += ` AND r.user_id IS NOT NULL`
	}
	rows, err := s.DB.Query(r.Context(), q+` ORDER BY a.pinned DESC, a.created_at DESC LIMIT 200`, userID(r), orgID)
	if err != nil {
		return err
	}
	list, err := s.scanAnnouncements(r.Context(), rows, admin)
	if err != nil {
		return err
	}
	writeJSON(w, 200, list)
	return nil
}

// announcementOrg returns the org of a live announcement and the caller's role there.
func (s *Server) announcementOrg(r *http.Request, minRole string) (string, string, error) {
	id := r.PathValue("id")
	var orgID string
	if err := s.DB.QueryRow(r.Context(), `SELECT org_id FROM announcements WHERE id = ? AND deleted_at IS NULL`, id).Scan(&orgID); err == sql.ErrNoRows {
		return "", "", errNotFound
	} else if err != nil {
		return "", "", err
	}
	if _, err := s.requireOrg(r, orgID, minRole); err != nil {
		return "", "", err
	}
	return id, orgID, nil
}

func (s *Server) markAnnouncement(ack bool) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id, _, err := s.announcementOrg(r, "member")
		if err != nil {
			return err
		}
		t := now()
		q := `UPDATE announcement_receipts SET read_at = COALESCE(read_at, ?) WHERE announcement_id = ? AND user_id = ?`
		args := []any{t, id, userID(r)}
		if ack {
			q = `UPDATE announcement_receipts SET read_at = COALESCE(read_at, ?), acked_at = COALESCE(acked_at, ?) WHERE announcement_id = ? AND user_id = ?`
			args = []any{t, t, id, userID(r)}
		}
		res, err := s.DB.Exec(r.Context(), q, args...)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return errNotFound // not sent to this person
		}
		var author string
		if err := s.DB.QueryRow(r.Context(), `SELECT author_id FROM announcements WHERE id = ?`, id).Scan(&author); err == nil {
			s.Pub.To(r.Context(), []string{author}, "announcement.updated", map[string]string{"announcementId": id})
		}
		w.WriteHeader(204)
		return nil
	}
}

type receiptDTO struct {
	UserID         string  `json:"userId"`
	Name           string  `json:"name"`
	DepartmentName *string `json:"departmentName"`
	ReadAt         *int64  `json:"readAt"`
	AckedAt        *int64  `json:"ackedAt"`
}

// announcementReceipts lists every recipient, those who still owe a read or
// an acknowledgement first.
func (s *Server) announcementReceipts(w http.ResponseWriter, r *http.Request) error {
	id, orgID, err := s.announcementOrg(r, "admin")
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT r.user_id, u.display_name, d.name, r.read_at, r.acked_at
		FROM announcement_receipts r JOIN users u ON u.id = r.user_id
		LEFT JOIN org_members m ON m.org_id = ? AND m.user_id = r.user_id
		LEFT JOIN departments d ON d.id = m.department_id
		WHERE r.announcement_id = ?
		ORDER BY CASE WHEN r.read_at IS NULL THEN 0 WHEN r.acked_at IS NULL THEN 1 ELSE 2 END, u.display_name`, orgID, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []receiptDTO{}
	for rows.Next() {
		var x receiptDTO
		var dep sql.NullString
		var read, acked sql.NullInt64
		if err := rows.Scan(&x.UserID, &x.Name, &dep, &read, &acked); err != nil {
			return err
		}
		x.DepartmentName = nullable(dep)
		if read.Valid {
			x.ReadAt = &read.Int64
		}
		if acked.Valid {
			x.AckedAt = &acked.Int64
		}
		out = append(out, x)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) nudgeAnnouncement(w http.ResponseWriter, r *http.Request) error {
	id, orgID, err := s.announcementOrg(r, "admin")
	if err != nil {
		return err
	}
	if !s.msgLimiter.allow("ann-nudge:"+id, 5) {
		return errf(429, "rate_limited", "ส่งเตือนซ้ำถี่เกินไป กรุณารอสักครู่")
	}
	ctx := r.Context()
	var title, body string
	var requireAck bool
	if err := s.DB.QueryRow(ctx, `SELECT title, body, require_ack FROM announcements WHERE id = ? AND deleted_at IS NULL`, id).Scan(&title, &body, &requireAck); err != nil {
		return err
	}
	q := `SELECT r.user_id FROM announcement_receipts r JOIN users u ON u.id = r.user_id WHERE r.announcement_id = ? AND u.disabled = FALSE AND `
	if requireAck {
		q += `r.acked_at IS NULL`
	} else {
		q += `r.read_at IS NULL`
	}
	rows, err := s.DB.Query(ctx, q, id)
	if err != nil {
		return err
	}
	defer rows.Close()
	pending := []string{}
	for rows.Next() {
		var uid string
		if err := rows.Scan(&uid); err != nil {
			return err
		}
		pending = append(pending, uid)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(pending) > 0 {
		prefix := "เตือนซ้ำ · กรุณาอ่าน: "
		if requireAck {
			prefix = "เตือนซ้ำ · กรุณากดรับทราบ: "
		}
		s.notify(ctx, pending, "announcement.new", prefix+clip(title, 70), clip(strings.TrimSpace(body), 140), map[string]string{"announcementId": id, "orgId": orgID})
		s.audit(ctx, s.DB, r, orgID, "announcement.nudge", id, clip(title, 80))
	}
	writeJSON(w, 200, map[string]int{"nudged": len(pending)})
	return nil
}

func (s *Server) updateAnnouncement(w http.ResponseWriter, r *http.Request) error {
	id, orgID, err := s.announcementOrg(r, "admin")
	if err != nil {
		return err
	}
	var in struct {
		Pinned *bool `json:"pinned"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Pinned != nil {
		if _, err := s.DB.Exec(r.Context(), `UPDATE announcements SET pinned = ? WHERE id = ?`, *in.Pinned, id); err != nil {
			return err
		}
		s.audit(r.Context(), s.DB, r, orgID, "announcement.pin", id, boolText(*in.Pinned))
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) deleteAnnouncement(w http.ResponseWriter, r *http.Request) error {
	id, orgID, err := s.announcementOrg(r, "admin")
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE announcements SET deleted_at = ? WHERE id = ?`, now(), id); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, orgID, "announcement.delete", id, "")
	w.WriteHeader(204)
	return nil
}

func boolText(b bool) string {
	if b {
		return "true"
	}
	return "false"
}
