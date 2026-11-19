package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/db"
)

// Approval workflow (OA): organization templates with form fields and an
// ordered chain of approver steps; requests move step by step until approved,
// rejected, returned for changes, or withdrawn. Every action is logged.

type formField struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Type     string   `json:"type"` // text | textarea | number | money | date | select
	Required bool     `json:"required"`
	Options  []string `json:"options,omitempty"`
}

type stepDef struct {
	Name        string   `json:"name"`
	Mode        string   `json:"mode"` // any | all
	ApproverIDs []string `json:"approverIds"`
}

type templateDTO struct {
	ID          string      `json:"id"`
	OrgID       string      `json:"orgId"`
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Icon        string      `json:"icon"`
	Fields      []formField `json:"fields"`
	Steps       []stepDef   `json:"steps"` // empty: the requester chooses approvers
	CC          []string    `json:"cc"`
	Archived    bool        `json:"archived"`
}

var defaultTemplates = []templateDTO{
	{Name: "ขอลา", Icon: "🌴", Description: "ลาป่วย ลากิจ ลาพักร้อน", Fields: []formField{
		{Key: "leaveType", Label: "ประเภทการลา", Type: "select", Required: true, Options: []string{"ลาป่วย", "ลากิจ", "ลาพักร้อน", "ลาอื่นๆ"}},
		{Key: "from", Label: "ตั้งแต่วันที่", Type: "date", Required: true},
		{Key: "to", Label: "ถึงวันที่", Type: "date", Required: true},
		{Key: "reason", Label: "เหตุผล", Type: "textarea", Required: true},
	}},
	{Name: "เบิกเงิน", Icon: "💵", Description: "เบิกค่าใช้จ่ายที่สำรองจ่ายไป", Fields: []formField{
		{Key: "item", Label: "รายการ", Type: "text", Required: true},
		{Key: "amount", Label: "จำนวนเงิน (บาท)", Type: "money", Required: true},
		{Key: "date", Label: "วันที่จ่าย", Type: "date", Required: true},
		{Key: "detail", Label: "รายละเอียด", Type: "textarea"},
	}},
	{Name: "ขอซื้อ", Icon: "🛒", Description: "ขออนุมัติจัดซื้อวัสดุ/อุปกรณ์", Fields: []formField{
		{Key: "item", Label: "สิ่งที่ต้องการซื้อ", Type: "text", Required: true},
		{Key: "quantity", Label: "จำนวน", Type: "number", Required: true},
		{Key: "budget", Label: "งบประมาณ (บาท)", Type: "money", Required: true},
		{Key: "reason", Label: "เหตุผลความจำเป็น", Type: "textarea", Required: true},
	}},
	{Name: "ทั่วไป", Icon: "📝", Description: "คำขออนุมัติเรื่องอื่นๆ", Fields: []formField{
		{Key: "subject", Label: "เรื่อง", Type: "text", Required: true},
		{Key: "detail", Label: "รายละเอียด", Type: "textarea", Required: true},
	}},
}

func scanTemplate(sc scanner) (*templateDTO, error) {
	t := &templateDTO{}
	var fields, steps, cc string
	if err := sc.Scan(&t.ID, &t.OrgID, &t.Name, &t.Description, &t.Icon, &fields, &steps, &cc, &t.Archived); err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(fields), &t.Fields)
	_ = json.Unmarshal([]byte(steps), &t.Steps)
	_ = json.Unmarshal([]byte(cc), &t.CC)
	if t.Steps == nil {
		t.Steps = []stepDef{}
	}
	if t.CC == nil {
		t.CC = []string{}
	}
	return t, nil
}

const templateCols = `id, org_id, name, description, icon, fields, steps, cc, archived`

