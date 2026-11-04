package api

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"scptalk/server/internal/db"
)

func (s *Server) listOrgFiles(w http.ResponseWriter, r *http.Request) error {
	org := r.PathValue("id")
	if _, err := s.requireOrg(r, org, "member"); err != nil {
		return err
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	term := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(strings.ToLower(q)) + "%"
	rows, err := s.DB.Query(r.Context(), `SELECT id,name,mime,size,uploader_id,created_at FROM files WHERE org_id = ? AND deleted_at IS NULL AND LOWER(name) LIKE ? ESCAPE '!' ORDER BY created_at DESC,id LIMIT 500`, org, term)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, name, mime, uploader string
		var size, created int64
		if err := rows.Scan(&id, &name, &mime, &size, &uploader, &created); err != nil {
			return err
		}
		out = append(out, map[string]any{"id": id, "name": name, "mime": mime, "size": size, "uploaderId": uploader, "createdAt": created})
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}
func (s *Server) editOrgFile(w http.ResponseWriter, r *http.Request) error {
	f, err := s.authorizeFile(r)
	if err != nil {
		return err
	}
	if !f.OrgID.Valid {
		return badRequest("ใช้ได้เฉพาะไฟล์องค์กร")
	}
	role, err := orgRole(r.Context(), s.DB, f.OrgID.String, userID(r))
	if err != nil {
		return err
	}
	if f.Uploader != userID(r) && roleRank[role] < roleRank["admin"] {
		return errForbidden
	}
	if r.Method == "DELETE" {
		_, err = s.DB.Exec(r.Context(), `UPDATE files SET deleted_at = ? WHERE id = ?`, now(), f.ID)
		if err != nil {
			return err
		}
		s.removeStoredFile(r.Context(), f.ID)
		s.audit(r.Context(), s.DB, r, f.OrgID.String, "drive.delete", f.ID, f.Name)
		w.WriteHeader(204)
		return nil
	}
	var in struct {
		Name string `json:"name"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	name := sanitizeFilename(in.Name)
	if strings.TrimSpace(in.Name) == "" {
		return badRequest("กรุณาระบุชื่อไฟล์")
	}
	_, err = s.DB.Exec(r.Context(), `UPDATE files SET name = ? WHERE id = ?`, name, f.ID)
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, f.OrgID.String, "drive.rename", f.ID, name)
	w.WriteHeader(204)
	return nil
}

type calendarEvent struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Location    string `json:"location"`
	StartAt     int64  `json:"startAt"`
	EndAt       int64  `json:"endAt"`
}

func (s *Server) listCalendar(w http.ResponseWriter, r *http.Request) error {
	from, _ := strconv.ParseInt(r.URL.Query().Get("from"), 10, 64)
	to, _ := strconv.ParseInt(r.URL.Query().Get("to"), 10, 64)
	if to <= from || to-from > 366*86400000 {
		return badRequest("เลือกช่วงปฏิทินไม่เกิน 1 ปี")
	}
	rows, err := s.DB.Query(r.Context(), `SELECT id,title,description,location,start_at,end_at FROM calendar_events WHERE user_id = ? AND start_at < ? AND end_at > ? ORDER BY start_at LIMIT 2000`, userID(r), to, from)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []calendarEvent{}
	for rows.Next() {
		var e calendarEvent
		if err := rows.Scan(&e.ID, &e.Title, &e.Description, &e.Location, &e.StartAt, &e.EndAt); err != nil {
			return err
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}
func (s *Server) saveCalendar(w http.ResponseWriter, r *http.Request) error {
	id := r.PathValue("id")
	if r.Method == "DELETE" {
		res, err := s.DB.Exec(r.Context(), `DELETE FROM calendar_events WHERE id = ? AND user_id = ?`, id, userID(r))
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return errNotFound
		}
		w.WriteHeader(204)
		return nil
	}
	var e calendarEvent
	if err := decode(r, &e); err != nil {
		return err
	}
	e.Title = clip(e.Title, 200)
	e.Description = clip(e.Description, 5000)
	e.Location = clip(e.Location, 500)
	if e.Title == "" || e.EndAt <= e.StartAt || e.EndAt-e.StartAt > 366*86400000 {
		return badRequest("กรุณาระบุชื่อและช่วงเวลาที่ถูกต้อง")
	}
	status := 200
	if id == "" {
		status = 201
		id = newID()
		_, err := s.DB.Exec(r.Context(), `INSERT INTO calendar_events (id,user_id,title,description,location,start_at,end_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`, id, userID(r), e.Title, e.Description, e.Location, e.StartAt, e.EndAt, now(), now())
		if err != nil {
			return err
		}
	} else {
		res, err := s.DB.Exec(r.Context(), `UPDATE calendar_events SET title = ?,description = ?,location = ?,start_at = ?,end_at = ?,updated_at = ? WHERE id = ? AND user_id = ?`, e.Title, e.Description, e.Location, e.StartAt, e.EndAt, now(), id, userID(r))
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return errNotFound
		}
	}
	e.ID = id
	writeJSON(w, status, e)
	return nil
}
func (s *Server) createVideo(w http.ResponseWriter, r *http.Request) error {
	if s.Cfg.VideoURL == "" {
		return errf(503, "video_unconfigured", "ยังไม่ได้ตั้งค่าเซิร์ฟเวอร์ประชุม")
	}
	base, err := url.Parse(s.Cfg.VideoURL)
	if err != nil || base.Scheme != "https" || base.Host == "" || base.User != nil {
		return errf(503, "video_unconfigured", "URL ประชุมต้องเป็น HTTPS")
	}
	id := r.PathValue("id")
	var organizer, status string
	if err := s.DB.QueryRow(r.Context(), `SELECT organizer_id,status FROM meetings WHERE id = ?`, id).Scan(&organizer, &status); err != nil {
		return err
	}
	if organizer != userID(r) {
		return errForbidden
	}
	if status != "scheduled" {
		return badRequest("การประชุมถูกยกเลิกแล้ว")
	}
	var link string
	err = s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		// Conditional update keeps a single room if organizers retry concurrently.
		generated := strings.TrimRight(s.Cfg.VideoURL, "/") + "/scp-" + randomToken()
		if _, err := tx.Exec(r.Context(), `UPDATE meetings SET online_url = ?,updated_at = ? WHERE id = ? AND online_url = ''`, generated, now(), id); err != nil {
			return err
		}
		return tx.QueryRow(r.Context(), `SELECT online_url FROM meetings WHERE id = ?`, id).Scan(&link)
	})
	if err != nil {
		return err
	}
	writeJSON(w, 200, map[string]string{"url": link})
	return nil
}
