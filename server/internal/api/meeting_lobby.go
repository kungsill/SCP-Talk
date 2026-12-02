package api

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

// Roles: the organizer is the host; participants with role "cohost" share
// host controls except ending the meeting, assigning co-hosts and handing over.

func (m *meetingDTO) isHost(uid string) bool {
	if uid == m.OrganizerID {
		return true
	}
	for _, p := range m.Participants {
		if p.UserID == uid {
			return p.Role == "cohost"
		}
	}
	return false
}

// allowedSources is what uid may publish, enforced by the media server.
func (m *meetingDTO) allowedSources(uid string) []string {
	if m.ScreenShare == "hosts" && !m.isHost(uid) {
		return []string{"camera", "microphone"}
	}
	return []string{"camera", "microphone", "screen_share", "screen_share_audio"}
}

func liveKitSources(src []string) []string {
	names := map[string]string{"camera": "CAMERA", "microphone": "MICROPHONE", "screen_share": "SCREEN_SHARE", "screen_share_audio": "SCREEN_SHARE_AUDIO"}
	out := make([]string, len(src))
	for i, s := range src {
		out[i] = names[s]
	}
	return out
}

// requestAdmission records a waiting request once and returns the current status.
func (s *Server) requestAdmission(ctx context.Context, m *meetingDTO, uid string) (string, error) {
	res, err := s.DB.Exec(ctx, `INSERT INTO meeting_admissions (meeting_id, user_id, status, requested_at) VALUES (?, ?, 'waiting', ?) ON CONFLICT (meeting_id, user_id) DO NOTHING`, m.ID, uid, now())
	if err != nil {
		return "", err
	}
	var status string
	if err := s.DB.QueryRow(ctx, `SELECT status FROM meeting_admissions WHERE meeting_id = ? AND user_id = ?`, m.ID, uid).Scan(&status); err != nil {
		return "", err
	}
	if n, _ := res.RowsAffected(); n == 1 {
		var hosts []string
		for _, p := range m.Participants {
			if m.isHost(p.UserID) {
				hosts = append(hosts, p.UserID)
			}
		}
		s.Pub.To(ctx, hosts, "meeting.lobby", map[string]string{"meetingId": m.ID})
	}
	return status, nil
}

// hostMeetingAs is hostMeeting with a choice of who counts as host.
func (s *Server) hostMeetingAs(r *http.Request, organizerOnly bool) (*meetingDTO, error) {
	if !s.mediaConfigured() {
		return nil, errf(503, "media_unconfigured", "ยังไม่ได้ตั้งค่าเซิร์ฟเวอร์ประชุม (LiveKit)")
	}
	m, err := s.loadMeeting(r.Context(), s.DB, r.PathValue("id"), userID(r))
	if err != nil {
		return nil, err
	}
	if organizerOnly && m.OrganizerID != userID(r) {
		return nil, errf(403, "forbidden", "เฉพาะผู้จัดการประชุมเท่านั้น")
	}
	if !m.isHost(userID(r)) {
		return nil, errf(403, "forbidden", "เฉพาะผู้จัดหรือโฮสต์ร่วมเท่านั้น")
	}
	if !s.limiter.allow("host:"+userID(r), 120) {
		return nil, errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	return m, nil
}

type lobbyEntry struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
	RequestedAt int64  `json:"requestedAt"`
	Guest       bool   `json:"guest,omitempty"` // from outside, through the guest link
}