func (s *Server) seedTemplates(ctx context.Context, orgID string) error {
	return s.DB.InTx(ctx, func(tx *db.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM approval_templates WHERE org_id = ?`, orgID).Scan(&n); err != nil || n > 0 {
			return err
		}
		t := now()
		for _, d := range defaultTemplates {
			f, _ := json.Marshal(d.Fields)
			if _, err := tx.Exec(ctx, `INSERT INTO approval_templates (id, org_id, name, description, icon, fields, steps, cc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?)`,
				newID(), orgID, d.Name, d.Description, d.Icon, string(f), t, t); err != nil {
				return err
			}
		}
		return nil
	})
}

func (s *Server) listTemplates(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	if err := s.seedTemplates(r.Context(), orgID); err != nil {
		return err
	}
	q := `SELECT ` + templateCols + ` FROM approval_templates WHERE org_id = ? AND archived = FALSE AND system = '' ORDER BY created_at, name`
	if r.URL.Query().Get("all") == "1" && roleRank[role] >= roleRank["admin"] {
		q = `SELECT ` + templateCols + ` FROM approval_templates WHERE org_id = ? AND system = '' ORDER BY archived, created_at, name`
	}
	rows, err := s.DB.Query(r.Context(), q, orgID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []*templateDTO{}
	for rows.Next() {
		t, err := scanTemplate(rows)
		if err != nil {
			return err
		}
		out = append(out, t)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

var fieldTypes = map[string]bool{"text": true, "textarea": true, "number": true, "money": true, "date": true, "select": true}

// validateTemplate normalizes and checks a template definition.
func (s *Server) validateTemplate(ctx context.Context, orgID string, t *templateDTO) error {
	t.Name = clip(t.Name, 80)
	t.Description = clip(t.Description, 300)
	t.Icon = clip(t.Icon, 4)
	if t.Name == "" {
		return badRequest("กรุณาตั้งชื่อแม่แบบ")
	}
	if len(t.Fields) == 0 || len(t.Fields) > 30 {
		return badRequest("แม่แบบต้องมีช่องข้อมูล 1–30 ช่อง")
	}
	keys := map[string]bool{}
	for i := range t.Fields {
		f := &t.Fields[i]
		f.Label = clip(f.Label, 80)
		f.Key = strings.TrimSpace(f.Key)
		if f.Key == "" {
			f.Key = "f" + strconv.Itoa(i+1)
		}
		if f.Label == "" || !fieldTypes[f.Type] || keys[f.Key] || len(f.Key) > 40 {
			return badRequest("ช่องข้อมูลที่ " + strconv.Itoa(i+1) + " ไม่ถูกต้อง")
		}
		keys[f.Key] = true
		if f.Type == "select" {
			var opts []string
			for _, o := range f.Options {
				if o = clip(o, 80); o != "" {
					opts = append(opts, o)
				}
			}
			if len(opts) == 0 || len(opts) > 30 {
				return badRequest("ตัวเลือกของ \"" + f.Label + "\" ต้องมี 1–30 ข้อ")
			}
			f.Options = opts
		} else {
			f.Options = nil
		}
	}
	if err := s.validateSteps(ctx, orgID, t.Steps, ""); err != nil {
		return err
	}
	return s.validateOrgUsers(ctx, s.DB, orgID, t.CC)
}

func (s *Server) validateSteps(ctx context.Context, orgID string, steps []stepDef, requester string) error {
	if len(steps) > 10 {
		return badRequest("สายอนุมัติมีได้ไม่เกิน 10 ขั้น")
	}
	for i := range steps {
		st := &steps[i]
		st.Name = clip(st.Name, 60)
		if st.Name == "" {
			st.Name = "ขั้นที่ " + strconv.Itoa(i+1)
		}
		if st.Mode != "all" {
			st.Mode = "any"
		}
		st.ApproverIDs = uniq(st.ApproverIDs, "")
		if len(st.ApproverIDs) == 0 || len(st.ApproverIDs) > 20 {
			return badRequest(st.Name + ": ต้องมีผู้อนุมัติ 1–20 คน")
		}
		for _, a := range st.ApproverIDs {
			if a == requester {
				return badRequest("ผู้ขออนุมัติคำขอของตนเองไม่ได้")
			}
		}
		if err := s.validateOrgUsers(ctx, s.DB, orgID, st.ApproverIDs); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) createTemplate(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var t templateDTO
	if err := decode(r, &t); err != nil {
		return err
	}
	if err := s.validateTemplate(r.Context(), orgID, &t); err != nil {
		return err
	}
	f, _ := json.Marshal(t.Fields)
	st, _ := json.Marshal(t.Steps)
	cc, _ := json.Marshal(uniq(t.CC, ""))
	id := newID()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO approval_templates (id, org_id, name, description, icon, fields, steps, cc, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		id, orgID, t.Name, t.Description, t.Icon, string(f), string(st), string(cc), userID(r), now(), now()); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, orgID, "approval.template_create", id, t.Name)
	out, err := scanTemplate(s.DB.QueryRow(r.Context(), `SELECT `+templateCols+` FROM approval_templates WHERE id = ?`, id))
	if err != nil {
		return err
	}
	writeJSON(w, 201, out)
	return nil
}

func (s *Server) updateTemplate(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	cur, err := scanTemplate(s.DB.QueryRow(ctx, `SELECT `+templateCols+` FROM approval_templates WHERE id = ?`, r.PathValue("tid")))
	if err != nil {
		return err
	}
	if _, err := s.requireOrg(r, cur.OrgID, "admin"); err != nil {
		return err
	}
	var system string
	if err := s.DB.QueryRow(ctx, `SELECT system FROM approval_templates WHERE id = ?`, cur.ID).Scan(&system); err != nil || system != "" {
		return errNotFound
	}
	var in templateDTO
	if err := decode(r, &in); err != nil {
		return err
	}
	in.ID, in.OrgID = cur.ID, cur.OrgID
	if err := s.validateTemplate(ctx, cur.OrgID, &in); err != nil {
		return err
	}
	f, _ := json.Marshal(in.Fields)
	st, _ := json.Marshal(in.Steps)
	cc, _ := json.Marshal(uniq(in.CC, ""))
	if _, err := s.DB.Exec(ctx, `UPDATE approval_templates SET name = ?, description = ?, icon = ?, fields = ?, steps = ?, cc = ?, archived = ?, updated_at = ? WHERE id = ?`,
		in.Name, in.Description, in.Icon, string(f), string(st), string(cc), in.Archived, now(), cur.ID); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, cur.OrgID, "approval.template_update", cur.ID, in.Name)
	out, err := scanTemplate(s.DB.QueryRow(ctx, `SELECT `+templateCols+` FROM approval_templates WHERE id = ?`, cur.ID))
	if err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

// validateForm checks submitted values against the template fields.
func validateForm(fields []formField, form map[string]string) (map[string]string, error) {
	known := map[string]bool{}
	out := map[string]string{}
	for _, f := range fields {
		known[f.Key] = true
		v := strings.TrimSpace(form[f.Key])
		if v == "" {
			if f.Required {
				return nil, badRequest("กรุณากรอก \"" + f.Label + "\"")
			}
			continue
		}
		switch f.Type {
		case "text":
			if utf8.RuneCountInString(v) > 500 {
				return nil, badRequest("\"" + f.Label + "\" ยาวเกิน 500 ตัวอักษร")
			}
		case "textarea":
			if utf8.RuneCountInString(v) > 4000 {
				return nil, badRequest("\"" + f.Label + "\" ยาวเกิน 4,000 ตัวอักษร")
			}
		case "number", "money":
			n, err := strconv.ParseFloat(strings.ReplaceAll(v, ",", ""), 64)
			if err != nil || n < 0 || n > 1e12 {
				return nil, badRequest("\"" + f.Label + "\" ต้องเป็นตัวเลขที่ไม่ติดลบ")
			}
			v = strconv.FormatFloat(n, 'f', -1, 64)
		case "date":
			if _, err := time.Parse("2006-01-02", v); err != nil {
				return nil, badRequest("\"" + f.Label + "\" ต้องเป็นวันที่")
			}
		case "select":
			ok := false
			for _, o := range f.Options {
				ok = ok || o == v
			}
			if !ok {
				return nil, badRequest("\"" + f.Label + "\" ไม่อยู่ในตัวเลือก")
			}
		}
		out[f.Key] = v
	}
	for k := range form {
		if !known[k] {
			return nil, badRequest("มีช่องข้อมูลที่แม่แบบไม่รู้จัก: " + k)
		}
	}
	return out, nil
}

// ---------- requests ----------

type approverDTO struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
	Decision    string `json:"decision"`
	Comment     string `json:"comment"`
	DecidedAt   *int64 `json:"decidedAt"`
}

type stepDTO struct {
	Index     int           `json:"index"`
	Name      string        `json:"name"`
	Mode      string        `json:"mode"`
	Approvers []approverDTO `json:"approvers"`
}

type personDTO struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
}

type approvalEventDTO struct {
	ActorID   *string `json:"actorId"`
	ActorName string  `json:"actorName"`
	Action    string  `json:"action"`
	Detail    string  `json:"detail"`
	CreatedAt int64   `json:"createdAt"`
}

type approvalDTO struct {
	ID            string             `json:"id"`
	OrgID         string             `json:"orgId"`
	TemplateID    *string            `json:"templateId"`
	TemplateName  string             `json:"templateName"`
	RequesterID   string             `json:"requesterId"`
	RequesterName string             `json:"requesterName"`
	Title         string             `json:"title"`
	Summary       string             `json:"summary"`
	Fields        []formField        `json:"fields,omitempty"`
	Form          map[string]string  `json:"form,omitempty"`
	Status        string             `json:"status"` // pending | approved | rejected | returned | withdrawn
	CurrentStep   int                `json:"currentStep"`
	Steps         []stepDTO          `json:"steps,omitempty"`
	CC            []personDTO        `json:"cc,omitempty"`
	Events        []approvalEventDTO `json:"events,omitempty"`
	CreatedAt     int64              `json:"createdAt"`
	UpdatedAt     int64              `json:"updatedAt"`
	FinishedAt    *int64             `json:"finishedAt"`
	MyTurn        bool               `json:"myTurn"`
}

const approvalCols = `a.id, a.org_id, a.template_id, a.template_name, a.requester_id, u.display_name, a.title, a.fields, a.form, a.status, a.current_step, a.created_at, a.updated_at, a.finished_at`
const approvalFrom = ` FROM approval_requests a JOIN users u ON u.id = a.requester_id `

func scanApproval(sc scanner) (*approvalDTO, error) {
	a := &approvalDTO{}
	var tid sql.NullString
	var fields, form string
	var fin sql.NullInt64
	if err := sc.Scan(&a.ID, &a.OrgID, &tid, &a.TemplateName, &a.RequesterID, &a.RequesterName, &a.Title, &fields, &form, &a.Status, &a.CurrentStep, &a.CreatedAt, &a.UpdatedAt, &fin); err != nil {
		return nil, err
	}
	if tid.Valid {
		a.TemplateID = &tid.String
	}
	if fin.Valid {
		a.FinishedAt = &fin.Int64
	}
	_ = json.Unmarshal([]byte(fields), &a.Fields)
	_ = json.Unmarshal([]byte(form), &a.Form)
	var parts []string
	for _, f := range a.Fields {
		if v := a.Form[f.Key]; v != "" && f.Type != "textarea" {
			parts = append(parts, f.Label+": "+v)
		}
		if len(parts) == 3 {
			break
		}
	}
	a.Summary = clip(strings.Join(parts, " · "), 160)
	return a, nil
}

// approvalAccess reports whether uid may see the request (participant or org admin).
func (s *Server) approvalAccess(ctx context.Context, q db.Querier, a *approvalDTO, uid string) (bool, error) {
	if a.RequesterID == uid {
		return true, nil
	}
	var n int
	if err := q.QueryRow(ctx, `SELECT (SELECT COUNT(*) FROM approval_approvers WHERE request_id = ? AND user_id = ?) + (SELECT COUNT(*) FROM approval_cc WHERE request_id = ? AND user_id = ?)`,
		a.ID, uid, a.ID, uid).Scan(&n); err != nil {
		return false, err
	}
	if n > 0 {
		return true, nil
	}
	role, err := orgRole(ctx, q, a.OrgID, uid)
	return err == nil && roleRank[role] >= roleRank["admin"], err
}

func (s *Server) loadApproval(ctx context.Context, q db.Querier, id, uid string, full bool) (*approvalDTO, error) {
	a, err := scanApproval(q.QueryRow(ctx, `SELECT `+approvalCols+approvalFrom+` WHERE a.id = ?`, id))
	if err != nil {
		return nil, err
	}
	ok, err := s.approvalAccess(ctx, q, a, uid)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, errNotFound
	}
	rows, err := q.Query(ctx, `SELECT s.step_index, s.name, s.mode, ap.user_id, u.display_name, ap.decision, ap.comment, ap.decided_at
		FROM approval_steps s JOIN approval_approvers ap ON ap.request_id = s.request_id AND ap.step_index = s.step_index
		JOIN users u ON u.id = ap.user_id WHERE s.request_id = ? ORDER BY s.step_index, u.display_name`, id)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var idx int
		var name, mode string
		var ap approverDTO
		var at sql.NullInt64
		if err := rows.Scan(&idx, &name, &mode, &ap.UserID, &ap.DisplayName, &ap.Decision, &ap.Comment, &at); err != nil {
			rows.Close()
			return nil, err
		}
		if at.Valid {
			ap.DecidedAt = &at.Int64
		}
		if len(a.Steps) == 0 || a.Steps[len(a.Steps)-1].Index != idx {
			a.Steps = append(a.Steps, stepDTO{Index: idx, Name: name, Mode: mode})
		}
		st := &a.Steps[len(a.Steps)-1]
		st.Approvers = append(st.Approvers, ap)
		if a.Status == "pending" && idx == a.CurrentStep && ap.UserID == uid && ap.Decision == "pending" {
			a.MyTurn = true
		}
	}
	rows.Close()
	if !full {
		return a, nil
	}
	a.CC = []personDTO{}
	crow, err := q.Query(ctx, `SELECT c.user_id, u.display_name FROM approval_cc c JOIN users u ON u.id = c.user_id WHERE c.request_id = ? ORDER BY u.display_name`, id)
	if err != nil {
		return nil, err
	}
	for crow.Next() {
		var p personDTO
		if err := crow.Scan(&p.UserID, &p.DisplayName); err != nil {
			crow.Close()
			return nil, err
		}
		a.CC = append(a.CC, p)
	}
	crow.Close()
	erow, err := q.Query(ctx, `SELECT e.actor_id, COALESCE(u.display_name, ''), e.action, e.detail, e.created_at FROM approval_events e LEFT JOIN users u ON u.id = e.actor_id
		WHERE e.request_id = ? ORDER BY e.created_at, e.id`, id)
	if err != nil {
		return nil, err
	}
	defer erow.Close()
	a.Events = []approvalEventDTO{}
	for erow.Next() {
		var e approvalEventDTO
		var actor sql.NullString
		if err := erow.Scan(&actor, &e.ActorName, &e.Action, &e.Detail, &e.CreatedAt); err != nil {
			return nil, err
		}
		if actor.Valid {
			e.ActorID = &actor.String
		}
		a.Events = append(a.Events, e)
	}
	return a, erow.Err()
}

func approvalEvent(ctx context.Context, tx *db.Tx, id string, actor any, action, detail string) error {
	_, err := tx.Exec(ctx, `INSERT INTO approval_events (id, request_id, actor_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)`, newID(), id, actor, action, clip(detail, 1000), now())
	return err
}

func (s *Server) stepApprovers(ctx context.Context, q db.Querier, id string, step int) ([]string, error) {
	return queryStrings(ctx, q, `SELECT user_id FROM approval_approvers WHERE request_id = ? AND step_index = ? AND decision = 'pending'`, id, step)
}

func (s *Server) createApproval(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		TemplateID string            `json:"templateId"`
		Form       map[string]string `json:"form"`
		Steps      []stepDef         `json:"steps"`
		CC         []string          `json:"cc"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	t, err := scanTemplate(s.DB.QueryRow(ctx, `SELECT `+templateCols+` FROM approval_templates WHERE id = ?`, in.TemplateID))
	if err != nil {
		return err
	}
	if _, err := s.requireOrg(r, t.OrgID, "member"); err != nil {
		return err
	}
	if t.Archived {
		return badRequest("แม่แบบนี้ถูกปิดใช้งานแล้ว")
	}
	var system string
	if err := s.DB.QueryRow(ctx, `SELECT system FROM approval_templates WHERE id = ?`, t.ID).Scan(&system); err != nil {
		return err
	}
	if allowed, _ := ctx.Value(ctxAllowSystem).(bool); system != "" && !allowed {
		return badRequest("แม่แบบนี้ใช้ผ่านหน้าลงเวลาเท่านั้น")
	}
	if !s.limiter.allow("approval:"+me, 30) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	form, err := validateForm(t.Fields, in.Form)
	if err != nil {
		return err
	}
	steps := t.Steps
	if len(steps) == 0 { // the template lets the requester pick approvers
		steps = in.Steps
		if len(steps) == 0 {
			return badRequest("กรุณาเลือกผู้อนุมัติอย่างน้อย 1 คน")
		}
	}
	if err := s.validateSteps(ctx, t.OrgID, steps, me); err != nil {
		return err
	}
	cc := uniq(append(append([]string{}, t.CC...), in.CC...), me)
	if err := s.validateOrgUsers(ctx, s.DB, t.OrgID, cc); err != nil {
		return err
	}
	fields, _ := json.Marshal(t.Fields)
	formJSON, _ := json.Marshal(form)
	id := newID()
	var requesterName string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT display_name FROM users WHERE id = ?`, me).Scan(&requesterName); err != nil {
			return err
		}
		t0 := now()
		if _, err := tx.Exec(ctx, `INSERT INTO approval_requests (id, org_id, template_id, template_name, requester_id, title, fields, form, status, current_step, system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`,
			id, t.OrgID, t.ID, t.Name, me, t.Name+" · "+requesterName, string(fields), string(formJSON), system, t0, t0); err != nil {
			return err
		}
		for i, st := range steps {
			if _, err := tx.Exec(ctx, `INSERT INTO approval_steps (request_id, step_index, name, mode) VALUES (?, ?, ?, ?)`, id, i, st.Name, st.Mode); err != nil {
				return err
			}
			for _, u := range st.ApproverIDs {
				if _, err := tx.Exec(ctx, `INSERT INTO approval_approvers (request_id, step_index, user_id) VALUES (?, ?, ?)`, id, i, u); err != nil {
					return err
				}
			}
		}
		for _, u := range cc {
			if _, err := tx.Exec(ctx, `INSERT INTO approval_cc (request_id, user_id) VALUES (?, ?)`, id, u); err != nil {
				return err
			}
		}
		return approvalEvent(ctx, tx, id, me, "submitted", "")
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, t.OrgID, "approval.submit", id, t.Name)
	s.notifyApprovalTurn(ctx, id, t.Name, requesterName, steps[0].ApproverIDs)
	a, err := s.loadApproval(ctx, s.DB, id, me, true)
	if err != nil {
		return err
	}
	s.publishApproval(ctx, a)
	writeJSON(w, 201, a)
	return nil
}

func (s *Server) notifyApprovalTurn(ctx context.Context, id, name, requester string, users []string) {
	s.notify(ctx, users, "approval.todo", "มีคำขอรออนุมัติ", requester+" ขออนุมัติ \""+name+"\"", map[string]string{"approvalId": id})
}

// publishApproval tells everyone involved that the request changed.
func (s *Server) publishApproval(ctx context.Context, a *approvalDTO) {
	users, err := queryStrings(ctx, s.DB, `SELECT requester_id FROM approval_requests WHERE id = ? UNION SELECT user_id FROM approval_approvers WHERE request_id = ? UNION SELECT user_id FROM approval_cc WHERE request_id = ?`, a.ID, a.ID, a.ID)
	if err == nil {
		s.Pub.To(ctx, users, "approval.updated", map[string]string{"approvalId": a.ID, "status": a.Status})
	}
}

func (s *Server) listApprovals(w http.ResponseWriter, r *http.Request) error {
	ctx, me := r.Context(), userID(r)
	qp := r.URL.Query()
	orgID := qp.Get("orgId")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	var where string
	args := []any{orgID}
	switch qp.Get("box") {
	case "todo":
		where = ` AND a.status = 'pending' AND EXISTS (SELECT 1 FROM approval_approvers p WHERE p.request_id = a.id AND p.step_index = a.current_step AND p.user_id = ? AND p.decision = 'pending')`
		args = append(args, me)
	case "done":
		where = ` AND EXISTS (SELECT 1 FROM approval_approvers p WHERE p.request_id = a.id AND p.user_id = ? AND p.decision <> 'pending')`
		args = append(args, me)
	case "cc":
		where = ` AND EXISTS (SELECT 1 FROM approval_cc c WHERE c.request_id = a.id AND c.user_id = ?)`
		args = append(args, me)
	case "all":
		if roleRank[role] < roleRank["admin"] {
			return errForbidden
		}
	default: // mine
		where = ` AND a.requester_id = ?`
		args = append(args, me)
	}
	if st := qp.Get("status"); st != "" {
		where += ` AND a.status = ?`
		args = append(args, st)
	}
	rows, err := s.DB.Query(ctx, `SELECT `+approvalCols+approvalFrom+` WHERE a.org_id = ?`+where+` ORDER BY a.updated_at DESC LIMIT 200`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []*approvalDTO{}
	for rows.Next() {
		a, err := scanApproval(rows)
		if err != nil {
			return err
		}
		a.Fields, a.Form = nil, nil
		out = append(out, a)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) getApproval(w http.ResponseWriter, r *http.Request) error {
	a, err := s.loadApproval(r.Context(), s.DB, r.PathValue("id"), userID(r), true)
	if err != nil {
		return err
	}
	writeJSON(w, 200, a)
	return nil
}

func (s *Server) decideApproval(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Decision string `json:"decision"` // approve | reject | return
		Comment  string `json:"comment"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	decision := map[string]string{"approve": "approved", "reject": "rejected", "return": "returned"}[in.Decision]
	if decision == "" {
		return badRequest("decision ต้องเป็น approve, reject หรือ return")
	}
	comment := clip(in.Comment, 2000)
	if decision != "approved" && comment == "" {
		return badRequest("กรุณาระบุเหตุผล")
	}
	ctx, me, id := r.Context(), userID(r), r.PathValue("id")
	var next []string
	var a *approvalDTO
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		var err error
		a, err = s.loadApproval(ctx, tx, id, me, false)
		if err != nil {
			return err
		}
		if !a.MyTurn {
			return errf(409, "not_your_turn", "คำขอนี้ไม่ได้รอการตัดสินใจจากคุณ")
		}
		res, err := tx.Exec(ctx, `UPDATE approval_approvers SET decision = ?, comment = ?, decided_at = ? WHERE request_id = ? AND step_index = ? AND user_id = ? AND decision = 'pending'`,
			decision, comment, now(), id, a.CurrentStep, me)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return errf(409, "not_your_turn", "คำขอนี้ไม่ได้รอการตัดสินใจจากคุณ")
		}
		if err := approvalEvent(ctx, tx, id, me, decision, comment); err != nil {
			return err
		}
		finish := func(status string) error {
			_, err := tx.Exec(ctx, `UPDATE approval_requests SET status = ?, updated_at = ?, finished_at = ? WHERE id = ?`, status, now(), now(), id)
			a.Status = status
			return err
		}
		switch decision {
		case "rejected":
			return finish("rejected")
		case "returned":
			a.Status = "returned"
			_, err := tx.Exec(ctx, `UPDATE approval_requests SET status = 'returned', updated_at = ? WHERE id = ?`, now(), id)
			return err
		}
		step := a.Steps[a.CurrentStep]
		done := step.Mode == "any"
		if !done {
			left, err := s.stepApprovers(ctx, tx, id, a.CurrentStep)
			if err != nil {
				return err
			}
			done = len(left) == 0
		}
		if !done {
			_, err := tx.Exec(ctx, `UPDATE approval_requests SET updated_at = ? WHERE id = ?`, now(), id)
			return err
		}
		if a.CurrentStep+1 < len(a.Steps) {
			a.CurrentStep++
			if _, err := tx.Exec(ctx, `UPDATE approval_requests SET current_step = ?, updated_at = ? WHERE id = ?`, a.CurrentStep, now(), id); err != nil {
				return err
			}
			next, err = s.stepApprovers(ctx, tx, id, a.CurrentStep)
			return err
		}
		return finish("approved")
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, a.OrgID, "approval."+decision, id, comment)
	if len(next) > 0 {
		s.notifyApprovalTurn(ctx, id, a.TemplateName, a.RequesterName, next)
	}
	if a.Status == "approved" {
		s.onApprovalApproved(ctx, id)
	}
	if a.Status != "pending" {
		label := map[string]string{"approved": "อนุมัติแล้ว", "rejected": "ไม่อนุมัติ", "returned": "ส่งกลับให้แก้ไข"}[a.Status]
		s.notify(ctx, []string{a.RequesterID}, "approval.result", "คำขอ"+label, "\""+a.TemplateName+"\" "+label, map[string]string{"approvalId": id})
		if a.Status == "approved" || a.Status == "rejected" {
			cc, _ := queryStrings(ctx, s.DB, `SELECT user_id FROM approval_cc WHERE request_id = ?`, id)
			s.notify(ctx, cc, "approval.cc", "สำเนาผลการอนุมัติ", a.RequesterName+" · \""+a.TemplateName+"\" "+label, map[string]string{"approvalId": id})
		}
	}
	out, err := s.loadApproval(ctx, s.DB, id, me, true)
	if err != nil {
		return err
	}
	s.publishApproval(ctx, out)
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) withdrawApproval(w http.ResponseWriter, r *http.Request) error {
	ctx, me, id := r.Context(), userID(r), r.PathValue("id")
	a, err := s.loadApproval(ctx, s.DB, id, me, false)
	if err != nil {
		return err
	}
	if a.RequesterID != me {
		return errf(403, "forbidden", "ถอนได้เฉพาะผู้ขอ")
	}
	if a.Status != "pending" && a.Status != "returned" {
		return badRequest("คำขอนี้สิ้นสุดแล้ว")
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE approval_requests SET status = 'withdrawn', updated_at = ?, finished_at = ? WHERE id = ?`, now(), now(), id); err != nil {
			return err
		}
		return approvalEvent(ctx, tx, id, me, "withdrawn", "")
	})
	if err != nil {
		return err
	}
	out, err := s.loadApproval(ctx, s.DB, id, me, true)
	if err != nil {
		return err
	}
	s.publishApproval(ctx, out)
	writeJSON(w, 200, out)
	return nil
}

// resubmitApproval: after being returned, the requester edits the form and the chain restarts.
func (s *Server) resubmitApproval(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Form map[string]string `json:"form"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me, id := r.Context(), userID(r), r.PathValue("id")
	a, err := s.loadApproval(ctx, s.DB, id, me, false)
	if err != nil {
		return err
	}
	if a.RequesterID != me {
		return errf(403, "forbidden", "แก้ไขได้เฉพาะผู้ขอ")
	}
	if a.Status != "returned" {
		return badRequest("แก้ไขและส่งใหม่ได้เฉพาะคำขอที่ถูกส่งกลับ")
	}
	form, err := validateForm(a.Fields, in.Form)
	if err != nil {
		return err
	}
	formJSON, _ := json.Marshal(form)
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE approval_requests SET form = ?, status = 'pending', current_step = 0, updated_at = ? WHERE id = ?`, string(formJSON), now(), id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE approval_approvers SET decision = 'pending', comment = '', decided_at = NULL WHERE request_id = ?`, id); err != nil {
			return err
		}
		return approvalEvent(ctx, tx, id, me, "resubmitted", "")
	})
	if err != nil {
		return err
	}
	first, _ := s.stepApprovers(ctx, s.DB, id, 0)
	s.notifyApprovalTurn(ctx, id, a.TemplateName, a.RequesterName, first)
	out, err := s.loadApproval(ctx, s.DB, id, me, true)
	if err != nil {
		return err
	}
	s.publishApproval(ctx, out)
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) commentApproval(w http.ResponseWriter, r *http.Request) error {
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
	a, err := s.loadApproval(ctx, s.DB, id, me, false)
	if err != nil {
		return err
	}
	err = s.DB.InTx(ctx, func(tx *db.Tx) error { return approvalEvent(ctx, tx, id, me, "comment", body) })
	if err != nil {
		return err
	}
	users, _ := queryStrings(ctx, s.DB, `SELECT requester_id FROM approval_requests WHERE id = ? UNION SELECT user_id FROM approval_approvers WHERE request_id = ?`, id, id)
	var others []string
	for _, u := range users {
		if u != me {
			others = append(others, u)
		}
	}
	s.notify(ctx, others, "approval.comment", "ความเห็นในคำขออนุมัติ", s.displayNames(ctx, []string{me})+": "+clip(body, 100), map[string]string{"approvalId": id})
	out, err := s.loadApproval(ctx, s.DB, id, me, true)
	if err != nil {
		return err
	}
	s.publishApproval(ctx, a)
	writeJSON(w, 201, out)
	return nil
}

// approvalsOn closes an approvals route while the feature is switched off
// (SCP_APPROVALS=off); nothing is deleted.
func (s *Server) approvalsOn(fn handler) handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		if s.Cfg.ApprovalsOff {
			return errf(404, "feature_off", "ระบบอนุมัติปิดใช้งานอยู่")
		}
		return fn(w, r)
	}
}
