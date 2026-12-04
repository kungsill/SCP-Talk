package api

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/auth"
)

// Guests: people outside the organization (another hospital, a speaker, a
// vendor) join one meeting through a link. They give a name and wait for a
// host to let them in, unless a host turned on "auto admit" for the link (no
// host stays in the room). They can only be in that meeting's room, and the
// link stops working when the meeting ends or the organizer turns it off.

const (
	guestIdentityPrefix = "guest-"
	maxGuestsPerMeeting = 100
	maxGuestName        = 60
)

type guestLinkDTO struct {
	Enabled bool `json:"enabled"`
	// AutoAdmit lets guests with the link in without a host's approval.
	AutoAdmit bool   `json:"autoAdmit"`
	Token     string `json:"token,omitempty"`
	URL       string `json:"url,omitempty"` // on the public address, so it works from outside
	Waiting   int    `json:"waiting"`
	InRoom    int    `json:"admitted"`
}

func (s *Server) guestLinkInfo(ctx context.Context, meetingID string) (guestLinkDTO, error) {
	var out guestLinkDTO
	err := s.DB.QueryRow(ctx, `SELECT token, auto_admit FROM meeting_guest_links WHERE meeting_id = ?`, meetingID).Scan(&out.Token, &out.AutoAdmit)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	out.Enabled = out.Token != ""
	if out.Enabled && s.Cfg.PublicURL != "" {
		out.URL = strings.TrimRight(s.Cfg.PublicURL, "/") + "/g/" + out.Token
	}
	_ = s.DB.QueryRow(ctx, `SELECT COALESCE(SUM(CASE WHEN status = 'waiting' THEN 1 ELSE 0 END), 0), COALESCE(SUM(CASE WHEN status = 'admitted' THEN 1 ELSE 0 END), 0)
		FROM meeting_guests WHERE meeting_id = ?`, meetingID).Scan(&out.Waiting, &out.InRoom)
	return out, nil
}

