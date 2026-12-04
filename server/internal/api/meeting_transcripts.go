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

// Meeting transcripts: each person's browser turns their own microphone into
// text (only while their mic is on) and sends each finished sentence here.
// People in the meeting read it on the meeting page; their own AI app reads it
// through /mcp. The organizer can switch it off for a room or delete it.

const (
	maxTranscriptRunes = 1000
	maxTranscriptLines = 20000
	maxSummaryRunes    = 20000
	transcriptEarly    = 15 * time.Minute // the room opens this long before the start
)

type transcriptLine struct {
	At      int64  `json:"at"`
	Speaker string `json:"speaker"`
	Guest   bool   `json:"guest,omitempty"`
	Text    string `json:"text"`
}

type meetingSummary struct {
	Text       string `json:"text"`
	AuthorName string `json:"authorName"`
	Via        string `json:"via"` // web | mcp:<app name>
	UpdatedAt  int64  `json:"updatedAt"`
}

// cleanSpeech keeps one line of text, trimmed and clipped.
func cleanSpeech(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > max {
		s = string([]rune(s)[:max])
	}
	return s
}

// addTranscriptLine checks the room still takes text and stores one sentence.
func (s *Server) addTranscriptLine(ctx context.Context, m *meetingDTO, userID, guestID, speaker string, at int64, text string) error {
	text = cleanSpeech(text, maxTranscriptRunes)
	if text == "" {
		return badRequest("ไม่มีข้อความ")
	}
	switch {
	case m.Status == "cancelled":
		return errf(409, "meeting_cancelled", "การประชุมนี้ถูกยกเลิกแล้ว")
	case !m.Transcribe:
		return errf(409, "transcribe_off", "ผู้จัดปิดการถอดเสียงของห้องนี้")
	case !m.AILinked:
		return errf(409, "no_ai_linked", "ยังไม่มีผู้เข้าร่วมที่เชื่อม AI ไว้ จึงไม่ถอดเสียง")
	case m.RoomClosed:
		return errf(409, "meeting_ended", "การประชุมนี้สิ้นสุดแล้ว")
	case time.Now().Before(time.UnixMilli(m.StartAt).Add(-transcriptEarly)):
		return errf(409, "meeting_not_open", "ยังไม่ถึงเวลาประชุม")
	}
	// The browser says when the sentence was spoken; anything odd becomes "now".
	t := now()
	if at < t-2*60_000 || at > t+5_000 {
		at = t
	}
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM meeting_transcripts WHERE meeting_id = ?`, m.ID).Scan(&n); err != nil {
		return err
	}
	if n >= maxTranscriptLines {
		return errf(409, "transcript_full", "ข้อความของการประชุมนี้ยาวเกินที่ระบบเก็บได้")
	}
	var uid, gid any
	if userID != "" {
		uid = userID
	}
	if guestID != "" {
		gid = guestID
	}
	_, err := s.DB.Exec(ctx, `INSERT INTO meeting_transcripts (id, meeting_id, user_id, guest_id, speaker, at, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		newID(), m.ID, uid, gid, speaker, at, text, t)
	return err
}

