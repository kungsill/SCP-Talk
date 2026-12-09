package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"time"

	"scptalk/server/internal/db"
)

// Voice and video calls from a chat. A call is a LiveKit room ("scp-call-<id>")
// plus per-member state kept here: ringing → joined → left, or declined/missed.
// The server ends the call when nobody is left to answer or fewer than two
// people remain, and writes one record of it into the chat.

const callRoomPrefix = "scp-call-"

// Calls nobody ends cleanly (closed laptops, no webhook) are closed after this.
const callMaxLength = 12 * time.Hour

type callMemberDTO struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
	State       string `json:"state"`
}

type callDTO struct {
	ID               string          `json:"id"`
	ConversationID   string          `json:"conversationId"`
	ConversationName string          `json:"conversationName"`
	IsGroup          bool            `json:"isGroup"`
	OrgID            string          `json:"orgId"`
	Kind             string          `json:"kind"`
	Status           string          `json:"status"`
	Outcome          string          `json:"outcome"`
	CallerID         string          `json:"callerId"`
	CallerName       string          `json:"callerName"`
	CreatedAt        int64           `json:"createdAt"`
	AnsweredAt       *int64          `json:"answeredAt"`
	EndedAt          *int64          `json:"endedAt"`
	Members          []callMemberDTO `json:"members"`
}

func (c *callDTO) memberIDs() []string {
	ids := make([]string, 0, len(c.Members))
	for _, m := range c.Members {
		ids = append(ids, m.UserID)
	}
	return ids
}

func (c *callDTO) state(uid string) string {
	for _, m := range c.Members {
		if m.UserID == uid {
			return m.State
		}
	}
	return ""
}

func (s *Server) ringFor() time.Duration {
	if s.Cfg.CallRing > 0 {
		return s.Cfg.CallRing
	}
	return 30 * time.Second
}

// readCall loads a call without access checks.
func readCall(ctx context.Context, q db.Querier, id string) (*callDTO, error) {
	c := &callDTO{}
	var org sql.NullString
	var answered, ended sql.NullInt64
	var typ string
	err := q.QueryRow(ctx, `SELECT k.id, k.conversation_id, cv.name, cv.type, k.org_id, k.kind, k.status, k.outcome, k.caller_id, u.display_name, k.created_at, k.answered_at, k.ended_at
		FROM calls k JOIN conversations cv ON cv.id = k.conversation_id JOIN users u ON u.id = k.caller_id WHERE k.id = ?`, id).
		Scan(&c.ID, &c.ConversationID, &c.ConversationName, &typ, &org, &c.Kind, &c.Status, &c.Outcome, &c.CallerID, &c.CallerName, &c.CreatedAt, &answered, &ended)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	c.IsGroup = typ == "group"
	if !c.IsGroup {
		c.ConversationName = ""
	}
	c.OrgID = org.String
	if answered.Valid {
		c.AnsweredAt = &answered.Int64
	}
	if ended.Valid {
		c.EndedAt = &ended.Int64
	}
	rows, err := q.Query(ctx, `SELECT m.user_id, u.display_name, m.state FROM call_members m JOIN users u ON u.id = m.user_id WHERE m.call_id = ? ORDER BY u.display_name`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var m callMemberDTO
		if err := rows.Scan(&m.UserID, &m.DisplayName, &m.State); err != nil {
			return nil, err
		}
		c.Members = append(c.Members, m)
	}
	return c, rows.Err()
}

// loadCall returns the call if uid was invited to it and is still in the chat.
func (s *Server) loadCall(ctx context.Context, id, uid string) (*callDTO, error) {
	c, err := readCall(ctx, s.DB, id)
	if err != nil {
		return nil, err
	}
	if c.state(uid) == "" {
		return nil, errNotFound
	}
	if _, _, err := convMembership(ctx, s.DB, c.ConversationID, uid); err != nil {
		return nil, errNotFound
	}
	return c, nil
}

// callGrant signs the caller's media token for the call's room.
func (s *Server) callGrant(r *http.Request, c *callDTO) (map[string]any, error) {
	me := userID(r)
	name := ""
	for _, m := range c.Members {
		if m.UserID == me {
			name = m.DisplayName
		}
	}
	room := callRoomPrefix + c.ID
	tok, exp, err := s.mediaToken(me, name, room, c.OrgID, sessionID(r), []string{"microphone", "camera"})
	if err != nil {
		return nil, err
	}
	return map[string]any{"serverUrl": s.Cfg.LiveKitURL, "token": tok, "room": room, "identity": me, "expiresAt": exp.UnixMilli()}, nil
}

