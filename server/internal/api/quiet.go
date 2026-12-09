package api

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
	"time"
)

// Quiet status: "dnd" (do not disturb) or "meeting" (in a meeting). Messages,
// DING included, still arrive and invitations still reach the bell list, but
// nothing notifies the person: no phone or browser notification, no sound
// (their own app checks its status), and calls to them do not ring. Being in
// an SCP Talk meeting room is "meeting" by itself until they leave.

const quietMaxAhead = 7 * 24 * time.Hour

// Attendance older than this with no "left" event (a lost webhook) no longer
// counts as being in the meeting.
const quietMeetingStale = 12 * time.Hour

type quietOut struct {
	Mode  string `json:"mode"` // "" | dnd | meeting
	Until *int64 `json:"until,omitempty"`
	Auto  bool   `json:"auto,omitempty"` // in an SCP Talk meeting room now
}

func idArgs(ids []string) (string, []any) {
	args := make([]any, 0, len(ids))
	for _, id := range ids {
		args = append(args, id)
	}
	return strings.TrimSuffix(strings.Repeat("?,", len(ids)), ","), args
}

// quietOf returns the quiet status of those who have one now; a status set by
// hand wins over being in a meeting room.
func (s *Server) quietOf(ctx context.Context, uids []string) map[string]quietOut {
	out := map[string]quietOut{}
	if len(uids) == 0 {
		return out
	}
	ph, args := idArgs(uids)
	t := now()
	if rows, err := s.DB.Query(ctx, `SELECT id, quiet_mode, quiet_until FROM users WHERE id IN (`+ph+`) AND quiet_mode <> '' AND (quiet_until IS NULL OR quiet_until > ?)`, append(args, t)...); err == nil {
		for rows.Next() {
			var id, mode string
			var until sql.NullInt64
			if rows.Scan(&id, &mode, &until) == nil {
				q := quietOut{Mode: mode}
				if until.Valid {
					v := until.Int64
					q.Until = &v
				}
				out[id] = q
			}
		}
		rows.Close()
	}
	if rows, err := s.DB.Query(ctx, `SELECT DISTINCT user_id FROM meeting_attendance WHERE user_id IN (`+ph+`) AND left_at IS NULL AND joined_at > ?`,
		append(args, t-quietMeetingStale.Milliseconds())...); err == nil {
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				if _, set := out[id]; !set {
					out[id] = quietOut{Mode: "meeting", Auto: true}
				}
			}
		}
		rows.Close()
	}
	return out
}

// dropQuiet leaves out those who must not be notified now.
func (s *Server) dropQuiet(ctx context.Context, users []string) []string {
	quiet := s.quietOf(ctx, users)
	if len(quiet) == 0 {
		return users
	}
	out := make([]string, 0, len(users))
	for _, u := range users {
		if _, q := quiet[u]; !q {
			out = append(out, u)
		}
	}
	return out
}

func (s *Server) myQuiet(ctx context.Context, uid string) quietOut {
	return s.quietOf(ctx, []string{uid})[uid]
}

func (s *Server) getMyStatus(w http.ResponseWriter, r *http.Request) error {
	writeJSON(w, 200, s.myQuiet(r.Context(), userID(r)))
	return nil
}

// putMyStatus sets "dnd" or "meeting" until a time (or until cleared), or
// clears it with mode "".
func (s *Server) putMyStatus(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Mode  string `json:"mode"`
		Until *int64 `json:"until"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Mode != "" && in.Mode != "dnd" && in.Mode != "meeting" {
		return badRequest("สถานะต้องเป็น ห้ามรบกวน หรือ ประชุมอยู่")
	}
	t := now()
	var until any
	if in.Mode != "" && in.Until != nil {
		if *in.Until <= t || *in.Until > t+quietMaxAhead.Milliseconds() {
			return badRequest("เวลาสิ้นสุดต้องอยู่ในอีก 7 วันข้างหน้า")
		}
		until = *in.Until
	}
	ctx, me := r.Context(), userID(r)
	if _, err := s.DB.Exec(ctx, `UPDATE users SET quiet_mode = ?, quiet_until = ? WHERE id = ?`, in.Mode, until, me); err != nil {
		return err
	}
	q := s.myQuiet(ctx, me)
	s.Pub.To(ctx, []string{me}, "status.updated", q) // their other tabs and devices
	writeJSON(w, 200, q)
	return nil
}
