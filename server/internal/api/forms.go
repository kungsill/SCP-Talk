package api

import (
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"scptalk/server/internal/db"
)

// Internal organization forms. Question definitions and repeat policy are
// frozen after the first response, so historical rows retain their meaning.
type surveyForm struct {
	ID              string      `json:"id"`
	OrgID           string      `json:"orgId"`
	Title           string      `json:"title"`
	Description     string      `json:"description"`
	Fields          []formField `json:"fields"`
	Status          string      `json:"status"`
	Audience        string      `json:"audience"`
	AllowMultiple   bool        `json:"allowMultiple"`
	CreatedBy       string      `json:"createdBy"`
	CreatedAt       int64       `json:"createdAt"`
	UpdatedAt       int64       `json:"updatedAt"`
	Role            string      `json:"role"`
	CanSubmit       bool        `json:"canSubmit"`
	ResponseCount   int         `json:"responseCount"`
	MyResponseCount int         `json:"myResponseCount"`
}

const surveyCols = `id, org_id, title, description, fields, status, audience, allow_multiple, COALESCE(created_by, ''), created_at, updated_at`

func scanSurvey(sc scanner) (*surveyForm, error) {
	f := &surveyForm{}
	var fields string
	if err := sc.Scan(&f.ID, &f.OrgID, &f.Title, &f.Description, &fields, &f.Status, &f.Audience, &f.AllowMultiple, &f.CreatedBy, &f.CreatedAt, &f.UpdatedAt); err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(fields), &f.Fields); err != nil {
		return nil, err
	}
	return f, nil
}

func (s *Server) surveyRole(ctx context.Context, q db.Querier, f *surveyForm, uid string) (string, error) {
	role, err := orgRole(ctx, q, f.OrgID, uid)
	if err != nil || role == "" {
		return "", err
	}
	if roleRank[role] >= roleRank["admin"] || f.CreatedBy == uid {
		return "manager", nil
	}
	var explicit string
	err = q.QueryRow(ctx, `SELECT role FROM form_members WHERE form_id = ? AND user_id = ?`, f.ID, uid).Scan(&explicit)
	if err != nil && err != sql.ErrNoRows {
		return "", err
	}
	if explicit == "manager" || explicit == "analyst" {
		return explicit, nil
	}
	if f.Status == "draft" || f.Status == "archived" {
		return "", nil
	}
	if f.Audience == "org" || explicit == "respondent" {
		return "respondent", nil
	}
	return "", nil
}

func (s *Server) surveyAccess(r *http.Request, required string) (*surveyForm, error) {
	f, err := scanSurvey(s.DB.QueryRow(r.Context(), `SELECT `+surveyCols+` FROM forms WHERE id = ?`, r.PathValue("id")))
	if err != nil {
		return nil, err
	}
	f.Role, err = s.surveyRole(r.Context(), s.DB, f, userID(r))
	if err != nil {
		return nil, err
	}
	if f.Role == "" {
		return nil, errNotFound
	}
	if required == "manager" && f.Role != "manager" || required == "results" && f.Role == "respondent" {
		return nil, errf(403, "forbidden", "ไม่มีสิทธิ์จัดการฟอร์มหรือดูผลลัพธ์")
	}
	return f, nil
}

func (s *Server) surveyCounts(ctx context.Context, f *surveyForm, uid string) error {
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM form_responses WHERE form_id = ? AND user_id = ?`, f.ID, uid).Scan(&f.MyResponseCount); err != nil {
		return err
	}
	if f.Role != "respondent" {
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM form_responses WHERE form_id = ?`, f.ID).Scan(&f.ResponseCount); err != nil {
			return err
		}
	}
	f.CanSubmit = f.Status == "open" && (f.AllowMultiple || f.MyResponseCount == 0)
	return nil
}

