package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"
)

// Photo at clock-in (web first). When HRD turns it on, the person takes a live
// picture with the device camera before clocking in or out. The browser shrinks
// it to a small JPEG; the server keeps it as a file only the person can fetch
// through the files API, and serves it to the organization's admins through
// the attendance API. Photos are deleted after attendancePhotoDays.

const (
	maxAttendancePhotoBytes = 1 << 20
	attendancePhotoName     = "attendance.jpg"
	attendancePhotoFresh    = 10 * time.Minute
	attendancePhotoDays     = 90
)

// uploadAttendancePhoto stores one camera picture (raw JPEG body) and returns
// its id for the clock request that follows.
func (s *Server) uploadAttendancePhoto(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	me := userID(r)
	if !s.limiter.allow("attendance-photo:"+me, 30) {
		return errf(429, "rate_limited", "ส่งรูปบ่อยเกินไป")
	}
	data, err := io.ReadAll(io.LimitReader(r.Body, maxAttendancePhotoBytes+1))
	if err != nil {
		return badRequest("อ่านรูปไม่สำเร็จ")
	}
	if len(data) > maxAttendancePhotoBytes {
		return errf(413, "too_large", "รูปใหญ่เกิน 1 MB")
	}
	if http.DetectContentType(data) != "image/jpeg" {
		return errf(415, "unsupported_type", "รองรับเฉพาะรูป JPG จากกล้อง")
	}
	id := newID()
	key := time.Now().UTC().Format("2006/01") + "/" + id
	dst := s.storagePath(key)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	if err := os.WriteFile(dst, data, 0o640); err != nil {
		return err
	}
	sum := sha256.Sum256(data)
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO files (id, uploader_id, name, mime, size, sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		id, me, attendancePhotoName, "image/jpeg", len(data), hex.EncodeToString(sum[:]), key, now()); err != nil {
		os.Remove(dst)
		return err
	}
	writeJSON(w, 201, map[string]string{"photoId": id})
	return nil
}

