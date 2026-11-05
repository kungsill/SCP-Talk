package api

import (
	"context"
	"database/sql"
	"net/http"
	"strings"
	"time"

	"scptalk/server/internal/db"
)

// Tasks (OA): assign work with a due date and priority, track status,
// discuss in comments, create from a chat message, and remind before and
// after the due time. Visible to the creator, the assignee and org admins.

type taskComment struct {
	ID        string `json:"id"`
	UserID    string `json:"userId"`
	UserName  string `json:"userName"`
	Body      string `json:"body"`
	CreatedAt int64  `json:"createdAt"`
}

type taskDTO struct {
	ID                   string        `json:"id"`
	OrgID                string        `json:"orgId"`
	Title                string        `json:"title"`
	Description          string        `json:"description"`
	CreatorID            string        `json:"creatorId"`
	CreatorName          string        `json:"creatorName"`
	AssigneeID           string        `json:"assigneeId"`
	AssigneeName         string        `json:"assigneeName"`
	DueAt                *int64        `json:"dueAt"`
	Priority             string        `json:"priority"` // normal | high | urgent
	Status               string        `json:"status"`   // todo | doing | done | cancelled
	SourceConversationID *string       `json:"sourceConversationId"`
	SourceMessageID      *string       `json:"sourceMessageId"`
	CreatedAt            int64         `json:"createdAt"`
	UpdatedAt            int64         `json:"updatedAt"`
	CompletedAt          *int64        `json:"completedAt"`
	Overdue              bool          `json:"overdue"`
	Comments             []taskComment `json:"comments,omitempty"`
}

const taskCols = `t.id, t.org_id, t.title, t.description, t.creator_id, cu.display_name, t.assignee_id, au.display_name, t.due_at, t.priority, t.status,
 t.source_conversation_id, t.source_message_id, t.created_at, t.updated_at, t.completed_at`
const taskFrom = ` FROM tasks t JOIN users cu ON cu.id = t.creator_id JOIN users au ON au.id = t.assignee_id `

func scanTask(sc scanner) (*taskDTO, error) {
	t := &taskDTO{}
	var due, done sql.NullInt64
	var conv, msg sql.NullString
	if err := sc.Scan(&t.ID, &t.OrgID, &t.Title, &t.Description, &t.CreatorID, &t.CreatorName, &t.AssigneeID, &t.AssigneeName, &due, &t.Priority, &t.Status,
		&conv, &msg, &t.CreatedAt, &t.UpdatedAt, &done); err != nil {
		return nil, err
	}
	if due.Valid {
		t.DueAt = &due.Int64
		t.Overdue = (t.Status == "todo" || t.Status == "doing") && due.Int64 < now()
	}
	if done.Valid {
		t.CompletedAt = &done.Int64
	}
	if conv.Valid {
		t.SourceConversationID = &conv.String
	}
	if msg.Valid {
		t.SourceMessageID = &msg.String
	}
	return t, nil
}

var priorities = map[string]bool{"normal": true, "high": true, "urgent": true}
var taskStatuses = map[string]bool{"todo": true, "doing": true, "done": true, "cancelled": true}

