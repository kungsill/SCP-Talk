package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"scptalk/server/internal/db"
)

// Face scan at clock-in (web first). The person registers their face once
// (three pictures: front, turned left, turned right) and HRD approves it. To
// clock, the server picks two random steps (turn left/right, blink, smile);
// the browser guides the person through them and sends a front picture plus
// one picture per step. The local face service (tools/face_service) measures
// each picture; this file decides:
//
//   - exactly one face, sharp and bright enough, no face covering (masks must
//     come off), looking straight at the camera in the front picture
//   - each step picture shows its step and the same person as the front one
//   - the front picture matches the registered face at HRD's threshold
//
// A failed scan records nothing. After three failures the person may send the
// scan to HRD instead; so do people not yet approved, and every scan while the
// face service is down. HRD sees those records in the daily log and marks
// them correct or rejected (rejected ones do not count).

const (
	faceMaskLimit    = 30.0 // CIELAB distance forehead ↔ chin; masks measure ~45, bare faces < 15
	faceFrontYaw     = 0.12
	faceTurnYaw      = 0.15
	faceBlinkClosed  = 0.5
	faceEyesOpen     = 0.4
	faceSmile        = 0.5
	faceMinLight     = 40.0
	faceMinSharp     = 12.0
	faceSameScan     = 0.30 // cosine between pictures of one scan
	faceChallengeTTL = 2 * time.Minute
	faceMaxAttempts  = 3
	faceEnrollName   = "face-enroll.jpg"
	maxFaceFrame     = 1 << 20
)

var faceSteps = []string{"turn_left", "turn_right", "blink", "smile"}

var faceStepLabel = map[string]string{"turn_left": "หันซ้าย", "turn_right": "หันขวา", "blink": "กะพริบตา", "smile": "ยิ้ม"}

type faceMeasure struct {
	Error      string    `json:"error"`
	Faces      int       `json:"faces"`
	Landmarks  bool      `json:"landmarks"`
	Yaw        float64   `json:"yaw"`
	Blink      float64   `json:"blink"`
	Smile      float64   `json:"smile"`
	Mask       float64   `json:"mask"`
	Embedding  []float64 `json:"embedding"`
	Brightness float64   `json:"brightness"`
	Sharpness  float64   `json:"sharpness"`
}

var errFaceDown = errors.New("face service unavailable")

func (s *Server) faceReady() bool { return s.Cfg.FaceURL != "" }

// measureFace asks the local face service about one JPEG.
func (s *Server) measureFace(ctx context.Context, jpeg []byte) (*faceMeasure, error) {
	if !s.faceReady() {
		return nil, errFaceDown
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", s.Cfg.FaceURL+"/analyze", bytes.NewReader(jpeg))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+s.Cfg.FaceToken)
	req.Header.Set("Content-Type", "image/jpeg")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, errFaceDown
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, errFaceDown
	}
	var m faceMeasure
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&m); err != nil {
		return nil, errFaceDown
	}
	return &m, nil
}

func cosine(a, b []float64) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var dot, na, nb float64
	for i := range a {
		dot += a[i] * b[i]
		na += a[i] * a[i]
		nb += b[i] * b[i]
	}
	if na == 0 || nb == 0 {
		return 0
	}
	return dot / math.Sqrt(na*nb)
}

// facePercent turns SFace cosine similarity into the % HRD sets a threshold
// on: 0.363 (OpenCV's published SFace threshold) is 80%, 0.8 and above 100%.
func facePercent(cos float64) int {
	switch {
	case cos <= 0:
		return 0
	case cos < 0.363:
		return int(math.Round(cos / 0.363 * 80))
	default:
		return int(math.Min(100, math.Round(80+(cos-0.363)/(0.8-0.363)*20)))
	}
}