func (s *Server) listForms(w http.ResponseWriter, r *http.Request) error {
	org := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, org, "member"); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT `+surveyCols+` FROM forms WHERE org_id = ? ORDER BY updated_at DESC LIMIT 500`, org)
	if err != nil {
		return err
	}
	all := []*surveyForm{}
	for rows.Next() {
		f, err := scanSurvey(rows)
		if err != nil {
			rows.Close()
			return err
		}
		all = append(all, f)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	out := []*surveyForm{}
	for _, f := range all {
		f.Role, err = s.surveyRole(r.Context(), s.DB, f, userID(r))
		if err != nil {
			return err
		}
		if f.Role == "" {
			continue
		}
		if err := s.surveyCounts(r.Context(), f, userID(r)); err != nil {
			return err
		}
		out = append(out, f)
	}
	writeJSON(w, 200, out)
	return nil
}

type surveyMember struct {
	UserID string `json:"userId"`
	Role   string `json:"role"`
}
type surveyInput struct {
	Title         string         `json:"title"`
	Description   string         `json:"description"`
	Fields        []formField    `json:"fields"`
	Status        string         `json:"status"`
	Audience      string         `json:"audience"`
	AllowMultiple bool           `json:"allowMultiple"`
	Members       []surveyMember `json:"members"`
}

func (s *Server) validateSurvey(ctx context.Context, org string, in *surveyInput) error {
	if in.Status == "" {
		in.Status = "draft"
	}
	if in.Audience == "" {
		in.Audience = "org"
	}
	if in.Status != "draft" && in.Status != "open" && in.Status != "closed" && in.Status != "archived" {
		return badRequest("สถานะฟอร์มไม่ถูกต้อง")
	}
	if in.Audience != "org" && in.Audience != "selected" {
		return badRequest("กลุ่มผู้ตอบไม่ถูกต้อง")
	}
	// Reuse the existing field-definition checks, without an approval chain.
	t := &templateDTO{Name: in.Title, Description: in.Description, Fields: in.Fields}
	if err := s.validateTemplate(ctx, org, t); err != nil {
		return err
	}
	in.Title, in.Description, in.Fields = t.Name, t.Description, t.Fields
	if len(in.Members) > 200 {
		return badRequest("สมาชิกฟอร์มมากเกินไป")
	}
	seen := map[string]bool{}
	for _, m := range in.Members {
		if seen[m.UserID] || (m.Role != "respondent" && m.Role != "analyst" && m.Role != "manager") {
			return badRequest("สมาชิกหรือสิทธิ์ฟอร์มไม่ถูกต้อง")
		}
		seen[m.UserID] = true
		if err := s.validateOrgUsers(ctx, s.DB, org, []string{m.UserID}); err != nil {
			return err
		}
	}
	return nil
}

func saveSurveyMembers(ctx context.Context, tx *db.Tx, id string, members []surveyMember) error {
	if _, err := tx.Exec(ctx, `DELETE FROM form_members WHERE form_id = ?`, id); err != nil {
		return err
	}
	for _, m := range members {
		if _, err := tx.Exec(ctx, `INSERT INTO form_members (form_id, user_id, role) VALUES (?, ?, ?)`, id, m.UserID, m.Role); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) createForm(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		surveyInput
		OrgID string `json:"orgId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if _, err := s.requireOrg(r, in.OrgID, "member"); err != nil {
		return err
	}
	if !s.limiter.allow("formcreate:"+userID(r), 60) {
		return errf(429, "rate_limited", "สร้างฟอร์มถี่เกินไป")
	}
	if err := s.validateSurvey(r.Context(), in.OrgID, &in.surveyInput); err != nil {
		return err
	}
	id := newID()
	fields, _ := json.Marshal(in.Fields)
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		if _, err := tx.Exec(r.Context(), `INSERT INTO forms (id, org_id, title, description, fields, status, audience, allow_multiple, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, in.OrgID, in.Title, in.Description, string(fields), in.Status, in.Audience, in.AllowMultiple, userID(r), now(), now()); err != nil {
			return err
		}
		return saveSurveyMembers(r.Context(), tx, id, in.Members)
	})
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, in.OrgID, "form.create", id, in.Title)
	r.SetPathValue("id", id)
	return s.getForm(w, r)
}

func (s *Server) getForm(w http.ResponseWriter, r *http.Request) error {
	f, err := s.surveyAccess(r, "")
	if err != nil {
		return err
	}
	if err := s.surveyCounts(r.Context(), f, userID(r)); err != nil {
		return err
	}
	members := []surveyMember{}
	if f.Role == "manager" {
		rows, err := s.DB.Query(r.Context(), `SELECT user_id, role FROM form_members WHERE form_id = ? ORDER BY user_id`, f.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var m surveyMember
			if err := rows.Scan(&m.UserID, &m.Role); err != nil {
				rows.Close()
				return err
			}
			members = append(members, m)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
	}
	status := 200
	if r.Method == http.MethodPost {
		status = 201
	}
	writeJSON(w, status, map[string]any{"form": f, "members": members})
	return nil
}

func (s *Server) updateForm(w http.ResponseWriter, r *http.Request) error {
	var in surveyInput
	if err := decode(r, &in); err != nil {
		return err
	}
	f, err := s.surveyAccess(r, "manager")
	if err != nil {
		return err
	}
	if err := s.validateSurvey(r.Context(), f.OrgID, &in); err != nil {
		return err
	}
	fields, _ := json.Marshal(in.Fields)
	err = s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		// Serialize definition changes and submissions on both SQLite and PostgreSQL.
		if _, err := tx.Exec(r.Context(), `UPDATE forms SET updated_at = updated_at WHERE id = ?`, f.ID); err != nil {
			return err
		}
		current, err := scanSurvey(tx.QueryRow(r.Context(), `SELECT `+surveyCols+` FROM forms WHERE id = ?`, f.ID))
		if err != nil {
			return err
		}
		role, err := s.surveyRole(r.Context(), tx, current, userID(r))
		if err != nil {
			return err
		}
		if role != "manager" {
			return errf(403, "forbidden", "ไม่มีสิทธิ์จัดการฟอร์ม")
		}
		var count int
		if err := tx.QueryRow(r.Context(), `SELECT COUNT(*) FROM form_responses WHERE form_id = ?`, f.ID).Scan(&count); err != nil {
			return err
		}
		original, _ := json.Marshal(current.Fields)
		if count > 0 && (string(original) != string(fields) || current.AllowMultiple != in.AllowMultiple) {
			return errf(409, "form_frozen", "มีคำตอบแล้ว ไม่สามารถเปลี่ยนคำถามหรือนโยบายตอบซ้ำได้ กรุณาสร้างฟอร์มใหม่")
		}
		if _, err := tx.Exec(r.Context(), `UPDATE forms SET title = ?, description = ?, fields = ?, status = ?, audience = ?, allow_multiple = ?, updated_at = ? WHERE id = ?`, in.Title, in.Description, string(fields), in.Status, in.Audience, in.AllowMultiple, now(), f.ID); err != nil {
			return err
		}
		return saveSurveyMembers(r.Context(), tx, f.ID, in.Members)
	})
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, f.OrgID, "form.update", f.ID, in.Status)
	return s.getForm(w, r)
}

func validateSurveyAnswers(fields []formField, answers map[string]string) (map[string]string, error) {
	normalized := map[string]string{}
	for k, v := range answers {
		normalized[k] = v
	}
	validation := append([]formField(nil), fields...)
	for i, f := range validation {
		if f.Type != "number" && f.Type != "money" {
			continue
		}
		v := strings.TrimSpace(normalized[f.Key])
		if v != "" {
			n, err := strconv.ParseFloat(strings.ReplaceAll(v, ",", ""), 64)
			if err != nil || math.IsNaN(n) || math.IsInf(n, 0) || math.Abs(n) > 1e12 || (f.Type == "money" && n < 0) {
				return nil, badRequest(f.Label + ": ตัวเลขไม่ถูกต้อง")
			}
			normalized[f.Key] = strconv.FormatFloat(n, 'f', -1, 64)
		}
		validation[i].Type = "text"
	}
	return validateForm(validation, normalized)
}

type surveyResponse struct {
	ID          string            `json:"id"`
	UserID      string            `json:"userId"`
	DisplayName string            `json:"displayName"`
	Answers     map[string]string `json:"answers"`
	SubmittedAt int64             `json:"submittedAt"`
}

func (s *Server) submitForm(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		ClientID string            `json:"clientId"`
		Answers  map[string]string `json:"answers"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if len(in.ClientID) < 8 || len(in.ClientID) > 64 {
		return badRequest("รหัสการส่งไม่ถูกต้อง")
	}
	f, err := s.surveyAccess(r, "")
	if err != nil {
		return err
	}
	if !s.limiter.allow("formsubmit:"+userID(r), 120) {
		return errf(429, "rate_limited", "ส่งคำตอบถี่เกินไป กรุณาลองใหม่ภายหลัง")
	}
	result := surveyResponse{}
	duplicate := false
	err = s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		if _, err := tx.Exec(r.Context(), `UPDATE forms SET updated_at = updated_at WHERE id = ?`, f.ID); err != nil {
			return err
		}
		current, err := scanSurvey(tx.QueryRow(r.Context(), `SELECT `+surveyCols+` FROM forms WHERE id = ?`, f.ID))
		if err != nil {
			return err
		}
		role, err := s.surveyRole(r.Context(), tx, current, userID(r))
		if err != nil {
			return err
		}
		if role == "" {
			return errNotFound
		}
		var stored string
		err = tx.QueryRow(r.Context(), `SELECT id, answers, submitted_at FROM form_responses WHERE form_id = ? AND user_id = ? AND client_id = ?`, f.ID, userID(r), in.ClientID).Scan(&result.ID, &stored, &result.SubmittedAt)
		if err == nil {
			duplicate = true
			result.UserID = userID(r)
			return json.Unmarshal([]byte(stored), &result.Answers)
		}
		if err != sql.ErrNoRows {
			return err
		}
		if current.Status != "open" {
			return errf(409, "form_closed", "ฟอร์มนี้ยังไม่เปิดหรือปิดรับคำตอบแล้ว")
		}
		if !current.AllowMultiple {
			var n int
			if err := tx.QueryRow(r.Context(), `SELECT COUNT(*) FROM form_responses WHERE form_id = ? AND user_id = ?`, f.ID, userID(r)).Scan(&n); err != nil {
				return err
			}
			if n > 0 {
				return errf(409, "already_submitted", "คุณส่งคำตอบฟอร์มนี้แล้ว")
			}
		}
		answers, err := validateSurveyAnswers(current.Fields, in.Answers)
		if err != nil {
			return err
		}
		encoded, _ := json.Marshal(answers)
		result = surveyResponse{ID: newID(), UserID: userID(r), Answers: answers, SubmittedAt: now()}
		_, err = tx.Exec(r.Context(), `INSERT INTO form_responses (id, form_id, user_id, client_id, answers, submitted_at) VALUES (?, ?, ?, ?, ?, ?)`, result.ID, f.ID, userID(r), in.ClientID, string(encoded), result.SubmittedAt)
		return err
	})
	if err != nil {
		return err
	}
	if !duplicate {
		s.audit(r.Context(), s.DB, r, f.OrgID, "form.submit", f.ID, result.ID)
	}
	status := 201
	if duplicate {
		status = 200
	}
	writeJSON(w, status, result)
	return nil
}

