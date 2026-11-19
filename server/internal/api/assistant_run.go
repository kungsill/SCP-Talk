package api

import (
	"context"
	"database/sql"
	"regexp"
	"strings"
	"time"

	"scptalk/server/internal/ai"
	"scptalk/server/internal/db"
)

// Running น้องชมพู from chat. The asker's message is saved and delivered as
// usual first; the answer is worked out in the background, so chat never
// waits for (or breaks because of) an AI service.

type assistantJob struct {
	OrgID, ConvID, AskerID, Question, Place, Mode, ReplyTo string
}

// assistantAfterMessage is called by sendMessage after a text message is
// saved: a message in the asker's private room, or "@น้องชมพู" in a group.
func (s *Server) assistantAfterMessage(ctx context.Context, msg *messageDTO, convID, me string) {
	if msg == nil || msg.Type != "text" {
		return
	}
	var org, owner, mode string
	err := s.DB.QueryRow(ctx, `SELECT org_id,user_id,mode FROM ai_rooms WHERE conversation_id=?`, convID).Scan(&org, &owner, &mode)
	if err == nil {
		if owner == me {
			s.startAssistant(assistantJob{OrgID: org, ConvID: convID, AskerID: me, Question: msg.Body, Place: "direct", Mode: mode, ReplyTo: msg.ID})
		}
		return
	}
	if err != sql.ErrNoRows || !strings.Contains(msg.Body, "@") {
		return
	}
	var typ string
	var orgID sql.NullString
	if s.DB.QueryRow(ctx, `SELECT type, org_id FROM conversations WHERE id=?`, convID).Scan(&typ, &orgID) != nil || typ != "group" || !orgID.Valid {
		return
	}
	a, err := s.loadAssistant(ctx, s.DB, orgID.String)
	if err != nil || a == nil || !a.Enabled || !a.GroupMention || !strings.Contains(msg.Body, "@"+a.Name) {
		return
	}
	s.startAssistant(assistantJob{OrgID: orgID.String, ConvID: convID, AskerID: me, Question: msg.Body, Place: "group", Mode: a.DefaultMode, ReplyTo: msg.ID})
}

func (s *Server) startAssistant(job assistantJob) {
	if !s.limiter.allow("ai:"+job.AskerID, 20) {
		go s.postAssistant(context.Background(), job, "ถามถี่เกินไปค่ะ รอสักครู่แล้วถามใหม่นะคะ", nil)
		return
	}
	go s.runAssistant(job)
}

var mentionRe = regexp.MustCompile(`@\S+`)

