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
	st := &attendanceSettings{WorkStart: "08:00", WorkEnd: "17:00", GraceMinutes: 5, Workdays: []int{1, 2, 3, 4, 5}, AllowedNetworks: []string{}, AreaMode: "none", AreaPolygon: [][2]float64{}, AreaMarginM: 20}
	var days, nets, poly string
	var lat, lng sql.NullFloat64
	err := q.QueryRow(ctx, `SELECT work_start, work_end, grace_minutes, workdays, allowed_networks, office_lat, office_lng, office_radius_m, area_mode, area_polygon, area_margin_m FROM attendance_settings WHERE org_id = ?`, orgID).
		Scan(&st.WorkStart, &st.WorkEnd, &st.GraceMinutes, &days, &nets, &lat, &lng, &st.OfficeRadiusM, &st.AreaMode, &poly, &st.AreaMarginM)
	if err == sql.ErrNoRows {
		return st, nil
	}
	if err != nil {
		return nil, err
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
	polyJSON, _ := json.Marshal(in.AreaPolygon)
	ctx := r.Context()
	_, err := s.DB.Exec(ctx, `INSERT INTO attendance_settings (org_id, work_start, work_end, grace_minutes, workdays, allowed_networks, office_lat, office_lng, office_radius_m, area_mode, area_polygon, area_margin_m, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (org_id) DO UPDATE SET work_start = excluded.work_start, work_end = excluded.work_end, grace_minutes = excluded.grace_minutes,
		workdays = excluded.workdays, allowed_networks = excluded.allowed_networks, office_lat = excluded.office_lat, office_lng = excluded.office_lng,
		office_radius_m = excluded.office_radius_m, area_mode = excluded.area_mode, area_polygon = excluded.area_polygon, area_margin_m = excluded.area_margin_m, updated_at = excluded.updated_at`,
		orgID, in.WorkStart, in.WorkEnd, in.GraceMinutes, strings.Join(days, ","), strings.Join(nets, ","), in.OfficeLat, in.OfficeLng, in.OfficeRadiusM, in.AreaMode, string(polyJSON), in.AreaMarginM, now())
	if err != nil {
		return err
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
	Status      string `json:"status"` // on_time | late | absent | leave | off | upcoming | working | incomplete | not_member
	LateMinutes int    `json:"lateMinutes"`
	Corrected   bool   `json:"corrected"`
	Leave       string `json:"leave,omitempty"`
}

// dayRecords loads first-in and last-out per date for a user and range.
func (s *Server) dayRecords(ctx context.Context, orgID, uid, from, to string) (map[string]*dayStatus, error) {
	rows, err := s.DB.Query(ctx, `SELECT work_date, kind, at, approval_id FROM attendance_records WHERE org_id = ? AND user_id = ? AND work_date >= ? AND work_date <= ? ORDER BY at`, orgID, uid, from, to)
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
	workday := map[int]bool{}
	for _, d := range st.Workdays {
		workday[d] = true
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
			if late > st.GraceMinutes && workday[wd] {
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
		case !workday[wd]:
			day.Status = "off"
		case ds >= today:
			day.Status = "upcoming"
		default:
			day.Status = "absent"
		}
		out = append(out, day)
	}
	return out, nil
}

func (s *Server) clock(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "member"); err != nil {
		return err
	}
	var in struct {
		Kind     string   `json:"kind"`
		Lat      *float64 `json:"lat"`
		Lng      *float64 `json:"lng"`
		Accuracy float64  `json:"accuracy"`
		Note     string   `json:"note"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Kind != "in" && in.Kind != "out" {
		return badRequest("kind ต้องเป็น in หรือ out")
	}
	ctx, me := r.Context(), userID(r)
	if !s.limiter.allow("clock:"+me, 20) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	st, err := s.loadAttendanceSettings(ctx, s.DB, orgID)
	if err != nil {
		return err
	}
	ip := s.clientIP(r)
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
			return errf(403, "network_not_allowed", "ลงเวลาได้เฉพาะจากเครือข่ายของที่ทำงาน")
		}
	}
	switch mode := st.mode(); {
	case mode == "none":
	case in.Lat == nil || in.Lng == nil || math.IsNaN(*in.Lat) || math.IsNaN(*in.Lng):
		return errf(400, "location_required", "กรุณาอนุญาตตำแหน่งเพื่อลงเวลา")
	case mode == "circle":
		if st.OfficeLat == nil {
			break
		}
		if d := distanceM(*st.OfficeLat, *st.OfficeLng, *in.Lat, *in.Lng); d > float64(st.OfficeRadiusM)+math.Min(in.Accuracy, 100) {
			return errf(403, "out_of_area", fmt.Sprintf("อยู่นอกพื้นที่ลงเวลา (ห่าง %.0f เมตร)", d))
		}
	case mode == "polygon":
		// The drawn boundary plus HRD's margin decides; the phone's own accuracy
		// figure is not trusted to widen it.
		poly, me := st.polygon(), geo.Point{Lat: *in.Lat, Lng: *in.Lng}
		if d := geo.DistanceToEdgeM(poly, me); !geo.Contains(poly, me) && d > float64(st.AreaMarginM) {
			return errf(403, "out_of_area", fmt.Sprintf("อยู่นอกพื้นที่ลงเวลา (ห่างจากขอบประมาณ %.0f เมตร)", d))
		}
	}
	t := time.Now()
	date := workDate(t)
	var hasIn int
	if err := s.DB.QueryRow(ctx, `SELECT COUNT(*) FROM attendance_records WHERE org_id = ? AND user_id = ? AND work_date = ? AND kind = 'in'`, orgID, me, date).Scan(&hasIn); err != nil {
		return err
	}
	if in.Kind == "in" && hasIn > 0 {
		return errf(409, "already_in", "ลงเวลาเข้างานวันนี้แล้ว")
	}
	if in.Kind == "out" && hasIn == 0 {
		return errf(409, "not_in", "ยังไม่ได้ลงเวลาเข้างานวันนี้")
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO attendance_records (id, org_id, user_id, work_date, kind, at, source, ip, lat, lng, note, created_at) VALUES (?, ?, ?, ?, ?, ?, 'web', ?, ?, ?, ?, ?)`,
		newID(), orgID, me, date, in.Kind, t.UnixMilli(), ip, in.Lat, in.Lng, clip(in.Note, 200), now()); err != nil {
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
	if _, err := s.DB.Exec(ctx, `INSERT INTO attendance_records (id, org_id, user_id, work_date, kind, at, source, approval_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, 'correction', ?, ?, ?)`,
		newID(), orgID, uid, f["date"], kind, at.UnixMilli(), id, clip(f["reason"], 200), now()); err != nil {
		s.Log.Error("apply attendance correction", "err", err)
	}
}
