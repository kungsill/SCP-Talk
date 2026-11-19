package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"scptalk/server/internal/db"
)

// Host controls: organizer and co-hosts; ending the meeting is organizer only.

func (s *Server) hostMute(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	target := r.PathValue("uid")
	muted, err := s.muteMicrophone(r.Context(), m.ID, target)
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, m.OrgID, "meeting.host_mute", m.ID, target)
	writeJSON(w, 200, map[string]bool{"muted": muted})
	return nil
}

func (s *Server) hostRemove(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, false)
	if err != nil {
		return err
	}
	target := r.PathValue("uid")
	if target == m.OrganizerID {
		return badRequest("ผู้จัดออกจากห้องด้วยปุ่มออกจากห้อง")
	}
	if err := s.removeFromRoom(r.Context(), m.ID, target); err != nil {
		return err
	}
	// With a waiting room, a removed person must be admitted again.
	if _, err := s.DB.Exec(r.Context(), `DELETE FROM meeting_admissions WHERE meeting_id = ? AND user_id = ?`, m.ID, target); err != nil {
		return err
	}
	// A removed guest cannot come straight back with the same pass.
	if id, ok := strings.CutPrefix(target, guestIdentityPrefix); ok {
		if _, err := s.DB.Exec(r.Context(), `UPDATE meeting_guests SET status = 'denied', decided_at = ?, decided_by = ? WHERE id = ? AND meeting_id = ?`, now(), userID(r), id, m.ID); err != nil {
			return err
		}
	}
	s.audit(r.Context(), s.DB, r, m.OrgID, "meeting.host_remove", m.ID, target)
	w.WriteHeader(204)
	return nil
}

// hostEnd closes the room for everyone; it cannot be joined again.
func (s *Server) hostEnd(w http.ResponseWriter, r *http.Request) error {
	m, err := s.hostMeetingAs(r, true)
	if err != nil {
		return err
	}
	ctx := r.Context()
	if _, err := s.DB.Exec(ctx, `UPDATE meetings SET room_closed_at = ?, updated_at = ? WHERE id = ? AND room_closed_at IS NULL`, now(), now(), m.ID); err != nil {
		return err
	}
	if err := s.closeRoom(ctx, m.ID); err != nil {
		return err
	}
	s.closeAttendance(ctx, m.ID, now())
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.end", m.ID, "")
	s.Pub.To(ctx, m.ParticipantIDs(), "meeting.updated", map[string]string{"meetingId": m.ID})
	return s.getMeeting(w, r)
}

type attendanceDTO struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
	JoinedAt    int64  `json:"joinedAt"`
	LeftAt      *int64 `json:"leftAt"`
}

func (s *Server) meetingAttendance(w http.ResponseWriter, r *http.Request) error {
	m, err := s.loadMeeting(r.Context(), s.DB, r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	if m.OrganizerID != userID(r) {
		return errf(403, "forbidden", "เฉพาะผู้จัดการประชุมเท่านั้น")
	}
	rows, err := s.DB.Query(r.Context(), `SELECT a.user_id, u.display_name, a.joined_at, a.left_at FROM meeting_attendance a JOIN users u ON u.id = a.user_id
		WHERE a.meeting_id = ? ORDER BY a.joined_at`, m.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []attendanceDTO{}
	for rows.Next() {
		var a attendanceDTO
		if err := rows.Scan(&a.UserID, &a.DisplayName, &a.JoinedAt, &a.LeftAt); err != nil {
			return err
		}
		out = append(out, a)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) closeAttendance(ctx context.Context, meetingID string, at int64) {
	if _, err := s.DB.Exec(ctx, `UPDATE meeting_attendance SET left_at = ? WHERE meeting_id = ? AND left_at IS NULL`, at, meetingID); err != nil {
		s.Log.Warn("close attendance", "err", err)
	}
}

// mediaWebhook records attendance from signed LiveKit webhook events.
func (s *Server) mediaWebhook(w http.ResponseWriter, r *http.Request) error {
	if !s.mediaConfigured() {
		return errNotFound
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 64<<10))
	if err != nil {
		return err
	}
	if err := s.verifyWebhook(r, body); err != nil {
		return err
	}
	var ev struct {
		ID        string      `json:"id"`
		Event     string      `json:"event"`
		CreatedAt json.Number `json:"createdAt"`
		Room      struct {
			Name string `json:"name"`
		} `json:"room"`
		Participant struct {
			Identity string `json:"identity"`
		} `json:"participant"`
	}
	if err := json.Unmarshal(body, &ev); err != nil {
		return badRequest("bad event")
	}
	ctx := r.Context()
	if callID, ok := strings.CutPrefix(ev.Room.Name, callRoomPrefix); ok {
		if ev.ID != "" {
			res, err := s.DB.Exec(ctx, `INSERT INTO media_events (id, created_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING`, ev.ID, now())
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				s.callMediaEvent(ctx, callID, ev.Event, ev.Participant.Identity)
			}
		}
		w.WriteHeader(204)
		return nil
	}
	meetingID, ok := strings.CutPrefix(ev.Room.Name, roomNamePrefix)
	if !ok || ev.ID == "" {
		w.WriteHeader(204) // not a meeting room of ours
		return nil
	}
	at := now()
	if sec, err := ev.CreatedAt.Int64(); err == nil && sec > 0 && sec < 1e11 {
		at = sec * 1000
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		// LiveKit retries deliveries; each event is applied once.
		res, err := tx.Exec(ctx, `INSERT INTO media_events (id, created_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING`, ev.ID, now())
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil
		}
		uid := ev.Participant.Identity
		switch ev.Event {
		case "participant_joined":
			var n int
			if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM meeting_participants WHERE meeting_id = ? AND user_id = ?`, meetingID, uid).Scan(&n); err != nil || n == 0 {
				return err
			}
			_, err = tx.Exec(ctx, `INSERT INTO meeting_attendance (id, meeting_id, user_id, joined_at) VALUES (?, ?, ?, ?)`, newID(), meetingID, uid, at)
		case "participant_left":
			_, err = tx.Exec(ctx, `UPDATE meeting_attendance SET left_at = ? WHERE meeting_id = ? AND user_id = ? AND left_at IS NULL`, at, meetingID, uid)
		case "room_finished":
			_, err = tx.Exec(ctx, `UPDATE meeting_attendance SET left_at = ? WHERE meeting_id = ? AND left_at IS NULL`, at, meetingID)
		}
		return err
	})
	if err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) pruneMediaEvents(ctx context.Context) {
	_, _ = s.DB.Exec(ctx, `DELETE FROM media_events WHERE created_at < ?`, time.Now().Add(-48*time.Hour).UnixMilli())
}