func (s *Server) loadTask(ctx context.Context, id, uid string, comments bool) (*taskDTO, error) {
	t, err := scanTask(s.DB.QueryRow(ctx, `SELECT `+taskCols+taskFrom+` WHERE t.id = ?`, id))
	if err != nil {
		return nil, err
	}
	if t.CreatorID != uid && t.AssigneeID != uid {
		role, err := orgRole(ctx, s.DB, t.OrgID, uid)
		if err != nil {
			return nil, err
		}
		if roleRank[role] < roleRank["admin"] {
			return nil, errNotFound
		}
	}
	if !comments {
		return t, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT c.id, COALESCE(c.user_id, ''), COALESCE(u.display_name, ''), c.body, c.created_at FROM task_comments c LEFT JOIN users u ON u.id = c.user_id
		WHERE c.task_id = ? ORDER BY c.created_at, c.id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	t.Comments = []taskComment{}
	for rows.Next() {
		var c taskComment
		if err := rows.Scan(&c.ID, &c.UserID, &c.UserName, &c.Body, &c.CreatedAt); err != nil {
			return nil, err
		}
		t.Comments = append(t.Comments, c)
	}
	return t, rows.Err()
}

func (s *Server) taskComment(ctx context.Context, q db.Querier, taskID string, uid any, body string) error {
	_, err := q.Exec(ctx, `INSERT INTO task_comments (id, task_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)`, newID(), taskID, uid, clip(body, 2000), now())
	return err
}

func (s *Server) createTask(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		OrgID       string `json:"orgId"`
		Title       string `json:"title"`
		Description string `json:"description"`
		AssigneeID  string `json:"assigneeId"`
		DueAt       *int64 `json:"dueAt"`
		Priority    string `json:"priority"`
		MessageID   string `json:"messageId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	if _, err := s.requireOrg(r, in.OrgID, "member"); err != nil {
		return err
	}
	if !s.limiter.allow("task:"+me, 60) {
		return errf(429, "rate_limited", "สร้างงานบ่อยเกินไป")
	}
	title := clip(in.Title, 200)
	if title == "" {
		return badRequest("กรุณาระบุชื่องาน")
	}
	if in.AssigneeID == "" {
		in.AssigneeID = me
	}
	if err := s.validateOrgUsers(ctx, s.DB, in.OrgID, []string{in.AssigneeID}); err != nil {
		return err
	}
	if in.Priority == "" {
		in.Priority = "normal"
	}
	if !priorities[in.Priority] {
		return badRequest("ความสำคัญไม่ถูกต้อง")
	}
	var convID, msgID any
	if in.MessageID != "" {
		var cid, body string
		var secret bool
		var recalled sql.NullInt64
		if err := s.DB.QueryRow(ctx, `SELECT m.conversation_id, m.body, c.secret, m.recalled_at FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ?`, in.MessageID).
			Scan(&cid, &body, &secret, &recalled); err != nil {
			return err
		}
		if _, _, err := convMembership(ctx, s.DB, cid, me); err != nil {
			return errNotFound
		}
		convID, msgID = cid, in.MessageID
		if in.Description == "" && !secret && !recalled.Valid && !strings.HasPrefix(body, "enc:v1:") {
			in.Description = body
		}
	}
	id := newID()
	t0 := now()
	if _, err := s.DB.Exec(ctx, `INSERT INTO tasks (id, org_id, title, description, creator_id, assignee_id, due_at, priority, status, source_conversation_id, source_message_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'todo', ?, ?, ?, ?)`,
		id, in.OrgID, title, clip(in.Description, 5000), me, in.AssigneeID, in.DueAt, in.Priority, convID, msgID, t0, t0); err != nil {
		return err
	}
	t, err := s.loadTask(ctx, id, me, true)
	if err != nil {
		return err
	}
	if in.AssigneeID != me {
		body := t.CreatorName + " มอบหมาย \"" + title + "\""
		if t.DueAt != nil {
			body += " กำหนดส่ง " + fmtTime(*t.DueAt)
		}
		s.notify(ctx, []string{in.AssigneeID}, "task.assigned", "งานใหม่ถึงคุณ", body, map[string]string{"taskId": id})
	}
	s.Pub.To(ctx, []string{me, in.AssigneeID}, "task.updated", map[string]string{"taskId": id})
	writeJSON(w, 201, t)
	return nil
}

func (s *Server) listTasks(w http.ResponseWriter, r *http.Request) error {
	ctx, me := r.Context(), userID(r)
	qp := r.URL.Query()
	orgID := qp.Get("orgId")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	where := ` WHERE t.org_id = ?`
	args := []any{orgID}
	switch qp.Get("view") {
	case "created":
		where += ` AND t.creator_id = ?`
		args = append(args, me)
	case "all":
		if roleRank[role] < roleRank["admin"] {
			return errForbidden
		}
	default:
		where += ` AND t.assignee_id = ?`
		args = append(args, me)
	}
	switch qp.Get("status") {
	case "open":
		where += ` AND t.status IN ('todo', 'doing')`
	case "closed":
		where += ` AND t.status IN ('done', 'cancelled')`
	}
	rows, err := s.DB.Query(ctx, `SELECT `+taskCols+taskFrom+where+` ORDER BY CASE WHEN t.due_at IS NULL THEN 1 ELSE 0 END, t.due_at, t.created_at DESC LIMIT 500`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []*taskDTO{}
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return err
		}
		out = append(out, t)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) getTask(w http.ResponseWriter, r *http.Request) error {
	t, err := s.loadTask(r.Context(), r.PathValue("id"), userID(r), true)
	if err != nil {
		return err
	}
	writeJSON(w, 200, t)
	return nil
}

var statusText = map[string]string{"todo": "ต้องทำ", "doing": "กำลังทำ", "done": "เสร็จแล้ว", "cancelled": "ยกเลิก"}

// updateTask: the creator edits anything; the assignee moves the status.
func (s *Server) updateTask(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Title       *string `json:"title"`
		Description *string `json:"description"`
		AssigneeID  *string `json:"assigneeId"`
		DueAt       *int64  `json:"dueAt"`
		ClearDue    bool    `json:"clearDue"`
		Priority    *string `json:"priority"`
		Status      *string `json:"status"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me, id := r.Context(), userID(r), r.PathValue("id")
	t, err := s.loadTask(ctx, id, me, false)
	if err != nil {
		return err
	}
	creator := t.CreatorID == me
	role, _ := orgRole(ctx, s.DB, t.OrgID, me)
	admin := roleRank[role] >= roleRank["admin"]
	editsDetails := in.Title != nil || in.Description != nil || in.AssigneeID != nil || in.DueAt != nil || in.ClearDue || in.Priority != nil
	if editsDetails && !creator && !admin {
		return errf(403, "forbidden", "แก้รายละเอียดได้เฉพาะผู้สั่งงาน")
	}
	if in.Status != nil && !creator && !admin && t.AssigneeID != me {
		return errForbidden
	}
	if in.Status != nil && *in.Status == "cancelled" && !creator && !admin {
		return errf(403, "forbidden", "ยกเลิกงานได้เฉพาะผู้สั่งงาน")
	}
	// Names are looked up before the transaction: SQLite allows one connection.
	myName := s.displayNames(ctx, []string{me})
	newAssignee := ""
	if in.AssigneeID != nil {
		newAssignee = s.displayNames(ctx, []string{*in.AssigneeID})
	}
	var notes []string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		set := func(col string, v any) error {
			_, err := tx.Exec(ctx, `UPDATE tasks SET `+col+` = ?, updated_at = ? WHERE id = ?`, v, now(), id)
			return err
		}
		if in.Title != nil {
			v := clip(*in.Title, 200)
			if v == "" {
				return badRequest("กรุณาระบุชื่องาน")
			}
			if err := set("title", v); err != nil {
				return err
			}
		}
		if in.Description != nil {
			if err := set("description", clip(*in.Description, 5000)); err != nil {
				return err
			}
		}
		if in.Priority != nil {
			if !priorities[*in.Priority] {
				return badRequest("ความสำคัญไม่ถูกต้อง")
			}
			if err := set("priority", *in.Priority); err != nil {
				return err
			}
		}
		if in.DueAt != nil || in.ClearDue {
			var v any
			if !in.ClearDue {
				v = *in.DueAt
			}
			if _, err := tx.Exec(ctx, `UPDATE tasks SET due_at = ?, due_reminded_at = NULL, overdue_reminded_at = NULL, updated_at = ? WHERE id = ?`, v, now(), id); err != nil {
				return err
			}
			notes = append(notes, "เปลี่ยนกำหนดส่ง")
		}
		if in.AssigneeID != nil && *in.AssigneeID != t.AssigneeID {
			if err := s.validateOrgUsers(ctx, tx, t.OrgID, []string{*in.AssigneeID}); err != nil {
				return err
			}
			if err := set("assignee_id", *in.AssigneeID); err != nil {
				return err
			}
			notes = append(notes, "เปลี่ยนผู้รับผิดชอบเป็น "+newAssignee)
		}
		if in.Status != nil && *in.Status != t.Status {
			if !taskStatuses[*in.Status] {
				return badRequest("สถานะไม่ถูกต้อง")
			}
			var done any
			if *in.Status == "done" {
				done = now()
			}
			if _, err := tx.Exec(ctx, `UPDATE tasks SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?`, *in.Status, done, now(), id); err != nil {
				return err
			}
			notes = append(notes, "เปลี่ยนสถานะเป็น "+statusText[*in.Status])
		}
		for _, n := range notes {
			if err := s.taskComment(ctx, tx, id, nil, myName+" "+n); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	out, err := s.loadTask(ctx, id, me, true)
	if err != nil {
		return err
	}
	others := []string{}
	for _, u := range uniq([]string{out.CreatorID, out.AssigneeID, t.AssigneeID}, me) {
		others = append(others, u)
	}
	if len(notes) > 0 && len(others) > 0 {
		s.notify(ctx, others, "task.updated", "งานมีการเปลี่ยนแปลง", "\""+out.Title+"\": "+strings.Join(notes, ", "), map[string]string{"taskId": id})
	}
	s.Pub.To(ctx, uniq([]string{out.CreatorID, out.AssigneeID, t.AssigneeID, me}, ""), "task.updated", map[string]string{"taskId": id})
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) commentTask(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Body string `json:"body"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	body := clip(in.Body, 2000)
	if body == "" {
		return badRequest("ความเห็นว่าง")
	}
	ctx, me, id := r.Context(), userID(r), r.PathValue("id")
	t, err := s.loadTask(ctx, id, me, false)
	if err != nil {
		return err
	}
	if err := s.taskComment(ctx, s.DB, id, me, body); err != nil {
		return err
	}
	if others := uniq([]string{t.CreatorID, t.AssigneeID}, me); len(others) > 0 {
		s.notify(ctx, others, "task.comment", "ความเห็นในงาน", s.displayNames(ctx, []string{me})+": "+clip(body, 100), map[string]string{"taskId": id})
	}
	s.Pub.To(ctx, uniq([]string{t.CreatorID, t.AssigneeID}, ""), "task.updated", map[string]string{"taskId": id})
	out, err := s.loadTask(ctx, id, me, true)
	if err != nil {
		return err
	}
	writeJSON(w, 201, out)
	return nil
}

// taskReminders notifies once an hour before the due time and once when overdue.
// The conditional UPDATE claims each reminder so several instances never double-send.
func (s *Server) taskReminders(ctx context.Context) {
	soon := time.Now().Add(time.Hour).UnixMilli()
	type pending struct{ id, title, assignee, creator string }
	collect := func(query string, args ...any) []pending {
		rows, err := s.DB.Query(ctx, query, args...)
		if err != nil {
			s.Log.Error("task reminder query", "err", err)
			return nil
		}
		defer rows.Close()
		var out []pending
		for rows.Next() {
			var p pending
			if rows.Scan(&p.id, &p.title, &p.assignee, &p.creator) == nil {
				out = append(out, p)
			}
		}
		return out
	}
	for _, p := range collect(`SELECT id, title, assignee_id, creator_id FROM tasks WHERE status IN ('todo', 'doing') AND due_at IS NOT NULL AND due_at > ? AND due_at <= ? AND due_reminded_at IS NULL`, now(), soon) {
		if res, err := s.DB.Exec(ctx, `UPDATE tasks SET due_reminded_at = ? WHERE id = ? AND due_reminded_at IS NULL`, now(), p.id); err == nil {
			if n, _ := res.RowsAffected(); n == 1 {
				s.notify(ctx, []string{p.assignee}, "task.due", "งานใกล้ถึงกำหนด", "\""+p.title+"\" ครบกำหนดภายใน 1 ชั่วโมง", map[string]string{"taskId": p.id})
			}
		}
	}
	for _, p := range collect(`SELECT id, title, assignee_id, creator_id FROM tasks WHERE status IN ('todo', 'doing') AND due_at IS NOT NULL AND due_at <= ? AND overdue_reminded_at IS NULL`, now()) {
		if res, err := s.DB.Exec(ctx, `UPDATE tasks SET overdue_reminded_at = ? WHERE id = ? AND overdue_reminded_at IS NULL`, now(), p.id); err == nil {
			if n, _ := res.RowsAffected(); n == 1 {
				s.notify(ctx, uniq([]string{p.assignee, p.creator}, ""), "task.overdue", "งานเลยกำหนด", "\""+p.title+"\" เลยกำหนดส่งแล้ว", map[string]string{"taskId": p.id})
			}
		}
	}
}

// RunTaskRemindersOnce runs one reminder pass (tests and ops tooling).
func (s *Server) RunTaskRemindersOnce(ctx context.Context) { s.taskReminders(ctx) }
