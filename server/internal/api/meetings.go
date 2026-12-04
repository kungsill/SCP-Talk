package api

import (
	"context"
	"database/sql"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"scptalk/server/internal/db"
)

type participantDTO struct {
	UserID      string  `json:"userId"`
	DisplayName string  `json:"displayName"`
	Response    string  `json:"response"`
	Role        string  `json:"role"` // member | cohost (the organizer is always host)
	AvatarID    *string `json:"avatarFileId,omitempty"`
}

type meetingDTO struct {
	ID            string           `json:"id"`
	OrgID         string           `json:"orgId"`
	OrganizerID   string           `json:"organizerId"`
	OrganizerName string           `json:"organizerName"`
	Title         string           `json:"title"`
	Description   string           `json:"description"`
	Location      string           `json:"location"`
	OnlineURL     string           `json:"onlineUrl"`
	StartAt       int64            `json:"startAt"`
	EndAt         int64            `json:"endAt"`
	Status        string           `json:"status"`
	RoomClosed    bool             `json:"roomClosed"` // host ended the meeting room
	LobbyEnabled  bool             `json:"lobbyEnabled"`
	Locked        bool             `json:"locked"`
	ScreenShare   string           `json:"screenShare"` // all | hosts
	Transcribe    bool             `json:"transcribe"`  // the organizer allows speech to be turned into text for the meeting record
	// AILinked: someone invited has connected their own AI app (/mcp), the
	// reason to turn speech into text. Until then nobody's speech is
	// transcribed and the room shows nothing about it.
	AILinked     bool             `json:"aiLinked"`
	MyResponse    string           `json:"myResponse"`
	Participants  []participantDTO `json:"participants"`
}