func (s *Server) listLobby(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT a.user_id, u.display_name, a.requested_at FROM meeting_admissions a JOIN users u ON u.id = a.user_id
		JOIN meeting_participants p ON p.meeting_id = a.meeting_id AND p.user_id = a.user_id
		WHERE a.meeting_id = ? AND a.status = 'waiting' ORDER BY a.requested_at`, m.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []lobbyEntry{}
	for rows.Next() {
		var e lobbyEntry
		if err := rows.Scan(&e.UserID, &e.DisplayName, &e.RequestedAt); err != nil {
			return err
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	guests, err := s.waitingGuests(r.Context(), m.ID)
	if err != nil {
		return err
	}
	writeJSON(w, 200, append(out, guests...))
	return nil
}

func (s *Server) decideLobby(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	var in struct {
		Decision string `json:"decision"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	status := map[string]string{"admit": "admitted", "deny": "denied"}[in.Decision]
	if status == "" {
		return badRequest("decision ต้องเป็น admit หรือ deny")
	}
	target := r.PathValue("uid")
	if guest, err := s.decideGuest(r.Context(), m, userID(r), target, status); guest {
		if err != nil {
			return err
		}
		s.audit(r.Context(), s.DB, r, m.OrgID, "meeting.guest_"+in.Decision, m.ID, target)
		w.WriteHeader(204)
		return nil
	}
	res, err := s.DB.Exec(r.Context(), `UPDATE meeting_admissions SET status = ?, decided_at = ?, decided_by = ? WHERE meeting_id = ? AND user_id = ? AND status = 'waiting'`,
		status, now(), userID(r), m.ID, target)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	s.audit(r.Context(), s.DB, r, m.OrgID, "meeting.lobby_"+in.Decision, m.ID, target)
	s.Pub.To(r.Context(), []string{target}, "meeting.lobby", map[string]string{"meetingId": m.ID, "status": status})
	w.WriteHeader(204)
	return nil
}

// updateRoomSettings changes lobby, lock and screen-share policy during a meeting.
func (s *Server) updateRoomSettings(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	var in struct {
		LobbyEnabled *bool   `json:"lobbyEnabled"`
		Locked       *bool   `json:"locked"`
		ScreenShare  *string `json:"screenShare"`
		Transcribe   *bool   `json:"transcribe"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.ScreenShare != nil && *in.ScreenShare != "all" && *in.ScreenShare != "hosts" {
		return badRequest("screenShare ต้องเป็น all หรือ hosts")
	}
	ctx := r.Context()
	set := func(col string, v any) error {
		_, err := s.DB.Exec(ctx, `UPDATE meetings SET `+col+` = ?, updated_at = ? WHERE id = ?`, v, now(), m.ID)
		return err
	}
	if in.LobbyEnabled != nil {
		if err := set("lobby_enabled", *in.LobbyEnabled); err != nil {
			return err
		}
	}
	if in.Locked != nil {
		if err := set("room_locked", *in.Locked); err != nil {
			return err
		}
	}
	if in.ScreenShare != nil {
		if err := set("screen_share", *in.ScreenShare); err != nil {
			return err
		}
	}
	if in.Transcribe != nil {
		if err := set("transcribe", *in.Transcribe); err != nil {
			return err
		}
	}
	detail, _ := json.Marshal(in)
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.settings", m.ID, string(detail))
	if in.ScreenShare != nil {
		s.applyPermissionsAsync(m.ID)
	}
	s.Pub.To(ctx, m.ParticipantIDs(), "meeting.updated", map[string]string{"meetingId": m.ID})
	return s.getMeeting(w, r)
}

// setCohost grants or removes co-host (organizer only).
func (s *Server) setCohost(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, true)
	if err != nil {
		return err
	}
	var in struct {
		Role string `json:"role"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Role != "cohost" && in.Role != "member" {
		return badRequest("role ต้องเป็น cohost หรือ member")
	}
	target := r.PathValue("uid")
	if target == m.OrganizerID {
		return badRequest("ผู้จัดเป็นโฮสต์อยู่แล้ว")
	}
	res, err := s.DB.Exec(r.Context(), `UPDATE meeting_participants SET role = ? WHERE meeting_id = ? AND user_id = ?`, in.Role, m.ID, target)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	s.audit(r.Context(), s.DB, r, m.OrgID, "meeting.role_"+in.Role, m.ID, target)
	s.applyPermissionsAsync(m.ID)
	s.Pub.To(r.Context(), m.ParticipantIDs(), "meeting.updated", map[string]string{"meetingId": m.ID})
	return s.getMeeting(w, r)
}

// transferOrganizer hands the meeting to another participant; the previous
// organizer stays on as co-host.
func (s *Server) transferOrganizer(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, true)
	if err != nil {
		return err
	}
	var in struct {
		UserID string `json:"userId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	found := false
	for _, p := range m.Participants {
		found = found || p.UserID == in.UserID
	}
	if !found || in.UserID == m.OrganizerID {
		return badRequest("โอนได้เฉพาะผู้เข้าร่วมคนอื่นในนัดนี้")
	}
	if role, err := orgRole(r.Context(), s.DB, m.OrgID, in.UserID); err != nil || role == "" {
		return badRequest("ผู้รับโอนต้องเป็นสมาชิกองค์กร")
	}
	ctx := r.Context()
	if _, err := s.DB.Exec(ctx, `UPDATE meetings SET organizer_id = ?, updated_at = ? WHERE id = ?`, in.UserID, now(), m.ID); err != nil {
		return err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE meeting_participants SET role = CASE WHEN user_id = ? THEN 'cohost' ELSE 'member' END WHERE meeting_id = ? AND user_id IN (?, ?)`,
		m.OrganizerID, m.ID, m.OrganizerID, in.UserID); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.transfer", m.ID, in.UserID)
	s.notify(ctx, []string{in.UserID}, "meeting.updated", "คุณเป็นผู้จัดการประชุม", "คุณได้รับโอนเป็นผู้จัด \""+m.Title+"\"", map[string]string{"meetingId": m.ID})
	s.Pub.To(ctx, m.ParticipantIDs(), "meeting.updated", map[string]string{"meetingId": m.ID})
	return s.getMeeting(w, r)
}

