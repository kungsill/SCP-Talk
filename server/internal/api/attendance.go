package api

import (
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"scptalk/server/internal/db"
	"scptalk/server/internal/geo"
)

// Attendance (OA): clock in/out with optional network and location rules,
// late/absent/leave status per day, corrections through the approval flow,
// and a monthly report for admins. Dates are in Asia/Bangkok.

const correctionSystem = "attendance_correction"

type attendanceSettings struct {
	WorkStart       string   `json:"workStart"` // HH:MM
	WorkEnd         string   `json:"workEnd"`
	GraceMinutes    int      `json:"graceMinutes"`
	Workdays        []int    `json:"workdays"` // 1=Monday … 7=Sunday
	AllowedNetworks []string `json:"allowedNetworks"`
	OfficeLat       *float64 `json:"officeLat"`
	OfficeLng       *float64 `json:"officeLng"`
	OfficeRadiusM   int      `json:"officeRadiusM"`
	// AreaMode is none, circle (office point + radius) or polygon (a drawn
	// boundary). Stored empty for organizations set up before areas existed.
	AreaMode    string       `json:"areaMode"`
	AreaPolygon [][2]float64 `json:"areaPolygon"` // [lat, lng]
	AreaMarginM int          `json:"areaMarginM"` // GPS allowance outside the boundary
	// PhotoRequired asks for a live camera picture with every clock-in/out.
	PhotoRequired bool `json:"photoRequired"`
	// FaceRequired asks for a face scan (liveness steps + 1:1 match) instead;
	// FaceThreshold is the match % (70–85) that passes.
	FaceRequired  bool `json:"faceRequired"`
	FaceThreshold int  `json:"faceThreshold"`
	// Holidays are days off for everyone (not absent, not late). Left out of a
	// save (nil), the stored list stays as it is.
	Holidays []holiday `json:"holidays"`
	// Explicit exceptions to area/network restrictions. Omitted on save keeps
	// the list unchanged for older clients; an empty list revokes everyone.
	OutsideUserIDs []string `json:"outsideUserIds"`
	// Per-user access control for clocking in/out via SCP Talk:
	// "all" (everyone) or "selected" (only members listed in ClockUserIDs).
	ClockAccessMode string   `json:"clockAccessMode"`
	ClockUserIDs    []string `json:"clockUserIds"`
	// EarlyOutLock keeps clocking out closed until WorkEnd once someone has
	// clocked in (workdays only). Left out of a save (nil), it stays as it is.
	EarlyOutLock *bool `json:"earlyOutLock"`
}

// outOpensAt says when clocking out opens today: WorkEnd on a workday that is
// not a holiday, while the lock is on and that time has not come yet. The
// second result is false when clocking out is open now.
func (st *attendanceSettings) outOpensAt(t time.Time) (string, bool) {
	if st.EarlyOutLock != nil && !*st.EarlyOutLock {
		return "", false
	}
	t = t.In(bangkok)
	start, ok1 := parseHM(st.WorkStart)
	end, ok2 := parseHM(st.WorkEnd)
	if !ok1 || !ok2 || end <= start || t.Hour()*60+t.Minute() >= end {
		return "", false
	}
	wd := int(t.Weekday())
	if wd == 0 {
		wd = 7
	}
	workday := false
	for _, d := range st.Workdays {
		workday = workday || d == wd
	}
	date := t.Format("2006-01-02")
	for _, h := range st.Holidays {
		if h.Date == date {
			return "", false
		}
	}
	if !workday {
		return "", false
	}
	return st.WorkEnd, true
}

// errTooEarlyOut is returned while clocking out is still closed.
func errTooEarlyOut(at string) error {
	return errf(409, "too_early_out", "ยังไม่ถึงเวลาออกงาน สแกนออกได้ตั้งแต่ "+at+" น. ถ้าต้องออกก่อน (ลา/ป่วย/ราชการ) กรุณายื่นคำขอแก้เวลาหรือติดต่อ HRD")
}

func (st *attendanceSettings) canClock(uid string) bool {
	if st.ClockAccessMode != "selected" {
		return true
	}
	for _, id := range st.ClockUserIDs {
		if id == uid {
			return true
		}
	}
	return false
}

type holiday struct {
	Date string `json:"date"` // yyyy-mm-dd
	Name string `json:"name"`
}