// checkAttendancePhoto accepts only the caller's own fresh, unused upload.
func (s *Server) checkAttendancePhoto(ctx context.Context, id, me string) error {
	var uploader, name string
	var created int64
	var deleted sql.NullInt64
	err := s.DB.QueryRow(ctx, `SELECT uploader_id, name, created_at, deleted_at FROM files WHERE id = ?`, id).Scan(&uploader, &name, &created, &deleted)
	bad := badRequest("รูปไม่ถูกต้องหรือหมดเวลาแล้ว กรุณาถ่ายใหม่")
	if errors.Is(err, sql.ErrNoRows) {
		return bad
	}
	if err != nil {
		return err
	}
	if uploader != me || name != attendancePhotoName || deleted.Valid || now()-created > attendancePhotoFresh.Milliseconds() {
		return bad
	}
	var used int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM attendance_records WHERE photo_file_id = ?`, id).Scan(&used); err != nil {
		return err
	}
	if used > 0 {
		return bad
	}
	return nil
}

// attendancePhoto serves a record's picture to the person and to admins.
func (s *Server) attendancePhoto(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	role, err := s.requireOrg(r, orgID, "member")
	if err != nil {
		return err
	}
	ctx := r.Context()
	var owner, fid, key string
	var created int64
	var deleted sql.NullInt64
	err = s.DB.QueryRow(ctx, `SELECT a.user_id, f.id, f.storage_key, f.created_at, f.deleted_at FROM attendance_records a JOIN files f ON f.id = a.photo_file_id
		WHERE a.id = ? AND a.org_id = ?`, r.PathValue("rid"), orgID).Scan(&owner, &fid, &key, &created, &deleted)
	if errors.Is(err, sql.ErrNoRows) {
		return errNotFound
	}
	if err != nil {
		return err
	}
	if owner != userID(r) && roleRank[role] < roleRank["admin"] {
		return errNotFound
	}
	if deleted.Valid {
		return errf(410, "gone", "รูปหมดอายุแล้ว")
	}
	fh, err := os.Open(s.storagePath(key))
	if err != nil {
		return errf(410, "gone", "ไม่พบรูปบนเซิร์ฟเวอร์")
	}
	defer fh.Close()
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("ETag", `"`+fid+`"`)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, "", time.UnixMilli(created), fh)
	return nil
}

type attendanceLogEntry struct {
	ID              string   `json:"id"`
	UserID          string   `json:"userId"`
	DisplayName     string   `json:"displayName"`
	Department      string   `json:"department"`
	Kind            string   `json:"kind"`
	At              int64    `json:"at"`
	Source          string   `json:"source"`
	Lat             *float64 `json:"lat"`
	Lng             *float64 `json:"lng"`
	Note            string   `json:"note"`
	Photo           string   `json:"photo"` // ok | expired | none
	PhotoSkipReason string   `json:"photoSkipReason"`
	Corrected       bool     `json:"corrected"`
	FaceStatus      string   `json:"faceStatus"` // '' | pass | review | approved | rejected
	FaceScore       *int     `json:"faceScore"`
	FaceNote        string   `json:"faceNote"`
	OutsideType     string   `json:"outsideType"` // clocked outside the area: why (key)
	OutsideLabel    string   `json:"outsideLabel"`
	OutsideReason   string   `json:"outsideReason"`
	OutsideDistance *int     `json:"outsideDistance"`
	Backoffice      string   `json:"backoffice"` // sending to BACKoffice: '' | hold | pending | sent | failed | no_id | skip
	BackofficeError string   `json:"backofficeError"`
}

// attendanceLog lists every clock-in/out of one day for admins, with photos.
func (s *Server) attendanceLog(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	date := r.URL.Query().Get("date")
	if date == "" {
		date = workDate(time.Now())
	}
	if _, err := time.Parse("2006-01-02", date); err != nil {
		return badRequest("วันที่ต้องอยู่ในรูปแบบ YYYY-MM-DD")
	}
	rows, err := s.DB.Query(r.Context(), `SELECT a.id, a.user_id, u.display_name, COALESCE(d.name, ''), a.kind, a.at, a.source, a.lat, a.lng, a.note,
			CASE WHEN a.photo_file_id IS NULL THEN 'none' WHEN f.deleted_at IS NULL THEN 'ok' ELSE 'expired' END,
			a.photo_skip_reason, CASE WHEN a.approval_id IS NULL THEN 0 ELSE 1 END, a.face_status, a.face_score, a.face_note, a.backoffice_status, a.backoffice_error, a.outside_type, a.outside_reason, a.outside_distance_m
		FROM attendance_records a JOIN users u ON u.id = a.user_id
		LEFT JOIN files f ON f.id = a.photo_file_id
		LEFT JOIN org_members m ON m.org_id = a.org_id AND m.user_id = a.user_id
		LEFT JOIN departments d ON d.id = m.department_id
		WHERE a.org_id = ? AND a.work_date = ? ORDER BY a.at`, orgID, date)
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []attendanceLogEntry{}
	for rows.Next() {
		var e attendanceLogEntry
		var lat, lng sql.NullFloat64
		var corrected int
		var score, dist sql.NullInt64
		if err := rows.Scan(&e.ID, &e.UserID, &e.DisplayName, &e.Department, &e.Kind, &e.At, &e.Source, &lat, &lng, &e.Note, &e.Photo, &e.PhotoSkipReason, &corrected, &e.FaceStatus, &score, &e.FaceNote, &e.Backoffice, &e.BackofficeError, &e.OutsideType, &e.OutsideReason, &dist); err != nil {
			return err
		}
		if score.Valid {
			v := int(score.Int64)
			e.FaceScore = &v
		}
		if dist.Valid {
			v := int(dist.Int64)
			e.OutsideDistance = &v
		}
		e.OutsideLabel = outsideTypes[e.OutsideType]
		if lat.Valid && lng.Valid {
			e.Lat, e.Lng = &lat.Float64, &lng.Float64
		}
		e.Corrected = corrected == 1
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	failures, err := s.scanFailuresOn(r.Context(), orgID, date)
	if err != nil {
		return err
	}
	writeJSON(w, 200, map[string]any{"date": date, "records": out, "failures": failures})
	return nil
}

// scanFailureEntry is a face scan that clocked nothing, in HRD's daily log.
type scanFailureEntry struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
	Department  string `json:"department"`
	Kind        string `json:"kind"`
	At          int64  `json:"at"`
	Reason      string `json:"reason"`
	Score       *int   `json:"score"`
}

func (s *Server) scanFailuresOn(ctx context.Context, orgID, date string) ([]scanFailureEntry, error) {
	rows, err := s.DB.Query(ctx, `SELECT f.user_id, u.display_name, COALESCE(d.name, ''), f.kind, f.at, f.reason, f.score
		FROM attendance_scan_failures f JOIN users u ON u.id = f.user_id
		LEFT JOIN org_members m ON m.org_id = f.org_id AND m.user_id = f.user_id
		LEFT JOIN departments d ON d.id = m.department_id
		WHERE f.org_id = ? AND f.work_date = ? ORDER BY f.at`, orgID, date)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []scanFailureEntry{}
	for rows.Next() {
		var e scanFailureEntry
		var score sql.NullInt64
		if err := rows.Scan(&e.UserID, &e.DisplayName, &e.Department, &e.Kind, &e.At, &e.Reason, &score); err != nil {
			return nil, err
		}
		if score.Valid {
			v := int(score.Int64)
			e.Score = &v
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

var attendancePhotoPurgedAt atomic.Int64

// purgeAttendancePhotos deletes pictures past their keeping period and uploads
// never used for a clock request. It does the work at most once an hour.
func (s *Server) purgeAttendancePhotos(ctx context.Context) {
	t := now()
	last := attendancePhotoPurgedAt.Load()
	if t-last < time.Hour.Milliseconds() || !attendancePhotoPurgedAt.CompareAndSwap(last, t) {
		return
	}
	s.purgeFaceData(ctx)
	oldest := t - int64(attendancePhotoDays)*24*time.Hour.Milliseconds()
	unusedBefore := t - 24*time.Hour.Milliseconds()
	rows, err := s.DB.Query(ctx, `SELECT f.id FROM files f WHERE f.name = ? AND f.deleted_at IS NULL AND (f.created_at < ?
		OR (f.created_at < ? AND NOT EXISTS (SELECT 1 FROM attendance_records a WHERE a.photo_file_id = f.id))) LIMIT 500`,
		attendancePhotoName, oldest, unusedBefore)
	if err != nil {
		s.Log.Warn("attendance photo purge", "err", err)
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
		if _, err := s.DB.Exec(ctx, `UPDATE files SET deleted_at = ? WHERE id = ?`, now(), id); err == nil {
			s.removeStoredFile(ctx, id)
		}
	}
	if len(ids) == 500 {
		attendancePhotoPurgedAt.Store(0) // more to do: run again on the next tick
	}
}