// faceProblem explains why a picture cannot be used at all, or "".
func faceProblem(m *faceMeasure) string {
	switch {
	case m.Error != "":
		return "อ่านรูปไม่ได้ กรุณาลองใหม่"
	case m.Faces == 0:
		return "ไม่พบใบหน้า ให้ใบหน้าอยู่กลางกล้องและมีแสงเพียงพอ"
	case m.Faces > 1:
		return "พบหลายใบหน้า ให้มีเพียงคุณคนเดียวในกล้อง"
	case !m.Landmarks:
		return "มองเห็นใบหน้าไม่ชัด กรุณาลองใหม่"
	case m.Brightness < faceMinLight:
		return "ภาพมืดเกินไป ไปที่ที่มีแสงสว่างกว่านี้"
	case m.Sharpness < faceMinSharp:
		return "ภาพเบลอ ถือกล้องให้นิ่ง"
	}
	return ""
}

// frontProblem checks the picture that is matched and kept.
func frontProblem(m *faceMeasure) string {
	if p := faceProblem(m); p != "" {
		return p
	}
	switch {
	case m.Mask > faceMaskLimit:
		return "กรุณาถอดหน้ากากหรือสิ่งที่ปิดใบหน้า"
	case math.Abs(m.Yaw) > faceFrontYaw:
		return "มองตรงไปที่กล้อง"
	case m.Blink > faceEyesOpen:
		return "ลืมตามองกล้อง"
	}
	return ""
}

func stepShown(step string, m *faceMeasure) bool {
	switch step {
	case "turn_left":
		return m.Yaw > faceTurnYaw
	case "turn_right":
		return m.Yaw < -faceTurnYaw
	case "blink":
		return m.Blink > faceBlinkClosed
	case "smile":
		return m.Smile > faceSmile
	}
	return false
}

// ---------- challenges and attempts (memory; one server process) ----------

type faceChallenge struct {
	org, user, kind string
	steps           []string
	expires         time.Time
}

var faceState = struct {
	sync.Mutex
	challenges map[string]*faceChallenge
	attempts   map[string]int // org|user|date|kind → failed scans today
}{challenges: map[string]*faceChallenge{}, attempts: map[string]int{}}

func randomSteps() []string {
	pick := func(n int) int {
		v, _ := rand.Int(rand.Reader, big.NewInt(int64(n)))
		return int(v.Int64())
	}
	a := pick(len(faceSteps))
	b := pick(len(faceSteps) - 1)
	if b >= a {
		b++
	}
	return []string{faceSteps[a], faceSteps[b]}
}

func attemptKey(org, user, kind string) string {
	return org + "|" + user + "|" + workDate(time.Now()) + "|" + kind
}