func surveyCSV(v string) string {
	trimmed := strings.TrimLeftFunc(v, unicode.IsSpace)
	if csvSafe(trimmed) != trimmed || csvSafe(v) != v {
		return "'" + v
	}
	return v
}

func (s *Server) formResponses(w http.ResponseWriter, r *http.Request) error {
	mine := r.URL.Query().Get("mine") == "1"
	required := "results"
	if mine {
		required = ""
	}
	f, err := s.surveyAccess(r, required)
	if err != nil {
		return err
	}
	where := ` WHERE a.form_id = ?`
	args := []any{f.ID}
	if mine {
		where += ` AND a.user_id = ?`
		args = append(args, userID(r))
	}
	var total int
	if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM form_responses a`+where, args...).Scan(&total); err != nil {
		return err
	}
	csvMode := r.URL.Query().Get("format") == "csv"
	if csvMode && mine {
		return badRequest("ส่งออกผลรวมได้เฉพาะผู้ดูผล")
	}
	page, _ := strconv.Atoi(r.URL.Query().Get("page"))
	if page < 1 {
		page = 1
	}
	if page > 1000000 {
		return badRequest("หน้าไม่ถูกต้อง")
	}
	query := `SELECT a.id, a.user_id, COALESCE(u.display_name, ''), a.answers, a.submitted_at FROM form_responses a LEFT JOIN users u ON u.id = a.user_id` + where + ` ORDER BY a.submitted_at DESC, a.id DESC`
	if !csvMode {
		query += ` LIMIT 100 OFFSET ?`
		args = append(args, (page-1)*100)
	}
	rows, err := s.DB.Query(r.Context(), query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	var writer *csv.Writer
	if csvMode {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="form-responses.csv"`)
		_, _ = w.Write([]byte{0xef, 0xbb, 0xbf})
		writer = csv.NewWriter(w)
		header := []string{"รหัสคำตอบ", "ผู้ตอบ", "เวลาส่ง (UTC)"}
		for _, field := range f.Fields {
			header = append(header, surveyCSV(field.Label))
		}
		if err := writer.Write(header); err != nil {
			return err
		}
	}
	out := []surveyResponse{}
	for rows.Next() {
		var response surveyResponse
		var answers string
		if err := rows.Scan(&response.ID, &response.UserID, &response.DisplayName, &answers, &response.SubmittedAt); err != nil {
			return err
		}
		if err := json.Unmarshal([]byte(answers), &response.Answers); err != nil {
			return err
		}
		if csvMode {
			record := []string{response.ID, surveyCSV(response.DisplayName), time.UnixMilli(response.SubmittedAt).UTC().Format(time.RFC3339)}
			for _, field := range f.Fields {
				record = append(record, surveyCSV(response.Answers[field.Key]))
			}
			if err := writer.Write(record); err != nil {
				return err
			}
		} else {
			out = append(out, response)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if csvMode {
		writer.Flush()
		return writer.Error()
	}
	writeJSON(w, 200, map[string]any{"responses": out, "total": total, "page": page, "pageSize": 100})
	return nil
}