func (s *Server) startCall(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	me := userID(r)
	convID := r.PathValue("id")
	var in struct {
		Kind string `json:"kind"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Kind != "audio" && in.Kind != "video" {
		return badRequest("ประเภทการโทรต้องเป็น audio หรือ video")
	}
	if _, _, err := convMembership(ctx, s.DB, convID, me); err != nil {
		return err
	}
	if bot, err := s.conversationBot(ctx, s.DB, convID); err != nil {
		return err
	} else if bot != nil || s.isAssistantRoom(ctx, s.DB, convID) {
		return badRequest("ไม่สามารถโทรหาบอตได้")
	}
	var secret bool
	var org sql.NullString
	if err := s.DB.QueryRow(ctx, `SELECT secret, org_id FROM conversations WHERE id = ?`, convID).Scan(&secret, &org); err != nil {
		return err
	}
	if secret {
		return badRequest("แชตเข้ารหัสยังโทรไม่ได้")
	}
	if !s.mediaConfigured() {
		return errf(503, "media_unconfigured", "ยังไม่ได้ตั้งค่าเซิร์ฟเวอร์โทร (LiveKit)")
	}
	if !s.limiter.allow("call:"+me, 20) {
		return errf(429, "rate_limited", "โทรบ่อยเกินไป")
	}
	// A call already going on in this chat: join it rather than start another.
	var live string
	err := s.DB.QueryRow(ctx, `SELECT id FROM calls WHERE conversation_id = ? AND status <> 'ended' ORDER BY created_at DESC LIMIT 1`, convID).Scan(&live)
	if err == nil {
		c, err := s.joinCall(ctx, live, me)
		if err != nil {
			return err
		}
		grant, err := s.callGrant(r, c)
		if err != nil {
			return err
		}
		writeJSON(w, 200, map[string]any{"call": c, "grant": grant})
		return nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	id := newID()
	t := now()
	others, err := activeMembers(ctx, s.DB, convID)
	if err != nil {
		return err
	}
	quiet := s.quietOf(ctx, others) // they are not rung: missed from the start
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO calls (id, conversation_id, org_id, caller_id, kind, status, created_at) VALUES (?, ?, ?, ?, ?, 'ringing', ?)`, id, convID, org, me, in.Kind, t); err != nil {
			return err
		}
		members, err := activeMembers(ctx, tx, convID)
		if err != nil {
			return err
		}
		for _, uid := range members {
			state, joined := "ringing", any(nil)
			if uid == me {
				state, joined = "joined", t
			} else if _, q := quiet[uid]; q {
				state = "missed"
			}
			if _, err := tx.Exec(ctx, `INSERT INTO call_members (call_id, user_id, state, joined_at) VALUES (?, ?, ?, ?)`, id, uid, state, joined); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	c, err := readCall(ctx, s.DB, id)
	if err != nil {
		return err
	}
	var ringing []string
	for _, m := range c.Members {
		if m.State == "ringing" {
			ringing = append(ringing, m.UserID)
		}
	}
	if len(ringing) == 0 && len(c.Members) > 1 {
		// Everyone else is "do not disturb" or in a meeting.
		if err := s.endCall(ctx, c, "quiet"); err != nil {
			return err
		}
		return errf(409, "recipient_quiet", "ผู้รับตั้งห้ามรบกวนหรือประชุมอยู่ สายจึงไม่ดัง ส่งข้อความไว้ก่อนได้ค่ะ")
	}
	s.Pub.To(ctx, ringing, "call.ringing", c)
	// Neutral text only: names never go to the push provider.
	s.queuePush(ctx, ringing, "SCP Talk", "มีสายเรียกเข้า", map[string]string{"type": "call", "callId": id, "kind": in.Kind, "conversationId": convID})
	s.audit(ctx, s.DB, r, c.OrgID, "call.start", id, in.Kind)
	grant, err := s.callGrant(r, c)
	if err != nil {
		return err
	}
	writeJSON(w, 201, map[string]any{"call": c, "grant": grant})
	return nil
}

// joinCall marks uid as in the call; the first answer makes it active.
func (s *Server) joinCall(ctx context.Context, id, uid string) (*callDTO, error) {
	c, err := s.loadCall(ctx, id, uid)
	if err != nil {
		return nil, err
	}
	if c.Status == "ended" {
		return nil, errf(409, "call_ended", "สายนี้จบไปแล้ว")
	}
	t := now()
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE call_members SET state = 'joined', joined_at = ?, left_at = NULL WHERE call_id = ? AND user_id = ?`, t, id, uid); err != nil {
			return err
		}
		if uid != c.CallerID {
			_, err := tx.Exec(ctx, `UPDATE calls SET status = 'active', answered_at = COALESCE(answered_at, ?) WHERE id = ? AND status = 'ringing'`, t, id)
			return err
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	c, err = readCall(ctx, s.DB, id)
	if err != nil {
		return nil, err
	}
	s.Pub.To(ctx, c.memberIDs(), "call.updated", c)
	return c, nil
}

func (s *Server) getCall(w http.ResponseWriter, r *http.Request) error {
	c, err := s.loadCall(r.Context(), r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	writeJSON(w, 200, c)
	return nil
}

// activeCalls lists calls ringing for me right now (app start, page load).
func (s *Server) activeCalls(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	ids, err := queryStrings(ctx, s.DB, `SELECT k.id FROM calls k JOIN call_members m ON m.call_id = k.id
		WHERE m.user_id = ? AND m.state = 'ringing' AND k.status <> 'ended' ORDER BY k.created_at`, userID(r))
	if err != nil {
		return err
	}
	out := []*callDTO{}
	for _, id := range ids {
		if c, err := s.loadCall(ctx, id, userID(r)); err == nil {
			out = append(out, c)
		}
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) acceptCall(w http.ResponseWriter, r *http.Request) error {
	c, err := s.joinCall(r.Context(), r.PathValue("id"), userID(r))
	if err != nil {
		return err
	}
	grant, err := s.callGrant(r, c)
	if err != nil {
		return err
	}
	writeJSON(w, 200, map[string]any{"call": c, "grant": grant})
	return nil
}

func (s *Server) declineCall(w http.ResponseWriter, r *http.Request) error {
	if err := s.callMemberDone(r.Context(), r.PathValue("id"), userID(r), true); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) leaveCall(w http.ResponseWriter, r *http.Request) error {
	if err := s.callMemberDone(r.Context(), r.PathValue("id"), userID(r), false); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

// callMemberDone records uid declining (still ringing) or leaving the call,
// then ends the call if that leaves it with nobody to talk to.
func (s *Server) callMemberDone(ctx context.Context, id, uid string, decline bool) error {
	c, err := s.loadCall(ctx, id, uid)
	if err != nil {
		return err
	}
	if c.Status == "ended" {
		return nil
	}
	switch c.state(uid) {
	case "ringing":
		_, err = s.DB.Exec(ctx, `UPDATE call_members SET state = 'declined' WHERE call_id = ? AND user_id = ? AND state = 'ringing'`, id, uid)
	case "joined":
		if decline {
			return nil
		}
		_, err = s.DB.Exec(ctx, `UPDATE call_members SET state = 'left', left_at = ? WHERE call_id = ? AND user_id = ? AND state = 'joined'`, now(), id, uid)
	}
	if err != nil {
		return err
	}
	return s.settleCall(ctx, id)
}

// settleCall ends the call when it can no longer go on, otherwise tells
// everyone the new member states.
func (s *Server) settleCall(ctx context.Context, id string) error {
	c, err := readCall(ctx, s.DB, id)
	if err != nil || c.Status == "ended" {
		return err
	}
	joined, ringing, missed := 0, 0, 0
	for _, m := range c.Members {
		switch m.State {
		case "joined":
			joined++
		case "ringing":
			ringing++
		case "missed":
			missed++
		}
	}
	callerIn := c.state(c.CallerID) == "joined"
	switch {
	case c.AnsweredAt == nil && !callerIn:
		return s.endCall(ctx, c, "cancelled")
	case c.AnsweredAt == nil && ringing == 0 && missed > 0:
		return s.endCall(ctx, c, "missed")
	case c.AnsweredAt == nil && ringing == 0:
		return s.endCall(ctx, c, "declined")
	case c.AnsweredAt != nil && joined < 2:
		return s.endCall(ctx, c, "completed")
	}
	s.Pub.To(ctx, c.memberIDs(), "call.updated", c)
	return nil
}

func fmtCallLength(ms int64) string {
	sec := ms / 1000
	if sec >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", sec/3600, sec/60%60, sec%60)
	}
	return fmt.Sprintf("%d:%02d", sec/60, sec%60)
}

// callSummary is the chat record, e.g. "โทรเสียง · 5:32".
func callSummary(kind, outcome string, length int64) string {
	label := "โทรเสียง"
	if kind == "video" {
		label = "วิดีโอคอล"
	}
	switch outcome {
	case "completed":
		return label + " · " + fmtCallLength(length)
	case "declined":
		return label + " · ปฏิเสธสาย"
	case "cancelled":
		return label + " · ยกเลิกการโทร"
	case "quiet":
		return label + " · ผู้รับตั้งห้ามรบกวน"
	}
	return label + " · ไม่มีผู้รับสาย"
}

// endCall closes the call once (several servers may race), records it in the
// chat, stops phones ringing and closes the media room.
func (s *Server) endCall(ctx context.Context, c *callDTO, outcome string) error {
	t := now()
	var msg *messageDTO
	var members []string
	var stillRinging []string
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		res, err := tx.Exec(ctx, `UPDATE calls SET status = 'ended', outcome = ?, ended_at = ? WHERE id = ? AND status <> 'ended'`, outcome, t, c.ID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil // already ended elsewhere
		}
		if stillRinging, err = queryStrings(ctx, tx, `SELECT user_id FROM call_members WHERE call_id = ? AND state = 'ringing'`, c.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE call_members SET state = 'missed' WHERE call_id = ? AND state = 'ringing'`, c.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE call_members SET state = 'left', left_at = ? WHERE call_id = ? AND state = 'joined'`, t, c.ID); err != nil {
			return err
		}
		var length int64
		if c.AnsweredAt != nil {
			length = t - *c.AnsweredAt
		}
		caller := c.CallerID
		if msg, err = s.insertMessage(ctx, tx, c.ConversationID, &caller, nil, "system", callSummary(c.Kind, outcome, length), nil, nil); err != nil {
			return err
		}
		members, err = activeMembers(ctx, tx, c.ConversationID)
		return err
	})
	if err != nil {
		return err
	}
	if msg == nil {
		return nil
	}
	ended, err := readCall(ctx, s.DB, c.ID)
	if err == nil {
		s.Pub.To(ctx, ended.memberIDs(), "call.updated", ended)
	}
	s.Pub.To(ctx, members, "message.new", msg)
	if len(stillRinging) > 0 {
		s.queuePush(ctx, stillRinging, "", "", map[string]string{"type": "call.end", "callId": c.ID})
	}
	if outcome == "missed" || outcome == "cancelled" {
		s.pushMessage(ctx, msg, stillRinging)
	}
	go func() {
		bg, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		room := callRoomPrefix + c.ID
		if err := s.roomService(bg, "DeleteRoom", room, map[string]string{"room": room}, nil); err != nil && !errors.Is(err, errMediaNotFound) {
			s.Log.Warn("close call room", "call", c.ID, "err", err)
		}
	}()
	return nil
}

// ExpireCallsOnce stops ringing after the ring time and closes forgotten calls.
func (s *Server) ExpireCallsOnce(ctx context.Context) {
	cut := now() - s.ringFor().Milliseconds()
	ids, err := queryStrings(ctx, s.DB, `SELECT DISTINCT k.id FROM calls k JOIN call_members m ON m.call_id = k.id
		WHERE k.status <> 'ended' AND m.state = 'ringing' AND k.created_at <= ?`, cut)
	if err != nil {
		return
	}
	for _, id := range ids {
		if _, err := s.DB.Exec(ctx, `UPDATE call_members SET state = 'missed' WHERE call_id = ? AND state = 'ringing'`, id); err != nil {
			continue
		}
		if err := s.settleCall(ctx, id); err != nil {
			s.Log.Warn("expire call", "call", id, "err", err)
		}
	}
	stale, err := queryStrings(ctx, s.DB, `SELECT id FROM calls WHERE status <> 'ended' AND created_at < ?`, now()-callMaxLength.Milliseconds())
	if err != nil {
		return
	}
	for _, id := range stale {
		if c, err := readCall(ctx, s.DB, id); err == nil {
			_ = s.endCall(ctx, c, "completed")
		}
	}
}

// RunCalls checks ringing calls every second until ctx ends.
func (s *Server) RunCalls(ctx context.Context) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.ExpireCallsOnce(ctx)
		}
	}
}

// callMediaEvent applies LiveKit room events to a call: someone whose app
// closed without hanging up is treated as having left.
func (s *Server) callMediaEvent(ctx context.Context, callID, event, uid string) {
	c, err := readCall(ctx, s.DB, callID)
	if err != nil || c.Status == "ended" {
		return
	}
	switch event {
	case "participant_left":
		if c.state(uid) == "joined" {
			_ = s.callMemberDone(ctx, callID, uid, false)
		}
	case "room_finished":
		outcome := "completed"
		if c.AnsweredAt == nil {
			outcome = "cancelled"
		}
		_ = s.endCall(ctx, c, outcome)
	}
}