func (s *Server) faceChallenge(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	var in struct {
		Kind string `json:"kind"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Kind != "in" && in.Kind != "out" {
		return badRequest("kind ต้องเป็น in หรือ out")
	}
	me := userID(r)
	if !s.limiter.allow("face-challenge:"+me, 30) {
		return errf(429, "rate_limited", "ขอสแกนบ่อยเกินไป")
	}
	id := newID()
	c := &faceChallenge{org: orgID, user: me, kind: in.Kind, steps: randomSteps(), expires: time.Now().Add(faceChallengeTTL)}
	faceState.Lock()
	for k, v := range faceState.challenges {
		if time.Now().After(v.expires) {
			delete(faceState.challenges, k)
		}
	}
	faceState.challenges[id] = c
	attempts := faceState.attempts[attemptKey(orgID, me, in.Kind)]
	faceState.Unlock()
	writeJSON(w, 201, map[string]any{"id": id, "steps": c.steps, "expiresAt": c.expires.UnixMilli(), "attempts": attempts, "maxAttempts": faceMaxAttempts, "ready": s.faceReady()})
	return nil
}

func takeChallenge(id, org, user string) *faceChallenge {
	faceState.Lock()
	defer faceState.Unlock()
	c := faceState.challenges[id]
	delete(faceState.challenges, id)
	if c == nil || c.org != org || c.user != user || time.Now().After(c.expires) {
		return nil
	}
	return c
}

// ---------- pictures from multipart requests ----------

func readFrame(r *http.Request, name string) ([]byte, error) {
	f, _, err := r.FormFile(name)
	if err != nil {
		return nil, badRequest("ไม่มีรูป " + name)
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxFaceFrame+1))
	if err != nil || len(data) > maxFaceFrame {
		return nil, errf(413, "too_large", "รูปใหญ่เกินไป")
	}
	if http.DetectContentType(data) != "image/jpeg" {
		return nil, errf(415, "unsupported_type", "รองรับเฉพาะรูป JPG จากกล้อง")
	}
	return data, nil
}

func parseFrames(w http.ResponseWriter, r *http.Request) error {
	r.Body = http.MaxBytesReader(w, r.Body, 6*maxFaceFrame)
	if err := r.ParseMultipartForm(6 * maxFaceFrame); err != nil {
		return badRequest("ต้องส่งแบบ multipart/form-data")
	}
	return nil
}

// storeJPEG keeps a picture as a private file (only the uploader may fetch it
// through the files API) and returns its id.
func (s *Server) storeJPEG(ctx context.Context, me, name string, data []byte) (string, error) {
	id := newID()
	key := time.Now().UTC().Format("2006/01") + "/" + id
	dst := s.storagePath(key)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return "", err
	}
	if err := os.WriteFile(dst, data, 0o640); err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	if _, err := s.DB.Exec(ctx, `INSERT INTO files (id, uploader_id, name, mime, size, sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		id, me, name, "image/jpeg", len(data), hex.EncodeToString(sum[:]), key, now()); err != nil {
		os.Remove(dst)
		return "", err
	}
	return id, nil
}

func (s *Server) dropFile(ctx context.Context, id sql.NullString) {
	if !id.Valid {
		return
	}
	if _, err := s.DB.Exec(ctx, `UPDATE files SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`, now(), id.String); err == nil {
		s.removeStoredFile(ctx, id.String)
	}
}

// ---------- registration ----------

type faceStatusOut struct {
	Status        string `json:"status"` // none | pending | active
	ActiveSince   *int64 `json:"activeSince"`
	PendingSince  *int64 `json:"pendingSince"`
	Ready         bool   `json:"ready"`
	FaceRequired  bool   `json:"faceRequired"`
	FaceThreshold int    `json:"faceThreshold"`
}

func (s *Server) faceStatus(ctx context.Context, orgID, uid string) (*faceStatusOut, error) {
	out := &faceStatusOut{Status: "none", Ready: s.faceReady()}
	rows, err := s.DB.Query(ctx, `SELECT status, created_at, decided_at FROM face_enrollments WHERE org_id = ? AND user_id = ? AND status IN ('pending', 'active')`, orgID, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var st string
		var created int64
		var decided sql.NullInt64
		if err := rows.Scan(&st, &created, &decided); err != nil {
			return nil, err
		}
		if st == "active" {
			v := created
			if decided.Valid {
				v = decided.Int64
			}
			out.ActiveSince = &v
		} else {
			v := created
			out.PendingSince = &v
		}
	}
	if out.ActiveSince != nil {
		out.Status = "active"
	} else if out.PendingSince != nil {
		out.Status = "pending"
	}
	return out, rows.Err()
}

func (s *Server) getFaceMe(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	out, err := s.faceStatus(r.Context(), orgID, userID(r))
	if err != nil {
		return err
	}
	st, err := s.loadAttendanceSettings(r.Context(), s.DB, orgID)
	if err != nil {
		return err
	}
	out.FaceRequired, out.FaceThreshold = st.FaceRequired, st.FaceThreshold
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) enrollFace(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	if !s.limiter.allow("face-enroll:"+me, 10) {
		return errf(429, "rate_limited", "ลงทะเบียนบ่อยเกินไป")
	}
	if !s.faceReady() {
		return errf(503, "face_unavailable", "ระบบสแกนใบหน้ายังไม่พร้อม กรุณาแจ้งผู้ดูแลระบบ")
	}
	if err := parseFrames(w, r); err != nil {
		return err
	}
	if r.FormValue("consent") != "yes" {
		return badRequest("ต้องยินยอมให้เก็บข้อมูลใบหน้าก่อนลงทะเบียน")
	}
	names := []string{"front", "left", "right"}
	frames := make([][]byte, len(names))
	measures := make([]*faceMeasure, len(names))
	for i, n := range names {
		data, err := readFrame(r, n)
		if err != nil {
			return err
		}
		m, err := s.measureFace(ctx, data)
		if err != nil {
			return errf(503, "face_unavailable", "ระบบสแกนใบหน้ายังไม่พร้อม กรุณาลองใหม่ภายหลัง")
		}
		frames[i], measures[i] = data, m
	}
	fail := func(msg string) error { return errf(422, "face_failed", msg) }
	if p := frontProblem(measures[0]); p != "" {
		return fail("รูปหน้าตรง: " + p)
	}
	for i, step := range []string{"turn_left", "turn_right"} {
		m := measures[i+1]
		if p := faceProblem(m); p != "" {
			return fail("รูป" + faceStepLabel[step] + ": " + p)
		}
		if m.Mask > faceMaskLimit {
			return fail("กรุณาถอดหน้ากากหรือสิ่งที่ปิดใบหน้า")
		}
		if !stepShown(step, m) {
			return fail("รูป" + faceStepLabel[step] + ": หันใบหน้าให้มากกว่านี้")
		}
		if cosine(measures[0].Embedding, m.Embedding) < faceSameScan {
			return fail("ใบหน้าในรูปไม่ใช่คนเดียวกัน กรุณาลงทะเบียนใหม่")
		}
	}
	embeddings, _ := json.Marshal([][]float64{measures[0].Embedding, measures[1].Embedding, measures[2].Embedding})
	photo, err := s.storeJPEG(ctx, me, faceEnrollName, frames[0])
	if err != nil {
		return err
	}
	var old []sql.NullString
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		rows, err := tx.Query(ctx, `SELECT photo_file_id FROM face_enrollments WHERE org_id = ? AND user_id = ? AND status <> 'active'`, orgID, me)
		if err != nil {
			return err
		}
		for rows.Next() {
			var f sql.NullString
			if rows.Scan(&f) == nil {
				old = append(old, f)
			}
		}
		rows.Close()
		if _, err := tx.Exec(ctx, `DELETE FROM face_enrollments WHERE org_id = ? AND user_id = ? AND status <> 'active'`, orgID, me); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO face_enrollments (id, org_id, user_id, status, embeddings, photo_file_id, consent_at, created_at) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)`,
			newID(), orgID, me, string(embeddings), photo, now(), now())
		return err
	})
	if err != nil {
		s.dropFile(ctx, sql.NullString{String: photo, Valid: true})
		return err
	}
	for _, f := range old {
		s.dropFile(ctx, f)
	}
	s.audit(ctx, s.DB, r, orgID, "face.enroll", me, "")
	return s.getFaceMe(w, r)
}

// withdrawFace deletes the person's face data (consent withdrawn).
func (s *Server) withdrawFace(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	if err := s.deleteEnrollments(r.Context(), `org_id = ? AND user_id = ?`, orgID, userID(r)); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, orgID, "face.withdraw", userID(r), "")
	return s.getFaceMe(w, r)
}

func (s *Server) deleteEnrollments(ctx context.Context, where string, args ...any) error {
	rows, err := s.DB.Query(ctx, `SELECT photo_file_id FROM face_enrollments WHERE `+where, args...)
	if err != nil {
		return err
	}
	var files []sql.NullString
	for rows.Next() {
		var f sql.NullString
		if rows.Scan(&f) == nil {
			files = append(files, f)
		}
	}
	rows.Close()
	if _, err := s.DB.Exec(ctx, `DELETE FROM face_enrollments WHERE `+where, args...); err != nil {
		return err
	}
	for _, f := range files {
		s.dropFile(ctx, f)
	}
	return nil
}

type faceEnrollmentOut struct {
	ID          string `json:"id"`
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
	Department  string `json:"department"`
	Status      string `json:"status"`
	CreatedAt   int64  `json:"createdAt"`
	DecidedAt   *int64 `json:"decidedAt"`
}

func (s *Server) listFaceEnrollments(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	rows, err := s.DB.Query(r.Context(), `SELECT e.id, e.user_id, u.display_name, COALESCE(d.name, ''), e.status, e.created_at, e.decided_at
		FROM face_enrollments e JOIN users u ON u.id = e.user_id
		LEFT JOIN org_members m ON m.org_id = e.org_id AND m.user_id = e.user_id
		LEFT JOIN departments d ON d.id = m.department_id
		WHERE e.org_id = ? AND e.status IN ('pending', 'active') ORDER BY e.status DESC, e.created_at`, orgID)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []faceEnrollmentOut{}
	for rows.Next() {
		var e faceEnrollmentOut
		var decided sql.NullInt64
		if err := rows.Scan(&e.ID, &e.UserID, &e.DisplayName, &e.Department, &e.Status, &e.CreatedAt, &decided); err != nil {
			return err
		}
		if decided.Valid {
			e.DecidedAt = &decided.Int64
		}
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	writeJSON(w, 200, out)
	return nil
}

func (s *Server) serveJPEG(w http.ResponseWriter, r *http.Request, fileID string) error {
	var key string
	var created int64
	var deleted sql.NullInt64
	err := s.DB.QueryRow(r.Context(), `SELECT storage_key, created_at, deleted_at FROM files WHERE id = ?`, fileID).Scan(&key, &created, &deleted)
	if errors.Is(err, sql.ErrNoRows) || deleted.Valid {
		return errNotFound
	}
	if err != nil {
		return err
	}
	fh, err := os.Open(s.storagePath(key))
	if err != nil {
		return errNotFound
	}
	defer fh.Close()
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("ETag", `"`+fileID+`"`)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", time.UnixMilli(created), fh)
	return nil
}

// faceEnrollmentPhoto serves a registration picture to admins and its owner.
func (s *Server) faceEnrollmentPhoto(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	var owner string
	var photo sql.NullString
	err = s.DB.QueryRow(r.Context(), `SELECT user_id, photo_file_id FROM face_enrollments WHERE id = ? AND org_id = ?`, r.PathValue("eid"), orgID).Scan(&owner, &photo)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !photo.Valid) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if owner != userID(r) && roleRank[role] < roleRank["admin"] {
		return errNotFound
	}
	return s.serveJPEG(w, r, photo.String)
}

// faceUserPhoto serves someone's approved registration picture to admins, for
// comparing with a clock-in picture.
func (s *Server) faceUserPhoto(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var photo sql.NullString
	err := s.DB.QueryRow(r.Context(), `SELECT photo_file_id FROM face_enrollments WHERE org_id = ? AND user_id = ? AND status = 'active'`, orgID, r.PathValue("uid")).Scan(&photo)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && !photo.Valid) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	return s.serveJPEG(w, r, photo.String)
}

func (s *Server) decideFaceEnrollment(w http.ResponseWriter, r *http.Request) error {
	orgID, eid := r.PathValue("id"), r.PathValue("eid")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in struct {
		Approve bool `json:"approve"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	var owner string
	var photo sql.NullString
	var drop []sql.NullString
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		err := tx.QueryRow(ctx, `SELECT user_id, photo_file_id FROM face_enrollments WHERE id = ? AND org_id = ? AND status = 'pending'`, eid, orgID).Scan(&owner, &photo)
		if errors.Is(err, sql.ErrNoRows) {
			return errf(404, "not_found", "ไม่พบคำขอลงทะเบียนนี้ (อาจตัดสินไปแล้ว)")
		}
		if err != nil {
			return err
		}
		if !in.Approve {
			drop = append(drop, photo)
			_, err := tx.Exec(ctx, `UPDATE face_enrollments SET status = 'declined', embeddings = '[]', photo_file_id = NULL, decided_by = ?, decided_at = ? WHERE id = ?`, me, now(), eid)
			return err
		}
		rows, err := tx.Query(ctx, `SELECT photo_file_id FROM face_enrollments WHERE org_id = ? AND user_id = ? AND status = 'active'`, orgID, owner)
		if err != nil {
			return err
		}
		for rows.Next() {
			var f sql.NullString
			if rows.Scan(&f) == nil {
				drop = append(drop, f)
			}
		}
		rows.Close()
		if _, err := tx.Exec(ctx, `DELETE FROM face_enrollments WHERE org_id = ? AND user_id = ? AND status = 'active'`, orgID, owner); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE face_enrollments SET status = 'active', decided_by = ?, decided_at = ? WHERE id = ?`, me, now(), eid)
		return err
	})
	if err != nil {
		return err
	}
	for _, f := range drop {
		s.dropFile(ctx, f)
	}
	s.audit(ctx, s.DB, r, orgID, map[bool]string{true: "face.approve", false: "face.decline"}[in.Approve], owner, "")
	return s.listFaceEnrollments(w, r)
}

// ---------- clocking with a face scan ----------

func (s *Server) activeEmbeddings(ctx context.Context, orgID, uid string) ([][]float64, string, error) {
	var status, raw string
	err := s.DB.QueryRow(ctx, `SELECT status, embeddings FROM face_enrollments WHERE org_id = ? AND user_id = ? AND status IN ('active', 'pending')
		ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END LIMIT 1`, orgID, uid).Scan(&status, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, "none", nil
	}
	if err != nil {
		return nil, "", err
	}
	if status != "active" {
		return nil, status, nil
	}
	var e [][]float64
	if err := json.Unmarshal([]byte(raw), &e); err != nil {
		return nil, "", err
	}
	return e, status, nil
}

func (s *Server) faceClock(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	if !s.limiter.allow("clock:"+me, 20) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	if err := parseFrames(w, r); err != nil {
		return err
	}
	c := takeChallenge(r.FormValue("challengeId"), orgID, me)
	if c == nil {
		return errf(400, "challenge_expired", "หมดเวลาสแกน กรุณาเริ่มใหม่")
	}
	in := clockInput{Kind: c.kind, Note: r.FormValue("note"), OutsideType: r.FormValue("outsideType"), OutsideReason: r.FormValue("outsideReason")}
	if v, err := strconv.ParseFloat(r.FormValue("lat"), 64); err == nil {
		in.Lat = &v
	}
	if v, err := strconv.ParseFloat(r.FormValue("lng"), 64); err == nil {
		in.Lng = &v
	}
	in.Accuracy, _ = strconv.ParseFloat(r.FormValue("accuracy"), 64)
	st, err := s.loadAttendanceSettings(ctx, s.DB, orgID)
	if err != nil {
		return err
	}
	rec := clockRecord{faceStatus: "pass"}
	ip, date, err := s.clockAllowed(r, orgID, in, st, &rec)
	if err != nil {
		return err
	}
	front, err := readFrame(r, "front")
	if err != nil {
		return err
	}
	steps := make([][]byte, len(c.steps))
	for i := range c.steps {
		if steps[i], err = readFrame(r, "step"+strconv.Itoa(i)); err != nil {
			return err
		}
	}

	key := attemptKey(orgID, me, c.kind)
	faceState.Lock()
	tries := faceState.attempts[key]
	faceState.Unlock()
	sendToHRD := r.FormValue("review") == "1" && tries >= faceMaxAttempts
	// fail either refuses the scan (and counts it) or, once the person has
	// tried enough and asked, records it for HRD with the reason.
	fail := func(msg string) error {
		if sendToHRD {
			rec.faceStatus, rec.faceNote = "review", msg
			return nil
		}
		faceState.Lock()
		faceState.attempts[key]++
		n := faceState.attempts[key]
		faceState.Unlock()
		if n >= faceMaxAttempts {
			msg += fmt.Sprintf(" (ไม่ผ่าน %d ครั้งแล้ว ส่งให้ HRD ตรวจได้)", n)
		}
		return errf(422, "face_failed", msg)
	}

	if !s.faceReady() {
		rec.faceStatus, rec.faceNote = "review", "ระบบสแกนใบหน้าไม่พร้อม"
	} else if err := s.checkScan(ctx, orgID, me, front, steps, c.steps, st, &rec, fail); err != nil {
		return err
	}

	photo, err := s.storeJPEG(ctx, me, attendancePhotoName, front)
	if err != nil {
		return err
	}
	rec.photo = photo
	if err := s.insertClock(ctx, orgID, me, ip, date, in, rec); err != nil {
		return err
	}
	if rec.faceStatus == "pass" || rec.faceStatus == "review" {
		faceState.Lock()
		delete(faceState.attempts, key)
		faceState.Unlock()
	}
	days, err := s.monthStatus(ctx, orgID, me, time.Now().In(bangkok), st)
	if err != nil {
		return err
	}
	today := workDate(time.Now())
	for _, d := range days {
		if d.Date == today {
			writeJSON(w, 200, map[string]any{"today": d, "settings": st, "face": map[string]any{"status": rec.faceStatus, "score": rec.faceScore, "note": rec.faceNote}})
			return nil
		}
	}
	return errNotFound
}

// checkScan measures the pictures and fills rec (pass or review) or returns
// the refusal from fail.
func (s *Server) checkScan(ctx context.Context, orgID, me string, front []byte, steps [][]byte, names []string, st *attendanceSettings, rec *clockRecord, fail func(string) error) error {
	down := func() error {
		rec.faceStatus, rec.faceNote = "review", "ระบบสแกนใบหน้าไม่พร้อม"
		return nil
	}
	fm, err := s.measureFace(ctx, front)
	if err != nil {
		return down()
	}
	if p := frontProblem(fm); p != "" {
		return fail(p)
	}
	for i, name := range names {
		m, err := s.measureFace(ctx, steps[i])
		if err != nil {
			return down()
		}
		if p := faceProblem(m); p != "" {
			return fail("ท่า" + faceStepLabel[name] + ": " + p)
		}
		if !stepShown(name, m) {
			return fail("ไม่เห็นท่า" + faceStepLabel[name] + " กรุณาทำตามที่บอกบนจอ")
		}
		if cosine(fm.Embedding, m.Embedding) < faceSameScan {
			return fail("ใบหน้าเปลี่ยนระหว่างสแกน กรุณาเริ่มใหม่")
		}
	}
	enrolled, status, err := s.activeEmbeddings(ctx, orgID, me)
	if err != nil {
		return err
	}
	switch status {
	case "none":
		rec.faceStatus, rec.faceNote = "review", "ยังไม่ได้ลงทะเบียนใบหน้า"
		return nil
	case "pending":
		rec.faceStatus, rec.faceNote = "review", "ใบหน้ารอ HRD อนุมัติ"
		return nil
	}
	best := 0
	for _, e := range enrolled {
		if p := facePercent(cosine(fm.Embedding, e)); p > best {
			best = p
		}
	}
	rec.faceScore = best
	if best < st.FaceThreshold {
		return fail(fmt.Sprintf("ใบหน้าไม่ตรงกับที่ลงทะเบียนไว้ (เหมือน %d%%)", best))
	}
	return nil
}

// reviewClock lets HRD settle a record sent for review.
func (s *Server) reviewClock(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in struct {
		Approve bool `json:"approve"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	status := map[bool]string{true: "approved", false: "rejected"}[in.Approve]
	// A held record goes to BACKoffice once HRD confirms it; a rejected one never does.
	bo := map[bool]string{true: "pending", false: "skip"}[in.Approve]
	res, err := s.DB.Exec(r.Context(), `UPDATE attendance_records SET face_status = ?, face_reviewed_by = ?, face_reviewed_at = ?,
		backoffice_status = CASE WHEN backoffice_status = 'hold' THEN ? ELSE backoffice_status END WHERE id = ? AND org_id = ? AND face_status = 'review'`,
		status, userID(r), now(), bo, r.PathValue("rid"), orgID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errf(404, "not_found", "ไม่พบรายการที่รอตรวจ (อาจตรวจไปแล้ว)")
	}
	s.audit(r.Context(), s.DB, r, orgID, "attendance.review."+status, r.PathValue("rid"), "")
	writeJSON(w, 200, map[string]string{"faceStatus": status})
	return nil
}

// purgeFaceData removes registrations of people who left the organization,
// old declined requests and registration pictures nothing points to.
func (s *Server) purgeFaceData(ctx context.Context) {
	_ = s.deleteEnrollments(ctx, `NOT EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = face_enrollments.org_id AND m.user_id = face_enrollments.user_id AND m.status = 'active')`)
	_ = s.deleteEnrollments(ctx, `status = 'declined' AND decided_at < ?`, now()-30*24*time.Hour.Milliseconds())
	rows, err := s.DB.Query(ctx, `SELECT f.id FROM files f WHERE f.name = ? AND f.deleted_at IS NULL AND f.created_at < ?
		AND NOT EXISTS (SELECT 1 FROM face_enrollments e WHERE e.photo_file_id = f.id) LIMIT 200`, faceEnrollName, now()-24*time.Hour.Milliseconds())
	if err != nil {
		return
	}
	var ids []string
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	for _, id := range ids {
		s.dropFile(ctx, sql.NullString{String: id, Valid: true})
	}
}
