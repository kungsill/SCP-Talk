package api

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"scptalk/server/internal/db"
)

// Polls in chats: the creator writes a question and 2–10 choices; the poll is
// shown by a message in the chat (messages.poll_id). Members vote (one or
// several choices), change or take back their vote until the creator or a
// group admin closes it. Anonymous polls show counts only.

type pollOption struct {
	ID     string      `json:"id"`
	Text   string      `json:"text"`
	Count  int         `json:"count"`
	Mine   bool        `json:"mine"`
	Voters []boardUser `json:"voters,omitempty"`
}

type pollOut struct {
	ID             string       `json:"id"`
	ConversationID string       `json:"conversationId"`
	Question       string       `json:"question"`
	Multiple       bool         `json:"multiple"`
	Anonymous      bool         `json:"anonymous"`
	Closed         bool         `json:"closed"`
	Creator        boardUser    `json:"creator"`
	Voters         int          `json:"voters"`
	Options        []pollOption `json:"options"`
	CanClose       bool         `json:"canClose"`
}

func (s *Server) loadPoll(ctx context.Context, pid, me string) (*pollOut, string, error) {
	p := &pollOut{Options: []pollOption{}}
	var closed sql.NullInt64
	err := s.DB.QueryRow(ctx, `SELECT p.id, p.conversation_id, p.question, p.multiple, p.anonymous, p.closed_at, p.creator_id, u.display_name
		FROM polls p JOIN users u ON u.id = p.creator_id WHERE p.id = ?`, pid).Scan(&p.ID, &p.ConversationID, &p.Question, &p.Multiple, &p.Anonymous, &closed, &p.Creator.ID, &p.Creator.Name)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, "", errNotFound
	}
	if err != nil {
		return nil, "", err
	}
	role, _, err := convMembership(ctx, s.DB, p.ConversationID, me)
	if err != nil {
		return nil, "", err
	}
	p.Closed = closed.Valid
	p.CanClose = !p.Closed && canManage(role, p.Creator.ID, me)
	rows, err := s.DB.Query(ctx, `SELECT id, text FROM poll_options WHERE poll_id = ? ORDER BY sort`, pid)
	if err != nil {
		return nil, "", err
	}
	idx := map[string]int{}
	for rows.Next() {
		var o pollOption
		if rows.Scan(&o.ID, &o.Text) == nil {
			idx[o.ID] = len(p.Options)
			p.Options = append(p.Options, o)
		}
	}
	rows.Close()
	vrows, err := s.DB.Query(ctx, `SELECT v.option_id, v.user_id, u.display_name FROM poll_votes v JOIN users u ON u.id = v.user_id WHERE v.poll_id = ? ORDER BY v.created_at`, pid)
	if err != nil {
		return nil, "", err
	}
	defer vrows.Close()
	people := map[string]bool{}
	for vrows.Next() {
		var oid, uid, name string
		if vrows.Scan(&oid, &uid, &name) != nil {
			continue
		}
		i, ok := idx[oid]
		if !ok {
			continue
		}
		o := &p.Options[i]
		o.Count++
		o.Mine = o.Mine || uid == me
		if !p.Anonymous {
			o.Voters = append(o.Voters, boardUser{ID: uid, Name: name})
		}
		people[uid] = true
	}
	p.Voters = len(people)
	return p, role, vrows.Err()
}

func (s *Server) createPoll(w http.ResponseWriter, r *http.Request) error {
	convID := r.PathValue("id")
	ctx, me := r.Context(), userID(r)
	if _, _, err := convMembership(ctx, s.DB, convID, me); err != nil {
		return err
	}
	var in struct {
		Question  string   `json:"question"`
		Options   []string `json:"options"`
		Multiple  bool     `json:"multiple"`
		Anonymous bool     `json:"anonymous"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	q := strings.TrimSpace(in.Question)
	if q == "" || utf8.RuneCountInString(q) > 300 {
		return badRequest("คำถามต้องมี 1–300 ตัวอักษร")
	}
	var opts []string
	seen := map[string]bool{}
	for _, o := range in.Options {
		o = strings.TrimSpace(o)
		if o == "" || seen[o] {
			continue
		}
		if utf8.RuneCountInString(o) > 100 {
			return badRequest("ตัวเลือกยาวเกิน 100 ตัวอักษร")
		}
		seen[o] = true
		opts = append(opts, o)
	}
	if len(opts) < 2 || len(opts) > 10 {
		return badRequest("ต้องมีตัวเลือก 2–10 ข้อ (ไม่ซ้ำกัน)")
	}
	pid := newID()
	var msg *messageDTO
	var members []string
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO polls (id, conversation_id, creator_id, question, multiple, anonymous, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			pid, convID, me, q, in.Multiple, in.Anonymous, now()); err != nil {
			return err
		}
		for i, o := range opts {
			if _, err := tx.Exec(ctx, `INSERT INTO poll_options (id, poll_id, text, sort) VALUES (?, ?, ?, ?)`, newID(), pid, o, i); err != nil {
				return err
			}
		}
		sender := me
		m, err := s.insertMessage(ctx, tx, convID, &sender, nil, "text", "📊 โหวต: "+q, nil, nil)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE messages SET poll_id = ? WHERE id = ?`, pid, m.ID); err != nil {
			return err
		}
		m.PollID = &pid
		msg = m
		members, err = activeMembers(ctx, tx, convID)
		return err
	})
	if err != nil {
		return err
	}
	s.Pub.To(ctx, members, "message.new", msg)
	s.pushMessage(ctx, msg, members)
	p, _, err := s.loadPoll(ctx, pid, me)
	if err != nil {
		return err
	}
	writeJSON(w, 201, map[string]any{"poll": p, "message": msg})
	return nil
}