// POST /api/v1/meetings/{id}/transcript {text, at}
func (s *Server) postTranscript(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Text string `json:"text"`
		At   int64  `json:"at"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("transcript:"+userID(r), 120) {
		return errf(429, "rate_limited", "ส่งข้อความถี่เกินไป")
	}
	ctx := r.Context()
	m, err := s.loadMeeting(ctx, s.DB, r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	speaker := ""
	for _, p := range m.Participants {
		if p.UserID == userID(r) {
			speaker = p.DisplayName
		}
	}
	if err := s.addTranscriptLine(ctx, m, userID(r), "", speaker, in.At, in.Text); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

// POST /api/v1/guest/meetings/{token}/transcript {guestId, secret, text, at}
func (s *Server) guestTranscript(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		GuestID string `json:"guestId"`
		Secret  string `json:"secret"`
		Text    string `json:"text"`
		At      int64  `json:"at"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.GuestID == "" || !s.limiter.allow("transcript-guest:"+in.GuestID, 120) {
		return errf(429, "rate_limited", "ส่งข้อความถี่เกินไป")
	}
	ctx := r.Context()
	m, err := s.meetingForGuest(ctx, r.PathValue("token"))
	if err != nil {
		return err
	}
	var name, hash, status string
	err = s.DB.QueryRow(ctx, `SELECT name, secret_hash, status FROM meeting_guests WHERE id = ? AND meeting_id = ?`, in.GuestID, m.ID).Scan(&name, &hash, &status)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && subtle.ConstantTimeCompare([]byte(hash), []byte(auth.HashToken(in.Secret))) != 1) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if status != "admitted" {
		return errf(403, "not_admitted", "ยังไม่ได้รับอนุญาตให้เข้าห้อง")
	}
	if err := s.addTranscriptLine(ctx, m, "", in.GuestID, name+" (แขก)", in.At, in.Text); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) transcriptLines(ctx context.Context, meetingID string) ([]transcriptLine, error) {
	rows, err := s.DB.Query(ctx, `SELECT at, speaker, guest_id, text FROM meeting_transcripts WHERE meeting_id = ? ORDER BY at, created_at`, meetingID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []transcriptLine{}
	for rows.Next() {
		var l transcriptLine
		var guest sql.NullString
		if err := rows.Scan(&l.At, &l.Speaker, &guest, &l.Text); err != nil {
			return nil, err
		}
		l.Guest = guest.Valid
		out = append(out, l)
	}
	return out, rows.Err()
}

func (s *Server) summaryOf(ctx context.Context, meetingID string) (*meetingSummary, error) {
	var sm meetingSummary
	var author sql.NullString
	err := s.DB.QueryRow(ctx, `SELECT ms.text, ms.via, ms.updated_at, u.display_name FROM meeting_summaries ms LEFT JOIN users u ON u.id = ms.author_id WHERE ms.meeting_id = ?`, meetingID).
		Scan(&sm.Text, &sm.Via, &sm.UpdatedAt, &author)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	sm.AuthorName = author.String
	return &sm, nil
}

// GET /api/v1/meetings/{id}/transcript: the lines and the summary, for people in the meeting.
func (s *Server) getTranscript(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	m, err := s.loadMeeting(ctx, s.DB, r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	lines, err := s.transcriptLines(ctx, m.ID)
	if err != nil {
		return err
	}
	sm, err := s.summaryOf(ctx, m.ID)
	if err != nil {
		return err
	}
	writeJSON(w, 200, map[string]any{"transcribe": m.Transcribe, "lines": lines, "summary": sm})
	return nil
}

// DELETE /api/v1/meetings/{id}/transcript (organizer): removes every line.
func (s *Server) deleteTranscript(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	m, err := s.loadMeeting(ctx, s.DB, r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	if m.OrganizerID != userID(r) {
		return errf(403, "forbidden", "เฉพาะผู้จัดการประชุมเท่านั้น")
	}
	res, err := s.DB.Exec(ctx, `DELETE FROM meeting_transcripts WHERE meeting_id = ?`, m.ID)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.transcript_deleted", m.ID, "")
	writeJSON(w, 200, map[string]any{"deleted": n})
	return nil
}

// saveSummary stores the meeting's summary; hosts (organizer or co-host) only.
func (s *Server) saveSummary(ctx context.Context, r *http.Request, m *meetingDTO, uid, via, text string) error {
	if !m.isHost(uid) {
		return errf(403, "forbidden", "เฉพาะผู้จัดหรือโฮสต์ร่วมเท่านั้นที่บันทึกสรุปการประชุมได้")
	}
	text = strings.TrimSpace(text)
	if utf8.RuneCountInString(text) > maxSummaryRunes {
		return badRequest("สรุปยาวเกินไป")
	}
	if text == "" {
		if _, err := s.DB.Exec(ctx, `DELETE FROM meeting_summaries WHERE meeting_id = ?`, m.ID); err != nil {
			return err
		}
	} else {
		res, err := s.DB.Exec(ctx, `UPDATE meeting_summaries SET text = ?, author_id = ?, via = ?, updated_at = ? WHERE meeting_id = ?`, text, uid, via, now(), m.ID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			if _, err := s.DB.Exec(ctx, `INSERT INTO meeting_summaries (meeting_id, text, author_id, via, updated_at) VALUES (?, ?, ?, ?, ?)`, m.ID, text, uid, via, now()); err != nil {
				return err
			}
		}
	}
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.summary_saved", m.ID, via)
	s.Pub.To(ctx, m.ParticipantIDs(), "meeting.updated", map[string]string{"meetingId": m.ID})
	return nil
}

// PUT /api/v1/meetings/{id}/summary {text}: written or edited on the web.
func (s *Server) putSummary(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Text string `json:"text"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	m, err := s.loadMeeting(ctx, s.DB, r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	if err := s.saveSummary(ctx, r, m, userID(r), "web", in.Text); err != nil {
		return err
	}
	sm, err := s.summaryOf(ctx, m.ID)
	if err != nil {
		return err
	}
	writeJSON(w, 200, map[string]any{"summary": sm})
	return nil
}
