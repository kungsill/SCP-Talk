package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"scptalk/server/internal/auth"
)

// Online training: the hospital's evidence system runs as Google Apps Script
// web apps keyed by national ID. Members use it from the knowledge base without
// a second login: this server calls the scripts with the member's national ID
// (kept sealed, see auth.SealNationalID) and the scripts' shared passcode. The
// browser never sees anyone's national ID, and what a member may see (their
// own record, their group, everyone) is decided by the role the script returns
// for them, never by anything the browser sends.

const trainingMaxPDF = 5 << 20 // the evidence script's own limit

var trainingClient = &http.Client{Timeout: 90 * time.Second} // Apps Script is slow to start

type trainingUser struct {
	Name  string `json:"name"`
	Role  string `json:"role"`
	Group string `json:"group"`
}

type trainingCache struct {
	mu       sync.Mutex
	users    map[string]trainingCached // by SCP Talk user id
	overview []byte
	overAt   time.Time
}

type trainingCached struct {
	user trainingUser
	at   time.Time
}

var training = &trainingCache{users: map[string]trainingCached{}}

// gasCall posts JSON (as the scripts expect: text/plain) or, with a nil body,
// GETs; Apps Script answers through a redirect, which the client follows.
func gasCall(ctx context.Context, endpoint string, body any) ([]byte, error) {
	method, rd := http.MethodGet, io.Reader(nil)
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		method, rd = http.MethodPost, bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, rd)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "text/plain;charset=utf-8")
	}
	resp, err := trainingClient.Do(req)
	if err != nil {
		return nil, errf(502, "training_unavailable", "เชื่อมต่อระบบอบรมไม่ได้ ลองใหม่อีกครั้ง")
	}
	defer resp.Body.Close()
	out, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil || resp.StatusCode >= 400 || !json.Valid(out) {
		return nil, errf(502, "training_unavailable", "ระบบอบรมตอบกลับไม่ถูกต้อง ลองใหม่อีกครั้ง")
	}
	return out, nil
}