// applyPermissionsAsync pushes current publish rights to everyone in the room;
// the media server unpublishes tracks that are no longer allowed.
func (s *Server) applyPermissionsAsync(meetingID string) {
	if !s.mediaConfigured() {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		m, err := s.loadMeetingAny(ctx, meetingID)
		if err != nil {
			return
		}
		room := roomNamePrefix + meetingID
		var list struct {
			Participants []mediaParticipant `json:"participants"`
		}
		if err := s.roomService(ctx, "ListParticipants", room, map[string]string{"room": room}, &list); err != nil {
			return
		}
		for _, p := range list.Participants {
			perm := map[string]any{"can_publish": true, "can_subscribe": true, "can_publish_data": true, "can_publish_sources": liveKitSources(m.allowedSources(p.Identity))}
			if err := s.roomService(ctx, "UpdateParticipant", room, map[string]any{"room": room, "identity": p.Identity, "permission": perm}, nil); err != nil {
				s.Log.Warn("update media permission", "meeting", meetingID, "err", err)
			}
		}
	}()
}

// loadMeetingAny loads a meeting without a viewer check (internal use only).
func (s *Server) loadMeetingAny(ctx context.Context, id string) (*meetingDTO, error) {
	var organizer string
	if err := s.DB.QueryRow(ctx, `SELECT organizer_id FROM meetings WHERE id = ?`, id).Scan(&organizer); err != nil {
		return nil, err
	}
	return s.loadMeeting(ctx, s.DB, id, organizer)
}

// kickSession signs a session out everywhere, including any meeting room it
// is in (matched by the session id embedded in the media token).
func (s *Server) kickSession(ctx context.Context, uid, sid string) {
	s.Pub.KickSession(ctx, uid, sid)
	if !s.mediaConfigured() {
		return
	}
	ids, err := queryStrings(ctx, s.DB, `SELECT m.id FROM meetings m JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = ?
		WHERE m.status = 'scheduled' AND m.start_at <= ? AND m.end_at >= ?`, uid, time.Now().Add(joinEarly).UnixMilli(), time.Now().Add(-joinLate).UnixMilli())
	if err != nil || len(ids) == 0 {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		for _, mid := range ids {
			room := roomNamePrefix + mid
			var p struct {
				Metadata string `json:"metadata"`
			}
			if s.roomService(ctx, "GetParticipant", room, map[string]string{"room": room, "identity": uid}, &p) != nil {
				continue
			}
			var meta struct {
				Sid string `json:"sid"`
			}
			if json.Unmarshal([]byte(p.Metadata), &meta) == nil && meta.Sid == sid {
				if err := s.removeFromRoom(ctx, mid, uid); err != nil {
					s.Log.Warn("evict revoked session", "meeting", mid, "err", err)
				}
			}
		}
	}()
}