func (s *Server) getPoll(w http.ResponseWriter, r *http.Request) error {
	p, _, err := s.loadPoll(r.Context(), r.PathValue("pid"), userID(r))
	if err != nil {
		return err
	}
	writeJSON(w, 200, p)
	return nil
}

func (s *Server) pollChanged(ctx context.Context, p *pollOut) {
	if members, err := activeMembers(ctx, s.DB, p.ConversationID); err == nil {
		s.Pub.To(ctx, members, "poll.updated", map[string]string{"conversationId": p.ConversationID, "pollId": p.ID})
	}
}

func (s *Server) votePoll(w http.ResponseWriter, r *http.Request) error {
	ctx, me, pid := r.Context(), userID(r), r.PathValue("pid")
	p, _, err := s.loadPoll(ctx, pid, me)
	if err != nil {
		return err
	}
	if p.Closed {
		return errf(409, "poll_closed", "โหวตนี้ปิดแล้ว")
	}
	var in struct {
		OptionIDs []string `json:"optionIds"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	choice := cleanIDs(in.OptionIDs)
	valid := map[string]bool{}
	for _, o := range p.Options {
		valid[o.ID] = true
	}
	for _, c := range choice {
		if !valid[c] {
			return badRequest("ตัวเลือกไม่ถูกต้อง")
		}
	}
	if !p.Multiple && len(choice) > 1 {
		return badRequest("โหวตนี้เลือกได้ข้อเดียว")
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?`, pid, me); err != nil {
			return err
		}
		for _, c := range choice {
			if _, err := tx.Exec(ctx, `INSERT INTO poll_votes (poll_id, option_id, user_id, created_at) VALUES (?, ?, ?, ?)`, pid, c, me, now()); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	p, _, err = s.loadPoll(ctx, pid, me)
	if err != nil {
		return err
	}
	s.pollChanged(ctx, p)
	writeJSON(w, 200, p)
	return nil
}

func (s *Server) closePoll(w http.ResponseWriter, r *http.Request) error {
	ctx, me, pid := r.Context(), userID(r), r.PathValue("pid")
	p, _, err := s.loadPoll(ctx, pid, me)
	if err != nil {
		return err
	}
	if !p.CanClose {
		return errf(403, "forbidden", "ปิดโหวตได้เฉพาะคนสร้างหรือผู้ดูแลกลุ่ม")
	}
	if _, err := s.DB.Exec(ctx, `UPDATE polls SET closed_at = ? WHERE id = ? AND closed_at IS NULL`, now(), pid); err != nil {
		return err
	}
	p, _, err = s.loadPoll(ctx, pid, me)
	if err != nil {
		return err
	}
	s.pollChanged(ctx, p)
	writeJSON(w, 200, p)
	return nil
}

// typing tells the chat's other members someone is typing (shown for a few
// seconds; the browser sends it at most every few seconds while typing).
func (s *Server) typing(w http.ResponseWriter, r *http.Request) error {
	convID := r.PathValue("id")
	ctx, me := r.Context(), userID(r)
	if !s.limiter.allow("typing:"+me, 40) {
		w.WriteHeader(204)
		return nil
	}
	if _, _, err := convMembership(ctx, s.DB, convID, me); err != nil {
		return err
	}
	members, err := activeMembers(ctx, s.DB, convID)
	if err != nil {
		return err
	}
	others := members[:0]
	for _, m := range members {
		if m != me {
			others = append(others, m)
		}
	}
	s.Pub.To(ctx, others, "typing", map[string]string{"conversationId": convID, "userId": me, "name": s.displayNames(ctx, []string{me})})
	w.WriteHeader(204)
	return nil
}