func (s *Server) loadMeeting(ctx context.Context, q db.Querier, id, uid string) (*meetingDTO, error) {
	m := &meetingDTO{}
	var closed sql.NullInt64
	err := q.QueryRow(ctx, `SELECT m.id, m.org_id, m.organizer_id, u.display_name, m.title, m.description, m.location, m.online_url, m.start_at, m.end_at, m.status, m.room_closed_at,
		m.lobby_enabled, m.room_locked, m.screen_share, m.transcribe
		FROM meetings m JOIN users u ON u.id = m.organizer_id WHERE m.id = ?`, id).
		Scan(&m.ID, &m.OrgID, &m.OrganizerID, &m.OrganizerName, &m.Title, &m.Description, &m.Location, &m.OnlineURL, &m.StartAt, &m.EndAt, &m.Status, &closed,
			&m.LobbyEnabled, &m.Locked, &m.ScreenShare, &m.Transcribe)
	m.RoomClosed = closed.Valid
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(ctx, `SELECT p.user_id, u.display_name, p.response, p.role, u.avatar_file_id FROM meeting_participants p JOIN users u ON u.id = p.user_id WHERE p.meeting_id = ? ORDER BY u.display_name`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	visible := false
	for rows.Next() {
		var p participantDTO
		var avatar sql.NullString
		if err := rows.Scan(&p.UserID, &p.DisplayName, &p.Response, &p.Role, &avatar); err != nil {
			return nil, err
		}
		if avatar.Valid {
			p.AvatarID = &avatar.String
		}
		if p.UserID == uid {
			m.MyResponse = p.Response
			visible = true
		}
		m.Participants = append(m.Participants, p)
	}
	if !visible {
		return nil, errNotFound
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if m.AILinked, err = s.meetingAILinked(ctx, q, id); err != nil {
		return nil, err
	}
	return m, nil
}

// meetingAILinked: does anyone invited (the organizer included) have an AI
// app connected through /mcp right now? Without the meeting site there is no
// /mcp, so nobody can.
func (s *Server) meetingAILinked(ctx context.Context, q db.Querier, meetingID string) (bool, error) {
	if s.mcpURL() == "" {
		return false, nil
	}
	var n int
	err := q.QueryRow(ctx, `SELECT COUNT(*) FROM mcp_tokens t JOIN meeting_participants p ON p.user_id = t.user_id
		WHERE p.meeting_id = ? AND t.revoked_at IS NULL AND t.refresh_expires_at > ?`, meetingID, now()).Scan(&n)
	return n > 0, err
}

type meetingInput struct {
	OrgID          *string   `json:"orgId"`
	Title          *string   `json:"title"`
	Description    *string   `json:"description"`
	Location       *string   `json:"location"`
	OnlineURL      *string   `json:"onlineUrl"`
	StartAt        *int64    `json:"startAt"`
	EndAt          *int64    `json:"endAt"`
	ParticipantIDs *[]string `json:"participantIds"`
	LobbyEnabled   *bool     `json:"lobbyEnabled"`
	// CohostIDs, when given, is the whole set of co-hosts: invited people who
	// share the host controls, so the meeting can run without the organizer.
	CohostIDs *[]string `json:"cohostIds"`
}

// cohostSet checks that the chosen co-hosts are among those invited; the
// organizer is always the host and is skipped.
func cohostSet(ids []string, organizer string, invited []string) (map[string]bool, error) {
	in := map[string]bool{}
	for _, p := range invited {
		in[p] = true
	}
	out := map[string]bool{}
	for _, id := range uniq(ids, organizer) {
		if !in[id] {
			return nil, badRequest("โฮสต์ร่วมต้องเป็นคนที่เชิญเข้าประชุม")
		}
		out[id] = true
	}
	return out, nil
}

func roleOf(cohosts map[string]bool, uid string) string {
	if cohosts[uid] {
		return "cohost"
	}
	return "member"
}

func validURL(u string) bool {
	if u == "" {
		return true
	}
	p, err := url.Parse(u)
	return err == nil && (p.Scheme == "https" || p.Scheme == "http") && p.Host != ""
}

func (s *Server) createMeeting(w http.ResponseWriter, r *http.Request) error {
	var in meetingInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.OrgID == nil || in.Title == nil || in.StartAt == nil || in.EndAt == nil {
		return badRequest("ต้องระบุ orgId, title, startAt, endAt")
	}
	if _, err := s.requireOrg(r, *in.OrgID, "member"); err != nil {
		return err
	}
	title := clip(*in.Title, 150)
	if title == "" {
		return badRequest("กรุณาระบุหัวข้อการประชุม")
	}
	if *in.EndAt <= *in.StartAt {
		return badRequest("เวลาสิ้นสุดต้องหลังเวลาเริ่ม")
	}
	if *in.EndAt-*in.StartAt > int64(24*time.Hour/time.Millisecond) {
		return badRequest("การประชุมยาวได้ไม่เกิน 24 ชั่วโมง")
	}
	str := func(p *string, n int) string {
		if p == nil {
			return ""
		}
		return clip(*p, n)
	}
	online := str(in.OnlineURL, 500)
	if !validURL(online) {
		return badRequest("ลิงก์ห้องประชุมต้องขึ้นต้นด้วย http:// หรือ https://")
	}
	me := userID(r)
	var parts []string
	if in.ParticipantIDs != nil {
		parts = uniq(*in.ParticipantIDs, me)
	}
	ctx := r.Context()
	if err := s.validateOrgUsers(ctx, s.DB, *in.OrgID, parts); err != nil {
		return err
	}
	var cohosts map[string]bool
	if in.CohostIDs != nil {
		c, cerr := cohostSet(*in.CohostIDs, me, parts)
		if cerr != nil {
			return cerr
		}
		cohosts = c
	}
	id := newID()
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		t := now()
		if _, err := tx.Exec(ctx, `INSERT INTO meetings (id, org_id, organizer_id, title, description, location, online_url, start_at, end_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, *in.OrgID, me, title, str(in.Description, 4000), str(in.Location, 200), online, *in.StartAt, *in.EndAt, t, t); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO meeting_participants (meeting_id, user_id, response, responded_at) VALUES (?, ?, 'accepted', ?)`, id, me, t); err != nil {
			return err
		}
		if in.LobbyEnabled != nil && *in.LobbyEnabled {
			if _, err := tx.Exec(ctx, `UPDATE meetings SET lobby_enabled = TRUE WHERE id = ?`, id); err != nil {
				return err
			}
		}
		for _, p := range parts {
			if _, err := tx.Exec(ctx, `INSERT INTO meeting_participants (meeting_id, user_id, role) VALUES (?, ?, ?)`, id, p, roleOf(cohosts, p)); err != nil {
				return err
			}
		}
		s.audit(ctx, tx, r, *in.OrgID, "meeting.create", id, title)
		return nil
	})
	if err != nil {
		return err
	}
	m, err := s.loadMeeting(ctx, s.DB, id, me)
	if err != nil {
		return err
	}
	s.notify(ctx, parts, "meeting.invited", "เชิญเข้าร่วมประชุม", m.OrganizerName+" เชิญคุณเข้าร่วม \""+title+"\" "+fmtTime(m.StartAt), map[string]string{"meetingId": id})
	s.Pub.To(ctx, append(parts, me), "meeting.updated", map[string]string{"meetingId": id})
	writeJSON(w, 201, m)
	return nil
}