func (s *Server) runAssistant(job assistantJob) {
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
	defer cancel()
	defer func() {
		if p := recover(); p != nil {
			s.Log.Error("assistant panic", "err", p)
		}
	}()
	a, err := s.loadAssistant(ctx, s.DB, job.OrgID)
	if err != nil || a == nil {
		return
	}
	if !a.Enabled {
		if job.Place == "direct" {
			s.postAssistant(ctx, job, "น้องชมพูปิดให้บริการชั่วคราวค่ะ แชตอื่นยังใช้งานได้ตามปกติ", a)
		}
		return
	}
	role, err := orgRole(ctx, s.DB, job.OrgID, job.AskerID)
	if err != nil || role == "" {
		return // no longer a member
	}
	// One answer at a time per few people on a CPU server: wait in line, but not forever.
	select {
	case s.aiSem <- struct{}{}:
		defer func() { <-s.aiSem }()
	case <-time.After(90 * time.Second):
		s.postAssistant(ctx, job, "ตอนนี้มีคำถามรอคิวเยอะค่ะ กรุณาถามใหม่อีกครั้งในอีกสักครู่นะคะ", a)
		return
	}
	stop := s.assistantTyping(job, a)
	defer stop()

	question := strings.TrimSpace(strings.ReplaceAll(job.Question, "@"+a.Name, ""))
	if job.Place == "group" {
		question = strings.TrimSpace(mentionRe.ReplaceAllString(question, ""))
	}
	if question == "" {
		s.postAssistant(ctx, job, "สวัสดีค่ะ มีอะไรให้น้องชมพูช่วยไหมคะ พิมพ์คำถามต่อจาก @"+a.Name+" ได้เลยค่ะ", a)
		return
	}
	analysis := ai.Analyze(question)
	var passages []ai.Passage
	if analysis.Refusal == "" {
		passages, err = s.knowledgeFor(ctx, job.OrgID, job.AskerID, role, question, job.Place == "group")
		if err != nil {
			s.Log.Error("assistant knowledge", "err", err)
		}
	}
	rows, err := s.providerRows(ctx, job.OrgID)
	if err != nil {
		s.Log.Error("assistant providers", "err", err)
	}
	mode := job.Mode
	if mode == "" || (mode == ai.ModeDual && (!canDual(a, role) || job.Place == "group")) {
		mode = a.DefaultMode
	}
	call := s.aiCall
	if call == nil {
		call = ai.Call
	}
	res := ai.Answer(ctx, call, ai.Request{Question: question, Analysis: analysis, Passages: passages, Mode: mode, Providers: providerConfigs(rows), Group: job.Place == "group"})
	s.postAssistant(ctx, job, res.Text, a)
	if _, err := s.DB.Exec(context.Background(), `INSERT INTO ai_usage (id,org_id,user_id,place,category,task,level,mode,outcome,provider_id,model,providers_used,sources,prompt_tokens,completion_tokens,latency_ms,created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		newID(), job.OrgID, job.AskerID, job.Place, analysis.Category, analysis.Task, res.Level.String(), mode, res.Outcome, nullIfEmpty(res.ProviderID), res.Model,
		strings.Join(res.Used, ","), res.Sources, res.PromptTokens, res.CompletionTokens, res.Latency.Milliseconds(), now()); err != nil {
		s.Log.Error("assistant usage", "err", err)
	}
}

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// assistantTyping shows "น้องชมพู is typing" until stopped.
func (s *Server) assistantTyping(job assistantJob, a *assistantRow) func() {
	done := make(chan struct{})
	go func() {
		t := time.NewTicker(4 * time.Second)
		defer t.Stop()
		for {
			members, err := activeMembers(context.Background(), s.DB, job.ConvID)
			if err == nil {
				s.Pub.To(context.Background(), members, "typing", map[string]string{"conversationId": job.ConvID, "userId": a.UserID, "name": a.Name})
			}
			select {
			case <-done:
				return
			case <-t.C:
			}
		}
	}()
	return func() { close(done) }
}

// postAssistant saves the answer as น้องชมพู's reply to the asker's message.
func (s *Server) postAssistant(ctx context.Context, job assistantJob, text string, a *assistantRow) {
	if a == nil {
		var err error
		if a, err = s.loadAssistant(ctx, s.DB, job.OrgID); err != nil || a == nil {
			return
		}
	}
	if ctx.Err() != nil {
		ctx = context.Background()
	}
	var msg *messageDTO
	var members []string
	bot := a.UserID
	var replyTo *string
	if job.ReplyTo != "" {
		replyTo = &job.ReplyTo
	}
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		var err error
		msg, err = s.insertMessage(ctx, tx, job.ConvID, &bot, nil, "text", clip(text, 5000), nil, replyTo)
		if err != nil {
			return err
		}
		members, err = activeMembers(ctx, tx, job.ConvID)
		return err
	})
	if err != nil {
		s.Log.Error("assistant reply", "err", err)
		return
	}
	s.Pub.To(ctx, members, "message.new", msg)
	s.pushMessage(ctx, msg, members)
}

// isAssistantRoom: a member's private room with น้องชมพู.
func (s *Server) isAssistantRoom(ctx context.Context, q db.Querier, convID string) bool {
	var n int
	return q.QueryRow(ctx, `SELECT COUNT(*) FROM ai_rooms WHERE conversation_id=?`, convID).Scan(&n) == nil && n > 0
}
