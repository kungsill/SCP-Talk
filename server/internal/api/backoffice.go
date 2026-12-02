package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// BACKoffice: SCP Talk clock-ins go to BACKoffice's time attendance API
// (POST /api/v1/time_attendance/receive) as one more device, so BACKoffice
// keeps working out shifts, lateness and OT from the fingerprint scanners and
// SCP Talk together. user_id is the member's BACKoffice id (HRD sets it on the
// organization page). Records waiting for HRD's face review are held; rejected
// ones are never sent. Sending retries with growing gaps until it works.

const (
	backofficeBatch    = 200
	backofficeMaxTries = 20
)

func (s *Server) backofficeReady() bool {
	return s.Cfg.BackofficeURL != "" && s.Cfg.BackofficeToken != "" && s.Cfg.BackofficeDeviceSN != ""
}

// backofficeStatusFor is the sending state a new clock-in starts in.
func (s *Server) backofficeStatusFor(faceStatus string) string {
	switch {
	case !s.backofficeReady():
		return ""
	case faceStatus == "review":
		return "hold"
	default:
		return "pending"
	}
}

func backofficeTime(ms int64) string {
	return time.UnixMilli(ms).In(bangkok).Format("2006-01-02 15:04:05")
}

type backofficeEntry struct {
	UserID         any    `json:"user_id"`
	TimeAttendance string `json:"time_attendance"`
	Result         *bool  `json:"result,omitempty"`
}

// backofficeUserID sends numeric ids as numbers (as BACKoffice's example does).
func backofficeUserID(id string) any {
	if n, err := strconv.ParseInt(id, 10, 64); err == nil {
		return n
	}
	return id
}

func (s *Server) backofficeCall(ctx context.Context, method, path string, query url.Values, body any) ([]byte, int, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	u := s.Cfg.BackofficeURL + path
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	var rd io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return nil, 0, err
		}
		rd = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("api-token", s.Cfg.BackofficeToken)
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SCPTalk/1.0")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return data, resp.StatusCode, nil
}

func shortBody(b []byte) string {
	t := strings.TrimSpace(string(b))
	if len([]rune(t)) > 160 {
		t = string([]rune(t)[:160]) + "…"
	}
	return t
}

var backofficeBusy atomic.Bool

// sendBackoffice sends waiting clock-ins; one run at a time.
func (s *Server) sendBackoffice(ctx context.Context) {
	if !s.backofficeReady() || !backofficeBusy.CompareAndSwap(false, true) {
		return
	}
	defer backofficeBusy.Store(false)
	t := now()
	rows, err := s.DB.Query(ctx, `SELECT a.id, a.at, a.backoffice_tries, COALESCE(m.backoffice_id, '') FROM attendance_records a
		LEFT JOIN org_members m ON m.org_id = a.org_id AND m.user_id = a.user_id
		WHERE a.backoffice_status = 'pending' AND a.backoffice_next_at <= ? ORDER BY a.at LIMIT ?`, t, backofficeBatch)
	if err != nil {
		s.Log.Warn("backoffice queue", "err", err)
		return
	}
	type item struct {
		id, bo string
		at     int64
		tries  int
	}
	var items []item
	for rows.Next() {
		var it item
		if rows.Scan(&it.id, &it.at, &it.tries, &it.bo) == nil {
			items = append(items, it)
		}
	}
	rows.Close()
	var send []item
	for _, it := range items {
		if it.bo == "" {
			_, _ = s.DB.Exec(ctx, `UPDATE attendance_records SET backoffice_status = 'no_id', backoffice_error = 'ยังไม่ได้กำหนด BACKoffice ID' WHERE id = ?`, it.id)
			continue
		}
		send = append(send, it)
	}
	if len(send) == 0 {
		return
	}
	data := make([]backofficeEntry, len(send))
	for i, it := range send {
		data[i] = backofficeEntry{UserID: backofficeUserID(it.bo), TimeAttendance: backofficeTime(it.at)}
	}
	body, status, err := s.backofficeCall(ctx, "POST", "/api/v1/time_attendance/receive", nil, map[string]any{"device_sn": s.Cfg.BackofficeDeviceSN, "data": data})
	var out struct {
		Message string            `json:"message"`
		Data    []backofficeEntry `json:"data"`
	}
	problem := ""
	switch {
	case err != nil:
		problem = "ติดต่อ BACKoffice ไม่ได้: " + err.Error()
	case status != 200:
		problem = fmt.Sprintf("BACKoffice ตอบ %d: %s", status, shortBody(body))
	case json.Unmarshal(body, &out) != nil || !strings.EqualFold(out.Message, "success"):
		problem = "BACKoffice ตอบไม่ถูกรูปแบบ: " + shortBody(body)
	}
	if problem != "" {
		// Whole batch: try again later, with growing gaps.
		for _, it := range send {
			tries := it.tries + 1
			wait := time.Minute << min(tries-1, 6) // 1, 2, 4 … 64 minutes
			st := "pending"
			if tries >= backofficeMaxTries {
				st = "failed"
			}
			_, _ = s.DB.Exec(ctx, `UPDATE attendance_records SET backoffice_status = ?, backoffice_tries = ?, backoffice_next_at = ?, backoffice_error = ? WHERE id = ?`,
				st, tries, now()+wait.Milliseconds(), clip(problem, 300), it.id)
		}
		s.Log.Warn("backoffice send", "records", len(send), "problem", problem)
		return
	}
	// Per row: BACKoffice says result true/false for each user id + time.
	result := map[string]bool{}
	for _, e := range out.Data {
		if e.Result != nil {
			result[fmt.Sprint(e.UserID)+"|"+e.TimeAttendance] = *e.Result
		}
	}
	for _, it := range send {
		ok, known := result[fmt.Sprint(backofficeUserID(it.bo))+"|"+backofficeTime(it.at)]
		if !known {
			ok = true // BACKoffice said success for the batch without listing the row
		}
		if ok {
			_, _ = s.DB.Exec(ctx, `UPDATE attendance_records SET backoffice_status = 'sent', backoffice_sent_at = ?, backoffice_error = '' WHERE id = ?`, now(), it.id)
		} else {
			_, _ = s.DB.Exec(ctx, `UPDATE attendance_records SET backoffice_status = 'failed', backoffice_error = 'BACKoffice ไม่รับรายการนี้ (ตรวจ BACKoffice ID)' WHERE id = ?`, it.id)
		}
	}
}