var bangkok = func() *time.Location {
	if l, err := time.LoadLocation("Asia/Bangkok"); err == nil {
		return l
	}
	return time.FixedZone("ICT", 7*3600)
}()

func fmtTime(ms int64) string {
	return time.UnixMilli(ms).In(bangkok).Format("02/01/2006 15:04")
}

func (s *Server) listMeetings(w http.ResponseWriter, r *http.Request) error {
	qp := r.URL.Query()
	from, _ := strconv.ParseInt(qp.Get("from"), 10, 64)
	to, _ := strconv.ParseInt(qp.Get("to"), 10, 64)
	if from <= 0 {
		from = time.Now().Add(-24 * time.Hour).UnixMilli()
	}
	if to <= 0 {
		to = time.UnixMilli(from).Add(90 * 24 * time.Hour).UnixMilli()
	}
	ids, err := queryStrings(r.Context(), s.DB, `SELECT m.id FROM meetings m JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = ?
		WHERE m.end_at >= ? AND m.start_at <= ? ORDER BY m.start_at LIMIT 500`, userID(r), from, to)
	if err != nil {
		return err
	}
	out := []*meetingDTO{}
	for _, id := range ids {
		m, err := s.loadMeeting(r.Context(), s.DB, id, userID(r))
		if err != nil {
			return err
		}
		out = append(out, m)
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) getMeeting(w http.ResponseWriter, r *http.Request) error {
	m, err := s.loadMeeting(r.Context(), s.DB, r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	writeJSON(w, 200, m)
	return nil
}

func (s *Server) updateMeeting(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id := r.PathValue("id")
	m, err := s.loadMeeting(ctx, s.DB, id, userID(r))
	if err != nil {
		return err
	}
	if m.OrganizerID != userID(r) {
		return errf(403, "forbidden", "แก้ไขได้เฉพาะผู้จัดการประชุม")
	}
	if m.Status == "cancelled" {
		return badRequest("การประชุมถูกยกเลิกแล้ว")
	}
	var in meetingInput
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.OrgID != nil && *in.OrgID != m.OrgID {
		return badRequest("เปลี่ยนองค์กรของการประชุมไม่ได้")
	}
	start, end := m.StartAt, m.EndAt
	if in.StartAt != nil {
		start = *in.StartAt
	}
	if in.EndAt != nil {
		end = *in.EndAt
	}
	if end <= start {
		return badRequest("เวลาสิ้นสุดต้องหลังเวลาเริ่ม")
	}
	if in.OnlineURL != nil && !validURL(strings.TrimSpace(*in.OnlineURL)) {
		return badRequest("ลิงก์ห้องประชุมไม่ถูกต้อง")
	}
	var newParts []string
	if in.ParticipantIDs != nil {
		newParts = uniq(*in.ParticipantIDs, userID(r))
		if err := s.validateOrgUsers(ctx, s.DB, m.OrgID, newParts); err != nil {
			return err
		}
	}
	var cohosts map[string]bool
	if in.CohostIDs != nil {
		invited := newParts
		if in.ParticipantIDs == nil {
			for _, p := range m.Participants {
				invited = append(invited, p.UserID)
			}
		}
		c, cerr := cohostSet(*in.CohostIDs, m.OrganizerID, invited)
		if cerr != nil {
			return cerr
		}
		cohosts = c
	}
	timeChanged := start != m.StartAt || end != m.EndAt
	var added, removed []string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		set := func(col string, v any) error {
			_, err := tx.Exec(ctx, `UPDATE meetings SET `+col+` = ?, updated_at = ? WHERE id = ?`, v, now(), id)
			return err
		}
		if in.Title != nil {
			t := clip(*in.Title, 150)
			if t == "" {
				return badRequest("กรุณาระบุหัวข้อการประชุม")
			}
			if err := set("title", t); err != nil {
				return err
			}
		}
		if in.Description != nil {
			if err := set("description", clip(*in.Description, 4000)); err != nil {
				return err
			}
		}
		if in.LobbyEnabled != nil {
			if err := set("lobby_enabled", *in.LobbyEnabled); err != nil {
				return err
			}
		}
		if in.Location != nil {
			if err := set("location", clip(*in.Location, 200)); err != nil {
				return err
			}
		}
		if in.OnlineURL != nil {
			if err := set("online_url", clip(*in.OnlineURL, 500)); err != nil {
				return err
			}
		}
		if timeChanged {
			if _, err := tx.Exec(ctx, `UPDATE meetings SET start_at = ?, end_at = ?, reminder_sent = FALSE, updated_at = ? WHERE id = ?`, start, end, now(), id); err != nil {
				return err
			}
		}
		if in.ParticipantIDs != nil {
			keep := map[string]bool{userID(r): true}
			for _, p := range newParts {
				keep[p] = true
			}
			existing := map[string]bool{}
			for _, p := range m.Participants {
				existing[p.UserID] = true
				if !keep[p.UserID] {
					if _, err := tx.Exec(ctx, `DELETE FROM meeting_participants WHERE meeting_id = ? AND user_id = ?`, id, p.UserID); err != nil {
						return err
					}
					removed = append(removed, p.UserID)
				}
			}
			for _, p := range newParts {
				if !existing[p] {
					if _, err := tx.Exec(ctx, `INSERT INTO meeting_participants (meeting_id, user_id, role) VALUES (?, ?, ?)`, id, p, roleOf(cohosts, p)); err != nil {
						return err
					}
					added = append(added, p)
				}
			}
		}
		if cohosts != nil {
			if _, err := tx.Exec(ctx, `UPDATE meeting_participants SET role = 'member' WHERE meeting_id = ? AND user_id <> ?`, id, m.OrganizerID); err != nil {
				return err
			}
			for c := range cohosts {
				if _, err := tx.Exec(ctx, `UPDATE meeting_participants SET role = 'cohost' WHERE meeting_id = ? AND user_id = ?`, id, c); err != nil {
					return err
				}
			}
		}
		s.audit(ctx, tx, r, m.OrgID, "meeting.update", id, "")
		return nil
	})
	if err != nil {
		return err
	}
	updated, err := s.loadMeeting(ctx, s.DB, id, userID(r))
	if err != nil {
		return err
	}
	s.evictAsync(map[string][]string{id: removed}) // uninvited people leave a live room now
	if cohosts != nil {
		s.applyPermissionsAsync(id) // a live room picks up the new co-hosts' rights
	}
	var everyone, others []string
	addedSet := map[string]bool{}
	for _, a := range added {
		addedSet[a] = true
	}
	for _, p := range updated.Participants {
		everyone = append(everyone, p.UserID)
		if p.UserID != userID(r) && !addedSet[p.UserID] {
			others = append(others, p.UserID)
		}
	}
	if len(added) > 0 {
		s.notify(ctx, added, "meeting.invited", "เชิญเข้าร่วมประชุม", updated.OrganizerName+" เชิญคุณเข้าร่วม \""+updated.Title+"\" "+fmtTime(updated.StartAt), map[string]string{"meetingId": id})
	}
	if len(others) > 0 {
		body := "มีการแก้ไขรายละเอียดการประชุม \"" + updated.Title + "\""
		if timeChanged {
			body = "เลื่อนการประชุม \"" + updated.Title + "\" เป็น " + fmtTime(updated.StartAt)
		}
		s.notify(ctx, others, "meeting.updated", "การประชุมมีการเปลี่ยนแปลง", body, map[string]string{"meetingId": id})
	}
	s.Pub.To(ctx, append(everyone, m.ParticipantIDs()...), "meeting.updated", map[string]string{"meetingId": id})
	writeJSON(w, 200, updated)
	return nil
}