// gasStatus reads {status, message} and turns a script error into a message.
func gasStatus(raw []byte) error {
	var st struct {
		Status  string `json:"status"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(raw, &st)
	if st.Status == "success" {
		return nil
	}
	msg := strings.TrimSpace(st.Message)
	if msg == "" {
		msg = "ไม่สำเร็จ"
	}
	return errf(422, "training_error", "ระบบอบรม: "+clip(msg, 200))
}

func (s *Server) trainingOn() error {
	if s.Cfg.TrainingURL == "" {
		return errNotFound
	}
	return nil
}

// memberNationalID returns the member's national ID, or a "need_national_id"
// error the web answers by asking for it once.
func (s *Server) memberNationalID(ctx context.Context, uid string) (string, error) {
	var sealed sql.NullString
	if err := s.DB.QueryRow(ctx, `SELECT national_id_enc FROM users WHERE id = ?`, uid).Scan(&sealed); err != nil {
		return "", err
	}
	if sealed.Valid {
		if id, err := auth.OpenNationalID(s.Cfg.NationalIDKey(), sealed.String); err == nil {
			return id, nil
		}
	}
	return "", errf(409, "need_national_id", "ยืนยันเลขบัตรประชาชนครั้งแรกเพื่อเชื่อมข้อมูลการอบรม")
}

func (s *Server) trainingLogin(ctx context.Context, uid string) (json.RawMessage, trainingUser, error) {
	id, err := s.memberNationalID(ctx, uid)
	if err != nil {
		return nil, trainingUser{}, err
	}
	raw, err := gasCall(ctx, s.Cfg.TrainingURL, map[string]string{"action": "login", "idCard": id, "passcode": s.Cfg.TrainingPasscode})
	if err != nil {
		return nil, trainingUser{}, err
	}
	if err := gasStatus(raw); err != nil {
		return nil, trainingUser{}, err
	}
	var in struct {
		User trainingUser `json:"user"`
	}
	_ = json.Unmarshal(raw, &in)
	training.mu.Lock()
	training.users[uid] = trainingCached{user: in.User, at: time.Now()}
	training.mu.Unlock()
	return raw, in.User, nil
}

// trainingUserOf: who the script says this member is (cached for 30 minutes).
func (s *Server) trainingUserOf(ctx context.Context, uid string) (trainingUser, error) {
	training.mu.Lock()
	c, ok := training.users[uid]
	training.mu.Unlock()
	if ok && time.Since(c.at) < 30*time.Minute {
		return c.user, nil
	}
	_, u, err := s.trainingLogin(ctx, uid)
	return u, err
}

func (s *Server) trainingAdmin(r *http.Request, orgID string) bool {
	role, err := orgRole(r.Context(), s.DB, orgID, userID(r))
	return err == nil && roleRank[role] >= roleRank["admin"]
}

// trainingMe: GET /api/v1/training/me?orgId=: the member's courses, what is
// still due, and what they have sent.
func (s *Server) trainingMe(w http.ResponseWriter, r *http.Request) error {
	if err := s.trainingOn(); err != nil {
		return err
	}
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	raw, u, err := s.trainingLogin(r.Context(), userID(r))
	if err != nil {
		return err
	}
	var in struct {
		Requirements    json.RawMessage `json:"requirements"`
		Courses         json.RawMessage `json:"courses"`
		UploadedCourses json.RawMessage `json:"uploadedCourses"`
	}
	_ = json.Unmarshal(raw, &in)
	orEmpty := func(m json.RawMessage) json.RawMessage {
		if len(m) == 0 || string(m) == "null" {
			return json.RawMessage("[]")
		}
		return m
	}
	writeJSON(w, 200, map[string]any{
		"user": u, "requirements": orEmpty(in.Requirements), "courses": orEmpty(in.Courses), "uploadedCourses": orEmpty(in.UploadedCourses),
		"academyUrl": s.Cfg.TrainingAcademyURL,
		"overview":   s.Cfg.TrainingDashboardURL != "" && s.trainingAdmin(r, orgID),
	})
	return nil
}

// trainingNationalID: POST /api/v1/training/national-id {nationalId}: link the
// member's national ID once. An account that signs in by national ID must give
// that same number.
func (s *Server) trainingNationalID(w http.ResponseWriter, r *http.Request) error {
	if err := s.trainingOn(); err != nil {
		return err
	}
	var in struct {
		NationalID string `json:"nationalId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, uid := r.Context(), userID(r)
	if !s.limiter.allow("training-nid:"+uid, 5) {
		return errf(429, "rate_limited", "ลองบ่อยเกินไป กรุณารอ 1 นาที")
	}
	id, ok := auth.NormalizeNationalID(in.NationalID)
	if !ok || !auth.ValidNationalID(id) {
		return badRequest("เลขบัตรประชาชนไม่ถูกต้อง ตรวจสอบอีกครั้ง")
	}
	key := s.Cfg.NationalIDKey()
	lk := auth.LoginKey(key, id)
	var mine sql.NullString
	if err := s.DB.QueryRow(ctx, `SELECT login_key FROM users WHERE id = ?`, uid).Scan(&mine); err != nil {
		return err
	}
	if mine.Valid && mine.String != lk {
		return badRequest("เลขบัตรประชาชนไม่ตรงกับบัญชีของคุณ")
	}
	if !mine.Valid {
		var other int
		if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE login_key = ? AND id <> ?`, lk, uid).Scan(&other); err != nil {
			return err
		}
		if other > 0 {
			return badRequest("เลขบัตรประชาชนนี้เป็นของบัญชีอื่น")
		}
	}
	sealed, err := auth.SealNationalID(key, id)
	if err != nil {
		return err
	}
	if _, err := s.DB.Exec(ctx, `UPDATE users SET national_id_enc = ?, updated_at = ? WHERE id = ?`, sealed, now(), uid); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, "", "training.national_id_linked", uid, "")
	w.WriteHeader(204)
	return nil
}

var tagRe = regexp.MustCompile(`<[^>]*>`)

// trainingUpload: POST /api/v1/training/upload?orgId= (multipart: courseName,
// file): send one PDF as evidence for a course.
func (s *Server) trainingUpload(w http.ResponseWriter, r *http.Request) error {
	if err := s.trainingOn(); err != nil {
		return err
	}
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	ctx, uid := r.Context(), userID(r)
	if !s.limiter.allow("training-upload:"+uid, 10) {
		return errf(429, "rate_limited", "ส่งบ่อยเกินไป กรุณารอ 1 นาที")
	}
	r.Body = http.MaxBytesReader(w, r.Body, trainingMaxPDF+(1<<20))
	if err := r.ParseMultipartForm(trainingMaxPDF + (1 << 20)); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			return errf(413, "too_large", "ขนาดไฟล์เกิน 5MB กรุณาลดขนาด")
		}
		return badRequest("ต้องส่งแบบ multipart/form-data")
	}
	course := strings.TrimSpace(r.FormValue("courseName"))
	if course == "" {
		return badRequest("กรุณาเลือกหลักสูตรก่อน")
	}
	f, _, err := r.FormFile("file")
	if err != nil {
		return badRequest("กรุณาแนบไฟล์ PDF หลักฐาน")
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, trainingMaxPDF+1))
	if err != nil {
		return badRequest("อ่านไฟล์ไม่สำเร็จ")
	}
	if len(data) > trainingMaxPDF {
		return errf(413, "too_large", "ขนาดไฟล์เกิน 5MB กรุณาลดขนาด")
	}
	if !bytes.HasPrefix(data, []byte("%PDF")) {
		return badRequest("รองรับเฉพาะไฟล์ .pdf เท่านั้น")
	}
	id, err := s.memberNationalID(ctx, uid)
	if err != nil {
		return err
	}
	u, err := s.trainingUserOf(ctx, uid)
	if err != nil {
		return err
	}
	plain := strings.TrimSpace(tagRe.ReplaceAllString(course, " "))
	name := strings.NewReplacer("/", "_", "\\", "_", ":", "_", "*", "_", "?", "_", "\"", "_", "<", "_", ">", "_", "|", "_").Replace(u.Name + "_" + plain)
	raw, err := gasCall(ctx, s.Cfg.TrainingURL, map[string]string{
		"action": "upload", "idCard": id, "courseName": course,
		"fileName": clip(name, 150) + ".pdf", "mimeType": "application/pdf",
		"fileData": "data:application/pdf;base64," + base64.StdEncoding.EncodeToString(data),
	})
	if err != nil {
		return err
	}
	if err := gasStatus(raw); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "training.upload", uid, clip(plain, 100))
	w.WriteHeader(204)
	return nil
}

// trainingSummary: GET /api/v1/training/summary?orgId=: the progress table the
// script allows for this member's role (their own, their group, or everyone).
func (s *Server) trainingSummary(w http.ResponseWriter, r *http.Request) error {
	if err := s.trainingOn(); err != nil {
		return err
	}
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	ctx, uid := r.Context(), userID(r)
	id, err := s.memberNationalID(ctx, uid)
	if err != nil {
		return err
	}
	u, err := s.trainingUserOf(ctx, uid)
	if err != nil {
		return err
	}
	raw, err := gasCall(ctx, s.Cfg.TrainingURL, map[string]string{"action": "getDashboard", "idCard": id, "role": u.Role, "group": u.Group})
	if err != nil {
		return err
	}
	if err := gasStatus(raw); err != nil {
		return err
	}
	var in struct {
		Summary json.RawMessage `json:"summary"`
	}
	_ = json.Unmarshal(raw, &in)
	if len(in.Summary) == 0 || string(in.Summary) == "null" {
		in.Summary = json.RawMessage("[]")
	}
	writeJSON(w, 200, map[string]any{"summary": in.Summary})
	return nil
}

// trainingOverview: GET /api/v1/training/overview?orgId=: every department and
// person (organization admins only; cached for a minute).
func (s *Server) trainingOverview(w http.ResponseWriter, r *http.Request) error {
	if err := s.trainingOn(); err != nil {
		return err
	}
	if s.Cfg.TrainingDashboardURL == "" {
		return errNotFound
	}
	orgID := r.URL.Query().Get("orgId")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	fresh := r.URL.Query().Get("fresh") == "1"
	training.mu.Lock()
	cached, at := training.overview, training.overAt
	training.mu.Unlock()
	if cached == nil || fresh || time.Since(at) > time.Minute {
		u, err := url.Parse(s.Cfg.TrainingDashboardURL)
		if err != nil {
			return err
		}
		q := u.Query()
		q.Set("action", "getDashboard")
		u.RawQuery = q.Encode()
		raw, err := gasCall(r.Context(), u.String(), nil)
		if err != nil {
			return err
		}
		var in struct {
			Success bool            `json:"success"`
			Error   string          `json:"error"`
			Depts   json.RawMessage `json:"depts"`
		}
		_ = json.Unmarshal(raw, &in)
		if !in.Success {
			return errf(422, "training_error", fmt.Sprintf("ระบบอบรม: %s", clip(strings.TrimSpace(in.Error+" ไม่สำเร็จ"), 200)))
		}
		// The script lists each person's national ID ("id"); the web has no use
		// for it, so it never leaves this server.
		var depts []map[string]any
		_ = json.Unmarshal(in.Depts, &depts)
		for _, d := range depts {
			if members, ok := d["members"].([]any); ok {
				for _, m := range members {
					if mm, ok := m.(map[string]any); ok {
						delete(mm, "id")
						delete(mm, "idCard")
					}
				}
			}
		}
		if depts == nil {
			depts = []map[string]any{}
		}
		if cached, err = json.Marshal(depts); err != nil {
			return err
		}
		training.mu.Lock()
		training.overview, training.overAt = cached, time.Now()
		training.mu.Unlock()
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write([]byte(`{"depts":`))
	_, _ = w.Write(cached)
	_, _ = w.Write([]byte("}"))
	return nil
}