// backofficeInfo shows HRD whether sending works and what is waiting.
func (s *Server) backofficeInfo(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	out := map[string]any{"configured": s.backofficeReady(), "deviceSn": s.Cfg.BackofficeDeviceSN, "host": ""}
	if u, err := url.Parse(s.Cfg.BackofficeURL); err == nil {
		out["host"] = u.Host
	}
	counts := map[string]int{}
	rows, err := s.DB.Query(r.Context(), `SELECT backoffice_status, COUNT(*) FROM attendance_records WHERE org_id = ? AND backoffice_status <> '' AND at > ? GROUP BY backoffice_status`,
		orgID, now()-31*24*time.Hour.Milliseconds())
	if err != nil {
		return err
	}
	for rows.Next() {
		var st string
		var n int
		if rows.Scan(&st, &n) == nil {
			counts[st] = n
		}
	}
	rows.Close()
	out["counts"] = counts
	var lastErr sql.NullString
	_ = s.DB.QueryRow(r.Context(), `SELECT backoffice_error FROM attendance_records WHERE org_id = ? AND backoffice_error <> '' AND backoffice_status IN ('pending', 'failed') ORDER BY at DESC LIMIT 1`, orgID).Scan(&lastErr)
	out["lastError"] = lastErr.String
	var lastSent sql.NullInt64
	_ = s.DB.QueryRow(r.Context(), `SELECT MAX(backoffice_sent_at) FROM attendance_records WHERE org_id = ?`, orgID).Scan(&lastSent)
	if lastSent.Valid {
		out["lastSentAt"] = lastSent.Int64
	}
	var noID int
	_ = s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM org_members WHERE org_id = ? AND status = 'active' AND backoffice_id = ''`, orgID).Scan(&noID)
	out["membersWithoutId"] = noID
	writeJSON(w, 200, out)
	return nil
}

// testBackoffice reads (never writes) a device's records for today, to check
// the address, token and device number.
func (s *Server) testBackoffice(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	if !s.backofficeReady() {
		return errf(400, "backoffice_unconfigured", "ยังไม่ได้ตั้งค่า SCP_BACKOFFICE_URL / TOKEN / DEVICE_SN ใน config\\scptalk.env")
	}
	var in struct {
		DeviceSN string `json:"deviceSn"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	sn := strings.TrimSpace(in.DeviceSN)
	if sn == "" {
		sn = s.Cfg.BackofficeDeviceSN
	}
	today := workDate(time.Now())
	q := url.Values{"device_sn": {sn}, "start_date": {today}, "end_date": {today}}
	body, status, err := s.backofficeCall(r.Context(), "GET", "/api/v1/time_attendance/device/view", q, nil)
	if err != nil {
		writeJSON(w, 200, map[string]any{"ok": false, "message": "ติดต่อ BACKoffice ไม่ได้: " + err.Error()})
		return nil
	}
	var out struct {
		Message string            `json:"message"`
		Data    []backofficeEntry `json:"data"`
		Total   *int              `json:"total"`
	}
	if status != 200 || json.Unmarshal(body, &out) != nil {
		writeJSON(w, 200, map[string]any{"ok": false, "message": fmt.Sprintf("BACKoffice ตอบ %d: %s", status, shortBody(body))})
		return nil
	}
	ok := strings.EqualFold(out.Message, "success") || out.Data != nil || out.Total != nil
	msg := out.Message
	if msg == "" {
		msg = "success"
	}
	writeJSON(w, 200, map[string]any{"ok": ok, "message": msg, "deviceSn": sn, "date": today, "count": len(out.Data)})
	return nil
}

// retryBackoffice puts failed records back in the queue and sends waiting ones now.
func (s *Server) retryBackoffice(w http.ResponseWriter, r *http.Request) error {
	orgID := r.PathValue("id")
	if _, err := s.requireOrg(r, orgID, "admin"); err != nil {
		return err
	}
	if _, err := s.DB.Exec(r.Context(), `UPDATE attendance_records SET backoffice_status = 'pending', backoffice_tries = 0, backoffice_next_at = 0 WHERE org_id = ? AND backoffice_status IN ('failed', 'no_id', 'pending')`, orgID); err != nil {
		return err
	}
	return s.backofficeInfo(w, r)
}