func (m *meetingDTO) ParticipantIDs() []string {
	out := make([]string, 0, len(m.Participants))
	for _, p := range m.Participants {
		out = append(out, p.UserID)
	}
	return out
}

func (s *Server) respondMeeting(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Response string `json:"response"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	switch in.Response {
	case "accepted", "declined", "tentative":
	default:
		return badRequest("คำตอบต้องเป็น accepted, declined หรือ tentative")
	}
	ctx := r.Context()
	id := r.PathValue("id")
	m, err := s.loadMeeting(ctx, s.DB, id, userID(r))
	if err != nil {
		return err
	}
	if m.Status == "cancelled" {
		return badRequest("การประชุมถูกยกเลิกแล้ว")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE meeting_participants SET response = ?, responded_at = ? WHERE meeting_id = ? AND user_id = ?`, in.Response, now(), id, userID(r)); err != nil {
		return err
	}
	if m.OrganizerID != userID(r) {
		label := map[string]string{"accepted": "ตอบรับ", "declined": "ปฏิเสธ", "tentative": "อาจเข้าร่วม"}[in.Response]
		s.notify(ctx, []string{m.OrganizerID}, "meeting.response", "มีการตอบกลับการประชุม",
			s.displayNames(ctx, []string{userID(r)})+" "+label+" การประชุม \""+m.Title+"\"", map[string]string{"meetingId": id})
	}
	s.Pub.To(ctx, m.ParticipantIDs(), "meeting.updated", map[string]string{"meetingId": id})
	return s.getMeeting(w, r)
}