// GET /api/v1/meetings/{id}/guest-link (hosts)
func (s *Server) getGuestLink(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	out, err := s.guestLinkInfo(r.Context(), m.ID)
	if err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

// POST /api/v1/meetings/{id}/guest-link (hosts): turn guest access on.
func (s *Server) createGuestLink(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	if m.Status == "cancelled" || m.RoomClosed {
		return errf(409, "meeting_ended", "การประชุมนี้จบหรือถูกยกเลิกแล้ว")
	}
	ctx := r.Context()
	if _, err := s.DB.Exec(ctx, `INSERT INTO meeting_guest_links (meeting_id, token, created_by, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (meeting_id) DO NOTHING`,
		m.ID, randomToken()[:24], userID(r), now()); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.guest_link_on", m.ID, "")
	out, err := s.guestLinkInfo(ctx, m.ID)
	if err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

// PATCH /api/v1/meetings/{id}/guest-link (hosts) {autoAdmit}: guests come
// straight in, or wait for a host again. Turning it on lets in those waiting.
func (s *Server) updateGuestLink(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	var in struct {
		AutoAdmit *bool `json:"autoAdmit"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.AutoAdmit == nil {
		return badRequest("ไม่มีการเปลี่ยนแปลง")
	}
	ctx := r.Context()
	res, err := s.DB.Exec(ctx, `UPDATE meeting_guest_links SET auto_admit = ? WHERE meeting_id = ?`, *in.AutoAdmit, m.ID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errf(409, "guest_link_off", "ยังไม่ได้เปิดลิงก์สำหรับแขก")
	}
	action := "meeting.guest_auto_admit_off"
	if *in.AutoAdmit {
		action = "meeting.guest_auto_admit_on"
		if _, err := s.DB.Exec(ctx, `UPDATE meeting_guests SET status = 'admitted', decided_at = ?, decided_by = ? WHERE meeting_id = ? AND status = 'waiting'`, now(), userID(r), m.ID); err != nil {
			return err
		}
	}
	s.audit(ctx, s.DB, r, m.OrgID, action, m.ID, "")
	out, err := s.guestLinkInfo(ctx, m.ID)
	if err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

// DELETE /api/v1/meetings/{id}/guest-link (hosts): the link stops working,
// nobody waiting gets in and guests in the room are removed.
func (s *Server) deleteGuestLink(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	ctx := r.Context()
	if _, err := s.DB.Exec(ctx, `DELETE FROM meeting_guest_links WHERE meeting_id = ?`, m.ID); err != nil {
		return err
	}
	inRoom, _ := queryStrings(ctx, s.DB, `SELECT id FROM meeting_guests WHERE meeting_id = ? AND status = 'admitted'`, m.ID)
	if _, err := s.DB.Exec(ctx, `UPDATE meeting_guests SET status = 'denied', decided_at = ?, decided_by = ? WHERE meeting_id = ? AND status IN ('waiting', 'admitted')`, now(), userID(r), m.ID); err != nil {
		return err
	}
	for _, id := range inRoom {
		_ = s.removeFromRoom(ctx, m.ID, guestIdentityPrefix+id)
	}
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.guest_link_off", m.ID, "")
	w.WriteHeader(204)
	return nil
}

// meetingForGuest finds the meeting behind a guest link.
func (s *Server) meetingForGuest(ctx context.Context, token string) (*meetingDTO, error) {
	if len(token) < 16 || len(token) > 64 {
		return nil, errNotFound
	}
	var id string
	if err := s.DB.QueryRow(ctx, `SELECT meeting_id FROM meeting_guest_links WHERE token = ?`, token).Scan(&id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, errf(404, "not_found", "ลิงก์นี้ใช้ไม่ได้แล้ว ขอลิงก์ใหม่จากผู้จัดการประชุม")
		}
		return nil, err
	}
	return s.loadMeetingAny(ctx, id)
}

type guestMeetingDTO struct {
	Title     string `json:"title"`
	OrgName   string `json:"orgName"`
	Organizer string `json:"organizer"`
	StartAt   int64  `json:"startAt"`
	EndAt     int64  `json:"endAt"`
	State     string `json:"state"` // open | not_yet | ended | cancelled
	Transcribe bool  `json:"transcribe"`
	AILinked   bool  `json:"aiLinked"` // see meetingDTO.AILinked
}

func guestState(m *meetingDTO) string {
	t := time.Now()
	switch {
	case m.Status == "cancelled":
		return "cancelled"
	case m.RoomClosed || t.After(time.UnixMilli(m.EndAt).Add(joinLate)):
		return "ended"
	case t.Before(time.UnixMilli(m.StartAt).Add(-joinEarly)):
		return "not_yet"
	}
	return "open"
}

// GET /api/v1/guest/meetings/{token} (public)
func (s *Server) guestMeeting(w http.ResponseWriter, r *http.Request) error {
	if !s.limiter.allow("guest-info:"+s.clientIP(r), 120) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	ctx := r.Context()
	m, err := s.meetingForGuest(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	out := guestMeetingDTO{Title: m.Title, StartAt: m.StartAt, EndAt: m.EndAt, State: guestState(m), Transcribe: m.Transcribe, AILinked: m.AILinked}
	_ = s.DB.QueryRow(ctx, `SELECT name FROM organizations WHERE id = ?`, m.OrgID).Scan(&out.OrgName)
	for _, p := range m.Participants {
		if p.UserID == m.OrganizerID {
			out.Organizer = p.DisplayName
		}
	}
	writeJSON(w, 200, out)
	return nil
}

// POST /api/v1/guest/meetings/{token}/join (public)
//
//	first call  {name}              -> 202 {status: waiting, guestId, secret}
//	                                   (auto admit: 200 room pass with guestId, secret)
//	later calls {guestId, secret}   -> 202 waiting | 403 denied | 200 room pass
func (s *Server) guestJoin(w http.ResponseWriter, r *http.Request) error {
	if !s.mediaConfigured() {
		return errf(503, "media_unconfigured", "ยังไม่ได้ตั้งค่าเซิร์ฟเวอร์ประชุม")
	}
	var in struct {
		Name    string `json:"name"`
		GuestID string `json:"guestId"`
		Secret  string `json:"secret"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	ip := s.clientIP(r)
	m, err := s.meetingForGuest(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	switch guestState(m) {
	case "cancelled":
		return errf(409, "meeting_cancelled", "การประชุมนี้ถูกยกเลิกแล้ว")
	case "ended":
		return errf(409, "meeting_ended", "การประชุมนี้สิ้นสุดแล้ว")
	case "not_yet":
		return errf(409, "meeting_not_open", "ห้องประชุมจะเปิดก่อนเวลาเริ่ม 15 นาที ("+fmtTime(m.StartAt)+")")
	}

	if in.GuestID == "" {
		// A new guest asks to come in.
		if !s.limiter.allow("guest-join:"+ip, 10) {
			return errf(429, "rate_limited", "ขอเข้าร่วมบ่อยเกินไป รอสักครู่แล้วลองใหม่")
		}
		name := strings.Join(strings.Fields(in.Name), " ")
		if utf8.RuneCountInString(name) < 2 {
			return badRequest("กรุณาใส่ชื่อของคุณ")
		}
		name = clip(name, maxGuestName)
		if m.Locked {
			return errf(409, "meeting_locked", "ผู้จัดล็อกห้องประชุมไว้")
		}
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM meeting_guests WHERE meeting_id = ? AND status IN ('waiting', 'admitted')`, m.ID).Scan(&n); err != nil {
			return err
		}
		if n >= maxGuestsPerMeeting {
			return errf(409, "too_many_guests", "ห้องนี้มีแขกครบจำนวนแล้ว")
		}
		var autoAdmit bool
		if err := s.DB.QueryRow(ctx, `SELECT auto_admit FROM meeting_guest_links WHERE meeting_id = ?`, m.ID).Scan(&autoAdmit); err != nil {
			return err
		}
		id, secret := newID(), randomToken()
		if autoAdmit {
			// No host needed: the guest is let in at once (recorded as decided by nobody).
			if _, err := s.DB.Exec(ctx, `INSERT INTO meeting_guests (id, meeting_id, name, secret_hash, status, ip, requested_at, decided_at) VALUES (?, ?, ?, ?, 'admitted', ?, ?, ?)`,
				id, m.ID, name, auth.HashToken(secret), ip, now(), now()); err != nil {
				return err
			}
			return s.guestPass(w, m, id, secret, name)
		}
		if _, err := s.DB.Exec(ctx, `INSERT INTO meeting_guests (id, meeting_id, name, secret_hash, status, ip, requested_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?)`,
			id, m.ID, name, auth.HashToken(secret), ip, now()); err != nil {
			return err
		}
		s.notifyHostsLobby(ctx, m)
		writeJSON(w, 202, map[string]string{"status": "waiting", "guestId": id, "secret": secret})
		return nil
	}

	// A guest asks again: still waiting, let in, or not.
	if !s.limiter.allow("guest-poll:"+in.GuestID, 60) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	var name, hash, status string
	err = s.DB.QueryRow(ctx, `SELECT name, secret_hash, status FROM meeting_guests WHERE id = ? AND meeting_id = ?`, in.GuestID, m.ID).Scan(&name, &hash, &status)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && subtle.ConstantTimeCompare([]byte(hash), []byte(auth.HashToken(in.Secret))) != 1) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	switch status {
	case "waiting":
		writeJSON(w, 202, map[string]string{"status": "waiting", "guestId": in.GuestID, "secret": in.Secret})
		return nil
	case "denied":
		return errf(403, "admission_denied", "ผู้จัดไม่อนุญาตให้เข้าห้องประชุมนี้")
	}
	return s.guestPass(w, m, in.GuestID, in.Secret, name)
}

// guestPass hands an admitted guest the media pass for the meeting's room. The
// guest's id and secret come back too, so the page can rejoin after a reload.
func (s *Server) guestPass(w http.ResponseWriter, m *meetingDTO, guestID, secret, name string) error {
	room := roomNamePrefix + m.ID
	tok, exp, err := s.mediaToken(guestIdentityPrefix+guestID, name+" (แขก)", room, m.OrgID, "guest", m.allowedSources(""))
	if err != nil {
		return err
	}
	writeJSON(w, 200, map[string]any{"serverUrl": s.Cfg.LiveKitURL, "token": tok, "room": room, "identity": guestIdentityPrefix + guestID, "expiresAt": exp.UnixMilli(), "name": name,
		"guestId": guestID, "secret": secret})
	return nil
}

func (s *Server) notifyHostsLobby(ctx context.Context, m *meetingDTO) {
	var hosts []string
	for _, p := range m.Participants {
		if m.isHost(p.UserID) {
			hosts = append(hosts, p.UserID)
		}
	}
	s.Pub.To(ctx, hosts, "meeting.lobby", map[string]string{"meetingId": m.ID})
}

// waitingGuests are listed in the host's lobby next to members ("guest:<id>").
func (s *Server) waitingGuests(ctx context.Context, meetingID string) ([]lobbyEntry, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, name, requested_at FROM meeting_guests WHERE meeting_id = ? AND status = 'waiting' ORDER BY requested_at`, meetingID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []lobbyEntry
	for rows.Next() {
		var e lobbyEntry
		var id string
		if err := rows.Scan(&id, &e.DisplayName, &e.RequestedAt); err != nil {
			return nil, err
		}
		e.UserID, e.Guest = "guest:"+id, true
		out = append(out, e)
	}
	return out, rows.Err()
}

// decideGuest lets a waiting guest in or turns them away (target "guest:<id>").
func (s *Server) decideGuest(ctx context.Context, m *meetingDTO, by, target, status string) (bool, error) {
	id, ok := strings.CutPrefix(target, "guest:")
	if !ok {
		return false, nil
	}
	res, err := s.DB.Exec(ctx, `UPDATE meeting_guests SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND meeting_id = ? AND status = 'waiting'`, status, now(), by, id, m.ID)
	if err != nil {
		return true, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return true, errNotFound
	}
	return true, nil
}