func (s *Server) loadHolidays(ctx context.Context, q db.Querier, orgID string) ([]holiday, error) {
	rows, err := q.Query(ctx, `SELECT date, name FROM attendance_holidays WHERE org_id = ? ORDER BY date`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []holiday{}
	for rows.Next() {
		var h holiday
		if err := rows.Scan(&h.Date, &h.Name); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// mode resolves the stored mode, keeping older circle-only settings working.
func (st *attendanceSettings) mode() string {
	if st.AreaMode != "" {
		return st.AreaMode
	}
	if st.OfficeLat != nil && st.OfficeRadiusM > 0 {
		return "circle"
	}
	return "none"
}

func (st *attendanceSettings) polygon() []geo.Point {
	out := make([]geo.Point, len(st.AreaPolygon))
	for i, p := range st.AreaPolygon {
		out[i] = geo.Point{Lat: p[0], Lng: p[1]}
	}
	return out
}

func (s *Server) loadAttendanceSettings(ctx context.Context, q db.Querier, orgID string) (*attendanceSettings, error) {
	st := &attendanceSettings{WorkStart: "08:00", WorkEnd: "17:00", GraceMinutes: 5, Workdays: []int{1, 2, 3, 4, 5}, AllowedNetworks: []string{}, AreaMode: "none", AreaPolygon: [][2]float64{}, AreaMarginM: 20, FaceThreshold: 80, OutsideUserIDs: []string{}, ClockAccessMode: "all", ClockUserIDs: []string{}}
	lock := true
	st.EarlyOutLock = &lock
	var days, nets, poly, outsideIDs, clockMode, clockIDs string
	var lat, lng sql.NullFloat64
	err := q.QueryRow(ctx, `SELECT work_start, work_end, grace_minutes, workdays, allowed_networks, office_lat, office_lng, office_radius_m, area_mode, area_polygon, area_margin_m, photo_required, face_required, face_threshold, outside_user_ids, clock_access_mode, clock_user_ids, early_out_lock FROM attendance_settings WHERE org_id = ?`, orgID).
		Scan(&st.WorkStart, &st.WorkEnd, &st.GraceMinutes, &days, &nets, &lat, &lng, &st.OfficeRadiusM, &st.AreaMode, &poly, &st.AreaMarginM, &st.PhotoRequired, &st.FaceRequired, &st.FaceThreshold, &outsideIDs, &clockMode, &clockIDs, st.EarlyOutLock)
	if err != nil && err != sql.ErrNoRows {
		return nil, err
	}
	if clockMode == "selected" {
		st.ClockAccessMode = "selected"
	} else {
		st.ClockAccessMode = "all"
	}
	if clockIDs != "" {
		if err := json.Unmarshal([]byte(clockIDs), &st.ClockUserIDs); err != nil {
			return nil, err
		}
	}
	if outsideIDs != "" {
		if err := json.Unmarshal([]byte(outsideIDs), &st.OutsideUserIDs); err != nil {
			return nil, err
		}
	}
	if st.Holidays, err = s.loadHolidays(ctx, q, orgID); err != nil {
		return nil, err
	}
	if days == "" && nets == "" && poly == "" && !lat.Valid { // no settings saved yet
		return st, nil
	}
	st.Workdays = []int{}
	for _, d := range strings.Split(days, ",") {
		if n, err := strconv.Atoi(strings.TrimSpace(d)); err == nil {
			st.Workdays = append(st.Workdays, n)
		}
	}
	for _, n := range strings.Split(nets, ",") {
		if n = strings.TrimSpace(n); n != "" {
			st.AllowedNetworks = append(st.AllowedNetworks, n)
		}
	}
	if lat.Valid && lng.Valid {
		st.OfficeLat, st.OfficeLng = &lat.Float64, &lng.Float64
	}
	if poly != "" {
		if err := json.Unmarshal([]byte(poly), &st.AreaPolygon); err != nil {
			return nil, err
		}
	}
	st.AreaMode = st.mode()
	return st, nil
}

func parseHM(v string) (int, bool) {
	t, err := time.Parse("15:04", v)
	if err != nil {
		return 0, false
	}
	return t.Hour()*60 + t.Minute(), true
}

func (s *Server) getAttendanceSettings(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	st, err := s.loadAttendanceSettings(r.Context(), s.DB, orgID)
	if err != nil {
		return err
	}
	writeJSON(w, 200, st)
	return nil
}

func (s *Server) putAttendanceSettings(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in attendanceSettings
	if err := decode(r, &in); err != nil {
		return err
	}
	start, ok1 := parseHM(in.WorkStart)
	end, ok2 := parseHM(in.WorkEnd)
	if !ok1 || !ok2 || end <= start {
		return badRequest("เวลาเข้า-ออกงานไม่ถูกต้อง (HH:MM และเวลาออกต้องหลังเวลาเข้า)")
	}
	if in.GraceMinutes < 0 || in.GraceMinutes > 240 {
		return badRequest("ช่วงผ่อนผันต้องอยู่ระหว่าง 0–240 นาที")
	}
	var days []string
	seen := map[int]bool{}
	for _, d := range in.Workdays {
		if d < 1 || d > 7 || seen[d] {
			return badRequest("วันทำงานไม่ถูกต้อง")
		}
		seen[d] = true
		days = append(days, strconv.Itoa(d))
	}
	var nets []string
	for _, n := range in.AllowedNetworks {
		n = strings.TrimSpace(n)
		if n == "" {
			continue
		}
		if !strings.Contains(n, "/") {
			if ip := net.ParseIP(n); ip != nil && ip.To4() != nil {
				n += "/32"
			} else if ip != nil {
				n += "/128"
			}
		}
		if _, _, err := net.ParseCIDR(n); err != nil {
			return badRequest("เครือข่ายไม่ถูกต้อง: " + n)
		}
		nets = append(nets, n)
	}
	if (in.OfficeLat == nil) != (in.OfficeLng == nil) || in.OfficeRadiusM < 0 || in.OfficeRadiusM > 50000 {
		return badRequest("ตำแหน่งที่ทำงานไม่ถูกต้อง")
	}
	if in.OfficeLat != nil && (math.Abs(*in.OfficeLat) > 90 || math.Abs(*in.OfficeLng) > 180) {
		return badRequest("พิกัดไม่ถูกต้อง")
	}
	if in.FaceThreshold == 0 {
		in.FaceThreshold = 80
	}
	if in.FaceThreshold < 70 || in.FaceThreshold > 85 {
		return badRequest("เกณฑ์ความเหมือนของใบหน้าต้องอยู่ระหว่าง 70–85%")
	}
	if in.FaceRequired {
		in.PhotoRequired = true // a face scan always keeps the picture
	}
	if in.AreaMarginM < 0 || in.AreaMarginM > 200 {
		return badRequest("ระยะเผื่อ GPS ต้องอยู่ระหว่าง 0–200 เมตร")
	}
	switch in.AreaMode {
	case "", "none":
	case "circle":
		if in.OfficeLat == nil || in.OfficeRadiusM <= 0 {
			return badRequest("พื้นที่แบบวงกลมต้องมีจุดกลางและรัศมี")
		}
	case "polygon":
		if err := geo.Valid(in.polygon()); err != nil {
			return badRequest(err.Error())
		}
	default:
		return badRequest("รูปแบบพื้นที่ลงเวลาไม่ถูกต้อง")
	}
	if in.AreaPolygon == nil {
		in.AreaPolygon = [][2]float64{}
	}
	if len(in.Holidays) > 400 {
		return badRequest("วันหยุดมากเกินไป (ไม่เกิน 400 วัน)")
	}
	seenDay := map[string]bool{}
	for i, h := range in.Holidays {
		if _, err := time.Parse("2006-01-02", h.Date); err != nil || seenDay[h.Date] {
			return badRequest("วันหยุดไม่ถูกต้องหรือซ้ำ: " + h.Date)
		}
		seenDay[h.Date] = true
		in.Holidays[i].Name = clip(strings.TrimSpace(h.Name), 80)
	}
	polyJSON, _ := json.Marshal(in.AreaPolygon)
	ctx := r.Context()
	var prev *attendanceSettings
	loadPrev := func() (*attendanceSettings, error) {
		if prev != nil {
			return prev, nil
		}
		var err error
		prev, err = s.loadAttendanceSettings(ctx, s.DB, orgID)
		return prev, err
	}
	if in.OutsideUserIDs == nil {
		previous, err := loadPrev()
		if err != nil {
			return err
		}
		in.OutsideUserIDs = previous.OutsideUserIDs
	} else {
		if len(in.OutsideUserIDs) > 10000 {
			return badRequest("รายชื่อผู้มีสิทธิ์ลงเวลานอกพื้นที่มากเกินไป")
		}
		seen := map[string]bool{}
		for _, uid := range in.OutsideUserIDs {
			if seen[uid] {
				return badRequest("รายชื่อผู้มีสิทธิ์ลงเวลานอกพื้นที่ซ้ำกัน")
			}
			seen[uid] = true
			role, err := orgRole(ctx, s.DB, orgID, uid)
			if err != nil {
				return err
			}
			if role == "" {
				return badRequest("เลือกผู้มีสิทธิ์ลงเวลานอกพื้นที่จากสมาชิกปัจจุบันในองค์กรเท่านั้น")
			}
		}
	}
	switch in.ClockAccessMode {
	case "":
		previous, err := loadPrev()
		if err != nil {
			return err
		}
		in.ClockAccessMode = previous.ClockAccessMode
	case "all", "selected":
	default:
		return badRequest("รูปแบบสิทธิ์ลงเวลาไม่ถูกต้อง")
	}
	if in.ClockUserIDs == nil {
		previous, err := loadPrev()
		if err != nil {
			return err
		}
		in.ClockUserIDs = previous.ClockUserIDs
	} else {
		if len(in.ClockUserIDs) > 10000 {
			return badRequest("รายชื่อผู้มีสิทธิ์ลงเวลามากเกินไป")
		}
		seen := map[string]bool{}
		clean := make([]string, 0, len(in.ClockUserIDs))
		for _, uid := range in.ClockUserIDs {
			if seen[uid] {
				continue
			}
			seen[uid] = true
			role, err := orgRole(ctx, s.DB, orgID, uid)
			if err != nil {
				return err
			}
			if role == "" {
				return badRequest("เลือกผู้มีสิทธิ์ลงเวลาจากสมาชิกปัจจุบันในองค์กรเท่านั้น")
			}
			clean = append(clean, uid)
		}
		in.ClockUserIDs = clean
	}
	if in.EarlyOutLock == nil {
		previous, err := loadPrev()
		if err != nil {
			return err
		}
		in.EarlyOutLock = previous.EarlyOutLock
	}
	outsideJSON, _ := json.Marshal(in.OutsideUserIDs)
	clockUsersJSON, _ := json.Marshal(in.ClockUserIDs)
	_, err := s.DB.Exec(ctx, `INSERT INTO attendance_settings (org_id, work_start, work_end, grace_minutes, workdays, allowed_networks, office_lat, office_lng, office_radius_m, area_mode, area_polygon, area_margin_m, photo_required, face_required, face_threshold, outside_user_ids, clock_access_mode, clock_user_ids, early_out_lock, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (org_id) DO UPDATE SET work_start = excluded.work_start, work_end = excluded.work_end, grace_minutes = excluded.grace_minutes,
		workdays = excluded.workdays, allowed_networks = excluded.allowed_networks, office_lat = excluded.office_lat, office_lng = excluded.office_lng,
		office_radius_m = excluded.office_radius_m, area_mode = excluded.area_mode, area_polygon = excluded.area_polygon, area_margin_m = excluded.area_margin_m,
		photo_required = excluded.photo_required, face_required = excluded.face_required, face_threshold = excluded.face_threshold, outside_user_ids = excluded.outside_user_ids, clock_access_mode = excluded.clock_access_mode, clock_user_ids = excluded.clock_user_ids, early_out_lock = excluded.early_out_lock, updated_at = excluded.updated_at`,
		orgID, in.WorkStart, in.WorkEnd, in.GraceMinutes, strings.Join(days, ","), strings.Join(nets, ","), in.OfficeLat, in.OfficeLng, in.OfficeRadiusM, in.AreaMode, string(polyJSON), in.AreaMarginM, in.PhotoRequired, in.FaceRequired, in.FaceThreshold, string(outsideJSON), in.ClockAccessMode, string(clockUsersJSON), *in.EarlyOutLock, now())
	if err != nil {
		return err
	}
	if in.Holidays != nil {
		if err := s.DB.InTx(ctx, func(tx *db.Tx) error {
			if _, err := tx.Exec(ctx, `DELETE FROM attendance_holidays WHERE org_id = ?`, orgID); err != nil {
				return err
			}
			for _, h := range in.Holidays {
				if _, err := tx.Exec(ctx, `INSERT INTO attendance_holidays (org_id, date, name) VALUES (?, ?, ?)`, orgID, h.Date, h.Name); err != nil {
					return err
				}
			}
			return nil
		}); err != nil {
			return err
		}
	}
	s.audit(ctx, s.DB, r, orgID, "attendance.settings", orgID, "")
	return s.getAttendanceSettings(w, r)
}

func distanceM(lat1, lng1, lat2, lng2 float64) float64 {
	const R = 6371000.0
	rad := math.Pi / 180
	dLat, dLng := (lat2-lat1)*rad, (lng2-lng1)*rad
	a := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(lat1*rad)*math.Cos(lat2*rad)*math.Sin(dLng/2)*math.Sin(dLng/2)
	return 2 * R * math.Asin(math.Sqrt(a))
}

func workDate(t time.Time) string { return t.In(bangkok).Format("2006-01-02") }

type dayStatus struct {
	Date        string `json:"date"`
	In          *int64 `json:"in"`
	Out         *int64 `json:"out"`
	Status      string `json:"status"` // on_time | late | absent | leave | off | holiday | upcoming | working | incomplete | not_member
	LateMinutes int    `json:"lateMinutes"`
	Corrected   bool   `json:"corrected"`
	Leave       string `json:"leave,omitempty"`
	Holiday     string `json:"holiday,omitempty"` // the holiday's name
	// The first face scan that day that did not pass, for the clock-in or out
	// still missing ("scanned at 19:28, did not pass"): kind and time.
	ScanFailedKind string `json:"scanFailedKind,omitempty"`
	ScanFailedAt   *int64 `json:"scanFailedAt,omitempty"`
}

// dayRecords loads first-in and last-out per date for a user and range.
func (s *Server) dayRecords(ctx context.Context, orgID, uid, from, to string) (map[string]*dayStatus, error) {
	// Records HRD rejected after a failed face check do not count.
	rows, err := s.DB.Query(ctx, `SELECT work_date, kind, at, approval_id FROM attendance_records WHERE org_id = ? AND user_id = ? AND work_date >= ? AND work_date <= ? AND face_status <> 'rejected' ORDER BY at`, orgID, uid, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]*dayStatus{}
	for rows.Next() {
		var date, kind string
		var at int64
		var appr sql.NullString
		if err := rows.Scan(&date, &kind, &at, &appr); err != nil {
			return nil, err
		}
		d := out[date]
		if d == nil {
			d = &dayStatus{Date: date}
			out[date] = d
		}
		v := at
		if kind == "in" && (d.In == nil || at < *d.In) {
			d.In = &v
		}
		if kind == "out" && (d.Out == nil || at > *d.Out) {
			d.Out = &v
		}
		d.Corrected = d.Corrected || appr.Valid
	}
	return out, rows.Err()
}

// firstScanFailures maps "date|kind" to the time of that day's first failed
// face scan of that kind.
func (s *Server) firstScanFailures(ctx context.Context, orgID, uid, from, to string) (map[string]int64, error) {
	rows, err := s.DB.Query(ctx, `SELECT work_date, kind, MIN(at) FROM attendance_scan_failures WHERE org_id = ? AND user_id = ? AND work_date >= ? AND work_date <= ? GROUP BY work_date, kind`, orgID, uid, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var date, kind string
		var at int64
		if err := rows.Scan(&date, &kind, &at); err != nil {
			return nil, err
		}
		out[date+"|"+kind] = at
	}
	return out, rows.Err()
}

// leaveDays returns dates covered by the user's approved leave requests.
func (s *Server) leaveDays(ctx context.Context, orgID, uid, from, to string) (map[string]string, error) {
	rows, err := s.DB.Query(ctx, `SELECT form FROM approval_requests WHERE org_id = ? AND requester_id = ? AND status = 'approved' AND template_name = 'ขอลา'`, orgID, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var f map[string]string
		if json.Unmarshal([]byte(raw), &f) != nil {
			continue
		}
		a, err1 := time.Parse("2006-01-02", f["from"])
		b, err2 := time.Parse("2006-01-02", f["to"])
		if err1 != nil || err2 != nil || b.Before(a) || b.Sub(a) > 366*24*time.Hour {
			continue
		}
		for d := a; !d.After(b); d = d.AddDate(0, 0, 1) {
			if ds := d.Format("2006-01-02"); ds >= from && ds <= to {
				out[ds] = f["leaveType"]
			}
		}
	}
	return out, rows.Err()
}

// monthStatus evaluates every day of a month for one person.
func (s *Server) monthStatus(ctx context.Context, orgID, uid string, month time.Time, st *attendanceSettings) ([]*dayStatus, error) {
	first := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, bangkok)
	last := first.AddDate(0, 1, -1)
	from, to := first.Format("2006-01-02"), last.Format("2006-01-02")
	recs, err := s.dayRecords(ctx, orgID, uid, from, to)
	if err != nil {
		return nil, err
	}
	leaves, err := s.leaveDays(ctx, orgID, uid, from, to)
	if err != nil {
		return nil, err
	}
	failed, err := s.firstScanFailures(ctx, orgID, uid, from, to)
	if err != nil {
		return nil, err
	}
	workday := map[int]bool{}
	for _, d := range st.Workdays {
		workday[d] = true
	}
	holidays := map[string]string{}
	for _, h := range st.Holidays {
		holidays[h.Date] = h.Name
		if h.Name == "" {
			holidays[h.Date] = "วันหยุด"
		}
	}
	start, _ := parseHM(st.WorkStart)
	today := workDate(time.Now())
	// Days before joining the organization are not counted as absences.
	var joined int64
	if err := s.DB.QueryRow(ctx, `SELECT joined_at FROM org_members WHERE org_id = ? AND user_id = ?`, orgID, uid).Scan(&joined); err != nil {
		return nil, err
	}
	joinedDate := workDate(time.UnixMilli(joined))
	var out []*dayStatus
	for d := first; !d.After(last); d = d.AddDate(0, 0, 1) {
		ds := d.Format("2006-01-02")
		day := recs[ds]
		if day == nil {
			day = &dayStatus{Date: ds}
		}
		wd := int(d.Weekday())
		if wd == 0 {
			wd = 7
		}
		switch {
		case ds < joinedDate && day.In == nil:
			day.Status = "not_member"
		case leaves[ds] != "":
			day.Status, day.Leave = "leave", leaves[ds]
		case day.In != nil:
			in := time.UnixMilli(*day.In).In(bangkok)
			late := in.Hour()*60 + in.Minute() - start
			if late > st.GraceMinutes && workday[wd] && holidays[ds] == "" {
				day.Status, day.LateMinutes = "late", late
			} else {
				day.Status = "on_time"
			}
			if day.Out == nil {
				if ds == today {
					day.Status = map[string]string{"late": "late", "on_time": "working"}[day.Status]
				} else if day.Status == "on_time" {
					day.Status = "incomplete"
				}
			}
		case holidays[ds] != "":
			day.Status, day.Holiday = "holiday", holidays[ds]
		case !workday[wd]:
			day.Status = "off"
		case ds >= today:
			day.Status = "upcoming"
		default:
			day.Status = "absent"
		}
		if at, ok := failed[ds+"|in"]; ok && day.In == nil {
			day.ScanFailedKind, day.ScanFailedAt = "in", &at
		} else if at, ok := failed[ds+"|out"]; ok && day.In != nil && day.Out == nil {
			day.ScanFailedKind, day.ScanFailedAt = "out", &at
		}
		out = append(out, day)
	}
	return out, nil
}

// clockInput is what every way of clocking carries.
type clockInput struct {
	Kind     string   `json:"kind"`
	Lat      *float64 `json:"lat"`
	Lng      *float64 `json:"lng"`
	Accuracy float64  `json:"accuracy"`
	Note     string   `json:"note"`
	// Clocking in or out away from work (field work, a meeting elsewhere…):
	// the person picks why (OutsideType) and writes the reason; HRD sees it.
	OutsideType   string `json:"outsideType"`
	OutsideReason string `json:"outsideReason"`
}

// outsideTypes are the reasons one can pick for clocking outside the area.
var outsideTypes = map[string]string{
	"official":  "ไปราชการ / ประชุมนอกสถานที่",
	"community": "ปฏิบัติงานในชุมชน / เยี่ยมบ้าน",
	"refer":     "ส่งต่อผู้ป่วย",
	"training":  "อบรม / สัมมนา",
	"other":     "อื่น ๆ",
}

// clockRecord is the proof stored with a clock-in/out (all optional).
type clockRecord struct {
	photo      any // file id or nil
	faceStatus string
	faceScore  any // int or nil
	faceNote   string
	// set by clockAllowed when clocking outside the area
	outsideType     string
	outsideReason   string
	outsideDistance any // metres or nil
}

// clockAllowed runs the checks shared by every way of clocking: network,
// area and order (in before out). It returns the client IP and work date.
func (s *Server) clockAllowed(r *http.Request, orgID string, in clockInput, st *attendanceSettings, rec *clockRecord) (string, string, error) {
	if in.Kind != "in" && in.Kind != "out" {
		return "", "", badRequest("kind ต้องเป็น in หรือ out")
	}
	ctx, me := r.Context(), userID(r)
	if !st.canClock(me) {
		return "", "", errf(403, "clock_not_allowed", "บัญชีของคุณยังไม่ได้เปิดสิทธิ์ลงเวลาเข้า-ออกงานผ่านแอป SCP Talk กรุณาลงเวลาผ่านเครื่องสแกนของโรงพยาบาล หรือติดต่อ HRD")
	}
	ip := s.clientIP(r)
	// Only members explicitly selected by an admin may clock outside the area
	// or off the work network. They must still supply a reason and proof.
	outside, outsideWhy, distance := false, "", -1.0
	away := func(d float64, msg string) error {
		outside, outsideWhy, distance = true, msg, d
		return nil
	}
	if len(st.AllowedNetworks) > 0 {
		ok := false
		if addr := net.ParseIP(ip); addr != nil {
			for _, n := range st.AllowedNetworks {
				if _, cidr, err := net.ParseCIDR(n); err == nil && cidr.Contains(addr) {
					ok = true
				}
			}
		}
		if !ok {
			outside, outsideWhy = true, "ไม่ได้อยู่ในเครือข่ายของที่ทำงาน"
		}
	}
	switch mode := st.mode(); {
	case mode == "none":
	case in.Lat == nil || in.Lng == nil || math.IsNaN(*in.Lat) || math.IsNaN(*in.Lng):
		return "", "", errf(400, "location_required", "กรุณาอนุญาตตำแหน่งเพื่อลงเวลา")
	case mode == "circle":
		if st.OfficeLat == nil {
			break
		}
		if d := distanceM(*st.OfficeLat, *st.OfficeLng, *in.Lat, *in.Lng); d > float64(st.OfficeRadiusM)+math.Min(in.Accuracy, 100) {
			if err := away(d, fmt.Sprintf("อยู่นอกพื้นที่ลงเวลา (ห่าง %.0f เมตร)", d)); err != nil {
				return "", "", err
			}
		}
	case mode == "polygon":
		// The drawn boundary plus HRD's margin decides; the phone's own accuracy
		// figure is not trusted to widen it.
		poly, at := st.polygon(), geo.Point{Lat: *in.Lat, Lng: *in.Lng}
		if d := geo.DistanceToEdgeM(poly, at); !geo.Contains(poly, at) && d > float64(st.AreaMarginM) {
			if err := away(d, fmt.Sprintf("อยู่นอกพื้นที่ลงเวลา (ห่างจากขอบประมาณ %.0f เมตร)", d)); err != nil {
				return "", "", err
			}
		}
	}
	if outside {
		allowed := false
		for _, uid := range st.OutsideUserIDs {
			if uid == me {
				allowed = true
				break
			}
		}
		if !allowed {
			return "", "", errf(403, "outside_not_allowed", outsideWhy+" — คุณไม่ได้รับสิทธิ์ลงเวลานอกพื้นที่ กรุณาติดต่อผู้ดูแลระบบ")
		}
		reason := strings.TrimSpace(in.OutsideReason)
		if _, ok := outsideTypes[in.OutsideType]; !ok || reason == "" {
			return "", "", errf(403, "outside_reason_required", outsideWhy+" — เลือกเหตุผลและระบุรายละเอียดเพื่อลงเวลานอกพื้นที่")
		}
		if utf8.RuneCountInString(reason) > 300 {
			return "", "", badRequest("เหตุผลยาวเกิน 300 ตัวอักษร")
		}
		rec.outsideType, rec.outsideReason = in.OutsideType, reason
		if distance >= 0 {
			rec.outsideDistance = int(math.Round(distance))
		}
	}
	date := workDate(time.Now())
	var hasIn int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM attendance_records WHERE org_id = ? AND user_id = ? AND work_date = ? AND kind = 'in' AND face_status <> 'rejected'`, orgID, me, date).Scan(&hasIn); err != nil {
		return "", "", err
	}
	if in.Kind == "in" && hasIn > 0 {
		return "", "", errf(409, "already_in", "ลงเวลาเข้างานวันนี้แล้ว")
	}
	if in.Kind == "out" && hasIn == 0 {
		return "", "", errf(409, "not_in", "ยังไม่ได้ลงเวลาเข้างานวันนี้")
	}
	if at, locked := st.outOpensAt(time.Now()); in.Kind == "out" && locked {
		return "", "", errTooEarlyOut(at)
	}
	return ip, date, nil
}

func (s *Server) insertClock(ctx context.Context, orgID, me, ip, date string, in clockInput, rec clockRecord) error {
	_, err := s.DB.Exec(ctx, `INSERT INTO attendance_records (id, org_id, user_id, work_date, kind, at, source, ip, lat, lng, note, photo_file_id, face_status, face_score, face_note, backoffice_status, outside_type, outside_reason, outside_distance_m, created_at)
		VALUES (?, ?, ?, ?, ?, ?, 'web', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		newID(), orgID, me, date, in.Kind, time.Now().UnixMilli(), ip, in.Lat, in.Lng, clip(in.Note, 200), rec.photo, rec.faceStatus, rec.faceScore, clip(rec.faceNote, 200), s.backofficeStatusFor(rec.faceStatus),
		rec.outsideType, rec.outsideReason, rec.outsideDistance, now())
	return err
}

func (s *Server) clock(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	var in struct {
		clockInput
		// PhotoID is a picture from POST .../attendance/photo. When HRD requires
		// photos there is no way around it: a device without a camera cannot
		// clock (the person uses another device, or asks for a correction).
		PhotoID string `json:"photoId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, me := r.Context(), userID(r)
	if !s.limiter.allow("clock:"+me, 20) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	st, err := s.loadAttendanceSettings(ctx, s.DB, orgID)
	if err != nil {
		return err
	}
	if st.FaceRequired {
		return errf(400, "face_required", "ต้องสแกนใบหน้าเพื่อลงเวลา")
	}
	var rec clockRecord
	ip, date, err := s.clockAllowed(r, orgID, in.clockInput, st, &rec)
	if err != nil {
		return err
	}
	if in.PhotoID != "" {
		if err := s.checkAttendancePhoto(ctx, in.PhotoID, me); err != nil {
			return err
		}
		rec.photo = in.PhotoID
	} else if st.PhotoRequired {
		return errf(400, "photo_required", "ต้องถ่ายรูปจากกล้องเพื่อลงเวลา อุปกรณ์นี้ไม่มีกล้องหรือเปิดกล้องไม่ได้ กรุณาเปลี่ยนไปใช้มือถือหรือคอมที่มีกล้อง")
	}
	if err := s.insertClock(ctx, orgID, me, ip, date, in.clockInput, rec); err != nil {
		return err
	}
	return s.attendanceToday(w, r)
}

func (s *Server) attendanceToday(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	ctx := r.Context()
	st, err := s.loadAttendanceSettings(ctx, s.DB, orgID)
	if err != nil {
		return err
	}
	days, err := s.monthStatus(ctx, orgID, userID(r), time.Now().In(bangkok), st)
	if err != nil {
		return err
	}
	today := workDate(time.Now())
	for _, d := range days {
		if d.Date == today {
			writeJSON(w, 200, map[string]any{"today": d, "settings": st, "serverTime": now()})
			return nil
		}
	}
	return errNotFound
}

func parseMonth(v string) (time.Time, error) {
	if v == "" {
		return time.Now().In(bangkok), nil
	}
	t, err := time.ParseInLocation("2006-01", v, bangkok)
	if err != nil {
		return t, badRequest("เดือนต้องอยู่ในรูปแบบ YYYY-MM")
	}
	return t, nil
}

func (s *Server) myAttendance(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	month, err := parseMonth(r.URL.Query().Get("month"))
	if err != nil {
		return err
	}
	st, err := s.loadAttendanceSettings(r.Context(), s.DB, orgID)
	if err != nil {
		return err
	}
	days, err := s.monthStatus(r.Context(), orgID, userID(r), month, st)
	if err != nil {
		return err
	}
	writeJSON(w, 200, days)
	return nil
}

// adminUserAttendance returns a specific member's monthly day-by-day status and raw clock records for HRD.
func (s *Server) adminUserAttendance(w http.ResponseWriter, r *http.Request) error {
	orgID, uid := r.PathValue("id"), r.PathValue("uid")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	ctx := r.Context()
	month, err := parseMonth(r.URL.Query().Get("month"))
	if err != nil {
		return err
	}
	st, err := s.loadAttendanceSettings(ctx, s.DB, orgID)
	if err != nil {
		return err
	}
	days, err := s.monthStatus(ctx, orgID, uid, month, st)
	if err != nil {
		return err
	}
	first := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, bangkok).Format("2006-01-02")
	last := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, bangkok).AddDate(0, 1, -1).Format("2006-01-02")
	rows, err := s.DB.Query(ctx, `SELECT a.id, a.user_id, u.display_name, COALESCE(d.name, ''), a.kind, a.at, a.source, a.lat, a.lng, a.note,
			CASE WHEN a.photo_file_id IS NULL THEN 'none' WHEN f.deleted_at IS NULL THEN 'ok' ELSE 'expired' END,
			a.photo_skip_reason, CASE WHEN a.approval_id IS NULL THEN 0 ELSE 1 END, a.face_status, a.face_score, a.face_note, a.backoffice_status, a.backoffice_error, a.outside_type, a.outside_reason, a.outside_distance_m
		FROM attendance_records a JOIN users u ON u.id = a.user_id
		LEFT JOIN files f ON f.id = a.photo_file_id
		LEFT JOIN org_members m ON m.org_id = a.org_id AND m.user_id = a.user_id
		LEFT JOIN departments d ON d.id = m.department_id
		WHERE a.org_id = ? AND a.user_id = ? AND a.work_date >= ? AND a.work_date <= ? ORDER BY a.at DESC`, orgID, uid, first, last)
	if err != nil {
		return err
	}
	defer rows.Close()
	records := []attendanceLogEntry{}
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
		records = append(records, e)
	}
	face, _ := s.faceStatus(ctx, orgID, uid)
	writeJSON(w, 200, map[string]any{"days": days, "records": records, "face": face})
	return nil
}

// adminSetAttendanceRecord lets HRD directly add or adjust a member's clock-in or clock-out time for a date.
func (s *Server) adminSetAttendanceRecord(w http.ResponseWriter, r *http.Request) error {
	orgID, uid := r.PathValue("id"), r.PathValue("uid")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	var in struct {
		Date string `json:"date"` // YYYY-MM-DD
		Kind string `json:"kind"` // in | out
		Time string `json:"time"` // HH:MM
		Note string `json:"note"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Kind != "in" && in.Kind != "out" {
		return badRequest("kind ต้องเป็น in หรือ out")
	}
	at, err := time.ParseInLocation("2006-01-02 15:04", in.Date+" "+in.Time, bangkok)
	if err != nil {
		return badRequest("รูปแบบวันที่หรือเวลาไม่ถูกต้อง")
	}
	ctx := r.Context()
	// Replace existing records of the same kind on that date so HRD can adjust cleanly
	_, _ = s.DB.Exec(ctx, `DELETE FROM attendance_records WHERE org_id = ? AND user_id = ? AND work_date = ? AND kind = ?`, orgID, uid, in.Date, in.Kind)
	note := clip(strings.TrimSpace(in.Note), 200)
	if note == "" {
		note = "HRD ปรับเวลาให้"
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO attendance_records (id, org_id, user_id, work_date, kind, at, source, note, backoffice_status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'hrd', ?, ?, ?)`,
		newID(), orgID, uid, in.Date, in.Kind, at.UnixMilli(), note, s.backofficeStatusFor(""), now()); err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, orgID, "attendance.hrd_set."+in.Kind, uid, in.Date+" "+in.Time+" "+note)
	writeJSON(w, 200, map[string]any{"ok": true})
	return nil
}

type attendanceSummary struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
	Department  string `json:"department"`
	Present     int    `json:"present"`
	Late        int    `json:"late"`
	LateMinutes int    `json:"lateMinutes"`
	Absent      int    `json:"absent"`
	Leave       int    `json:"leave"`
	Incomplete  int    `json:"incomplete"`
}

func (s *Server) attendanceReport(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	ctx := r.Context()
	month, err := parseMonth(r.URL.Query().Get("month"))
	if err != nil {
		return err
	}
	st, err := s.loadAttendanceSettings(ctx, s.DB, orgID)
	if err != nil {
		return err
	}
	rows, err := s.DB.Query(ctx, `SELECT u.id, u.display_name, COALESCE(d.name, '') FROM org_members m JOIN users u ON u.id = m.user_id
		LEFT JOIN departments d ON d.id = m.department_id WHERE m.org_id = ? AND m.status = 'active'`, orgID)
	if err != nil {
		return err
	}
	var people []attendanceSummary
	for rows.Next() {
		var p attendanceSummary
		if err := rows.Scan(&p.UserID, &p.DisplayName, &p.Department); err != nil {
			rows.Close()
			return err
		}
		people = append(people, p)
	}
	rows.Close()
	sort.Slice(people, func(i, j int) bool {
		if people[i].Department != people[j].Department {
			return people[i].Department < people[j].Department
		}
		return people[i].DisplayName < people[j].DisplayName
	})
	for i := range people {
		days, err := s.monthStatus(ctx, orgID, people[i].UserID, month, st)
		if err != nil {
			return err
		}
		p := &people[i]
		for _, d := range days {
			switch d.Status {
			case "on_time", "working":
				p.Present++
			case "late":
				p.Present++
				p.Late++
				p.LateMinutes += d.LateMinutes
			case "absent":
				p.Absent++
			case "leave":
				p.Leave++
			case "incomplete":
				p.Present++
				p.Incomplete++
			}
		}
	}
	if r.URL.Query().Get("format") == "csv" {
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="attendance-`+month.Format("2006-01")+`.csv"`)
		_, _ = w.Write([]byte{0xEF, 0xBB, 0xBF}) // UTF-8 BOM so Excel reads Thai correctly
		cw := csv.NewWriter(w)
		_ = cw.Write([]string{"ชื่อ", "แผนก", "มาทำงาน (วัน)", "สาย (ครั้ง)", "สายรวม (นาที)", "ขาด (วัน)", "ลา (วัน)", "ไม่ลงเวลาออก (วัน)"})
		for _, p := range people {
			_ = cw.Write([]string{csvSafe(p.DisplayName), csvSafe(p.Department), strconv.Itoa(p.Present), strconv.Itoa(p.Late), strconv.Itoa(p.LateMinutes), strconv.Itoa(p.Absent), strconv.Itoa(p.Leave), strconv.Itoa(p.Incomplete)})
		}
		cw.Flush()
		return cw.Error()
	}
	writeJSON(w, 200, map[string]any{"month": month.Format("2006-01"), "people": people})
	return nil
}

// csvSafe stops spreadsheet formula injection from user-chosen names.
func csvSafe(v string) string {
	if v != "" && strings.ContainsRune("=+-@\t\r", rune(v[0])) {
		return "'" + v
	}
	return v
}

// ---------- corrections through approvals ----------

func (s *Server) correctionTemplate(ctx context.Context, orgID string) (string, error) {
	var id string
	err := s.DB.QueryRow(ctx, `SELECT id FROM approval_templates WHERE org_id = ? AND system = ?`, orgID, correctionSystem).Scan(&id)
	if err == nil {
		return id, nil
	}
	if err != sql.ErrNoRows {
		return "", err
	}
	fields, _ := json.Marshal([]formField{
		{Key: "date", Label: "วันที่", Type: "date", Required: true},
		{Key: "kind", Label: "รายการ", Type: "select", Required: true, Options: []string{"เข้างาน", "ออกงาน"}},
		{Key: "time", Label: "เวลา (HH:MM)", Type: "text", Required: true},
		{Key: "reason", Label: "เหตุผล", Type: "textarea", Required: true},
	})
	id = newID()
	_, err = s.DB.Exec(ctx, `INSERT INTO approval_templates (id, org_id, name, description, icon, fields, steps, cc, system, created_at, updated_at) VALUES (?, ?, 'แก้ไขเวลาทำงาน', 'ขอแก้เวลาเข้า-ออกงาน', '⏰', ?, '[]', '[]', ?, ?, ?)`,
		id, orgID, string(fields), correctionSystem, now(), now())
	return id, err
}

// requestCorrection files an approval to fix a missed or wrong clock entry;
// org owners/admins approve it and the record is added on approval.
func (s *Server) requestCorrection(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	var in struct {
		Date   string `json:"date"`
		Kind   string `json:"kind"` // in | out
		Time   string `json:"time"`
		Reason string `json:"reason"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	d, err := time.ParseInLocation("2006-01-02", in.Date, bangkok)
	if err != nil || d.After(time.Now()) || time.Since(d) > 62*24*time.Hour {
		return badRequest("ขอแก้ได้เฉพาะวันที่ผ่านมาไม่เกิน 60 วัน")
	}
	var joined int64
	if err := s.DB.QueryRow(r.Context(), `SELECT joined_at FROM org_members WHERE org_id = ? AND user_id = ?`, orgID, userID(r)).Scan(&joined); err != nil {
		return err
	}
	if in.Date < workDate(time.UnixMilli(joined)) {
		return badRequest("วันที่นี้อยู่ก่อนที่คุณเข้าร่วมองค์กร")
	}
	if _, ok := parseHM(in.Time); !ok {
		return badRequest("เวลาต้องอยู่ในรูปแบบ HH:MM")
	}
	kind := map[string]string{"in": "เข้างาน", "out": "ออกงาน"}[in.Kind]
	if kind == "" {
		return badRequest("kind ต้องเป็น in หรือ out")
	}
	if clip(in.Reason, 2000) == "" {
		return badRequest("กรุณาระบุเหตุผล")
	}
	ctx, me := r.Context(), userID(r)
	admins, err := queryStrings(ctx, s.DB, `SELECT user_id FROM org_members WHERE org_id = ? AND status = 'active' AND role IN ('owner', 'admin') AND user_id <> ?`, orgID, me)
	if err != nil {
		return err
	}
	if len(admins) == 0 {
		return badRequest("องค์กรยังไม่มีผู้ดูแลคนอื่นที่อนุมัติได้")
	}
	tid, err := s.correctionTemplate(ctx, orgID)
	if err != nil {
		return err
	}
	body, _ := json.Marshal(map[string]any{
		"templateId": tid,
		"form":       map[string]string{"date": in.Date, "kind": kind, "time": in.Time, "reason": in.Reason},
		"steps":      []stepDef{{Name: "ผู้ดูแลองค์กร", Mode: "any", ApproverIDs: admins}},
	})
	r2 := r.Clone(ctx)
	r2.Body = io.NopCloser(strings.NewReader(string(body)))
	r2 = r2.WithContext(context.WithValue(ctx, ctxAllowSystem, true))
	return s.createApproval(w, r2)
}

type ctxFlag int

const ctxAllowSystem ctxFlag = 1

// onApprovalApproved applies side effects of approved system requests.
func (s *Server) onApprovalApproved(ctx context.Context, id string) {
	var system, orgID, uid, form string
	if err := s.DB.QueryRow(ctx, `SELECT system, org_id, requester_id, form FROM approval_requests WHERE id = ?`, id).Scan(&system, &orgID, &uid, &form); err != nil || system != correctionSystem {
		return
	}
	var f map[string]string
	if json.Unmarshal([]byte(form), &f) != nil {
		return
	}
	at, err := time.ParseInLocation("2006-01-02 15:04", f["date"]+" "+f["time"], bangkok)
	if err != nil {
		return
	}
	kind := map[string]string{"เข้างาน": "in", "ออกงาน": "out"}[f["kind"]]
	if kind == "" {
		return
	}
	var n int
	if s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM attendance_records WHERE approval_id = ?`, id).Scan(&n) != nil || n > 0 {
		return
	}
	if kind == "in" { // the corrected entry replaces any earlier clock-in that day
		_, _ = s.DB.Exec(ctx, `DELETE FROM attendance_records WHERE org_id = ? AND user_id = ? AND work_date = ? AND kind = 'in'`, orgID, uid, f["date"])
	}
	// Sent to BACKoffice like a time HRD adds, so both systems agree.
	if _, err := s.DB.Exec(ctx, `INSERT INTO attendance_records (id, org_id, user_id, work_date, kind, at, source, approval_id, note, backoffice_status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'correction', ?, ?, ?, ?)`,
		newID(), orgID, uid, f["date"], kind, at.UnixMilli(), id, clip(f["reason"], 200), s.backofficeStatusFor(""), now()); err != nil {
		s.Log.Error("apply attendance correction", "err", err)
	}
}