func (s *Server) cancelMeeting(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	id := r.PathValue("id")
	m, err := s.loadMeeting(ctx, s.DB, id, userID(r))
	if err != nil {
		return err
	}
	if m.OrganizerID != userID(r) {
		return errf(403, "forbidden", "ยกเลิกได้เฉพาะผู้จัดการประชุม")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE meetings SET status = 'cancelled', updated_at = ? WHERE id = ?`, now(), id); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.cancel", id, m.Title)
	s.closeRoomAsync(id)
	var others []string
	for _, p := range m.Participants {
		if p.UserID != userID(r) {
			others = append(others, p.UserID)
		}
	}
	s.notify(ctx, others, "meeting.cancelled", "ยกเลิกการประชุม", "การประชุม \""+m.Title+"\" "+fmtTime(m.StartAt)+" ถูกยกเลิก", map[string]string{"meetingId": id})
	s.Pub.To(ctx, m.ParticipantIDs(), "meeting.updated", map[string]string{"meetingId": id})
	return s.getMeeting(w, r)
}

// RunScheduler sends meeting reminders and prunes stale data until ctx ends.
// Safe with several instances: a reminder is claimed with a conditional UPDATE.
func (s *Server) RunScheduler(ctx context.Context) {
	t := time.NewTicker(30 * time.Second)
	defer t.Stop()
	cleanupEvery := 0
	for {
		s.sendReminders(ctx)
		s.taskReminders(ctx)
		if cleanupEvery%120 == 0 { // ~hourly
			s.cleanup(ctx)
		}
		cleanupEvery++
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// RunRemindersOnce runs one reminder pass (used by tests and ops tooling).
func (s *Server) RunRemindersOnce(ctx context.Context) { s.sendReminders(ctx) }

func (s *Server) sendReminders(ctx context.Context) {
	horizon := time.Now().Add(s.Cfg.ReminderLead).UnixMilli()
	ids, err := queryStrings(ctx, s.DB, `SELECT id FROM meetings WHERE status = 'scheduled' AND reminder_sent = FALSE AND start_at <= ? AND start_at > ?`, horizon, now()-60_000)
	if err != nil {
		s.Log.Error("reminder query", "err", err)
		return
	}
	for _, id := range ids {
		res, err := s.DB.Exec(ctx, `UPDATE meetings SET reminder_sent = TRUE WHERE id = ? AND reminder_sent = FALSE`, id)
		if err != nil {
			continue
		}
		if n, _ := res.RowsAffected(); n == 0 {
			continue // another instance claimed it
		}
		var title string
		var start int64
		if s.DB.QueryRow(ctx, `SELECT title, start_at FROM meetings WHERE id = ?`, id).Scan(&title, &start) != nil {
			continue
		}
		users, err := queryStrings(ctx, s.DB, `SELECT user_id FROM meeting_participants WHERE meeting_id = ? AND response <> 'declined'`, id)
		if err != nil {
			continue
		}
		mins := int(time.Until(time.UnixMilli(start)).Round(time.Minute).Minutes())
		body := "\"" + title + "\" จะเริ่มเวลา " + fmtTime(start)
		if mins > 0 {
			body += " (อีก " + strconv.Itoa(mins) + " นาที)"
		}
		s.notify(ctx, users, "meeting.reminder", "ใกล้ถึงเวลาประชุม", body, map[string]string{"meetingId": id})
	}
}

// RunCleanupOnce runs one maintenance pass (tests and ops tooling).
func (s *Server) RunCleanupOnce(ctx context.Context) { s.cleanup(ctx) }

func (s *Server) cleanup(ctx context.Context) {
	cut := time.Now().Add(-7 * 24 * time.Hour).UnixMilli()
	_, _ = s.DB.Exec(ctx, `DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)`, now(), cut)
	_, _ = s.DB.Exec(ctx, `DELETE FROM rt_events WHERE created_at < ?`, time.Now().Add(-10*time.Minute).UnixMilli())
	// Evaluation room: results and finished runs are kept 90 days.
	evalCut := time.Now().AddDate(0, 0, -90).UnixMilli()
	_, _ = s.DB.Exec(ctx, `DELETE FROM eval_results WHERE created_at < ?`, evalCut)
	_, _ = s.DB.Exec(ctx, `DELETE FROM eval_runs WHERE created_at < ? AND status IN ('done', 'stopped', 'failed')`, evalCut)
	// Orphan uploads never attached to a message after 24h.
	orphanCut := time.Now().Add(-24 * time.Hour).UnixMilli()
	rows, err := s.DB.Query(ctx, `SELECT f.id FROM files f WHERE f.deleted_at IS NULL AND f.org_id IS NULL AND f.created_at < ?
		AND f.name NOT IN ('face-enroll.jpg', 'attendance.jpg', 'chat-background')
		AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.file_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM users u WHERE u.avatar_file_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM files v WHERE v.thumb_file_id = f.id AND v.deleted_at IS NULL)
		AND NOT EXISTS (SELECT 1 FROM announcement_files af WHERE af.file_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM wiki_space_files sf WHERE sf.file_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM kb_documents kd WHERE kd.file_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM face_enrollments fe WHERE fe.photo_file_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM attendance_records ar WHERE ar.photo_file_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM conv_album_photos ap WHERE ap.file_id = f.id)
		AND NOT EXISTS (SELECT 1 FROM conv_notes cn WHERE cn.files LIKE '%' || f.id || '%')`, orphanCut)
	if err != nil {
		return
	}
	var orphans []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			orphans = append(orphans, id)
		}
	}
	rows.Close()
	for _, id := range orphans {
		_, _ = s.DB.Exec(ctx, `UPDATE files SET deleted_at = ? WHERE id = ?`, now(), id)
		s.removeStoredFile(ctx, id)
	}
	_, _ = s.DB.Exec(ctx, `DELETE FROM qr_logins WHERE expires_at < ?`, now())
	_, _ = s.DB.Exec(ctx, `DELETE FROM web_handoffs WHERE expires_at < ?`, now())
	_, _ = s.DB.Exec(ctx, `DELETE FROM oauth_requests WHERE expires_at < ?`, now())
	_, _ = s.DB.Exec(ctx, `DELETE FROM oauth_codes WHERE expires_at < ?`, now()-24*3600_000)
	_, _ = s.DB.Exec(ctx, `DELETE FROM mcp_tokens WHERE refresh_expires_at < ? OR revoked_at < ?`, now(), now()-30*24*3600_000)
	s.pruneMediaEvents(ctx)
	s.purgeOldTrash(ctx)
	_, _ = s.DB.Exec(ctx, `DELETE FROM doc_presence WHERE seen_at < ?`, time.Now().Add(-time.Hour).UnixMilli())
	_, _ = s.DB.Exec(ctx, `DELETE FROM sms_challenges WHERE expires_at < ?`, now())
}
