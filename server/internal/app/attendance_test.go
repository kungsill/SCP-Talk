package app

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

var bkk = func() *time.Location {
	l, err := time.LoadLocation("Asia/Bangkok")
	if err != nil {
		return time.FixedZone("ICT", 7*3600)
	}
	return l
}()

func allDays() []int { return []int{1, 2, 3, 4, 5, 6, 7} }

func settings(t *testing.T, c *client, org string, body map[string]any, want int) {
	t.Helper()
	base := map[string]any{"workStart": "00:00", "workEnd": "23:59", "graceMinutes": 0, "workdays": allDays(), "allowedNetworks": []string{}, "officeRadiusM": 0, "earlyOutLock": false}
	for k, v := range body {
		base[k] = v
	}
	var out map[string]any
	if st := c.call("PUT", "/api/v1/orgs/"+org+"/attendance/settings", base, &out); st != want {
		t.Fatalf("settings %d %v", st, out)
	}
}

func clockAt(t *testing.T, c *client, org, kind string, extra map[string]any, want int) map[string]any {
	t.Helper()
	body := map[string]any{"kind": kind}
	for k, v := range extra {
		body[k] = v
	}
	var out map[string]any
	if st := c.call("POST", "/api/v1/orgs/"+org+"/attendance/clock", body, &out); st != want {
		t.Fatalf("clock %s: %d %v", kind, st, out)
	}
	return out
}

func TestAttendance(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	a, org := setupOrg(e, b, c)
	base := "/api/v1/orgs/" + org + "/attendance"
	// Pretend everyone joined 40 days ago so past days count.
	if _, err := e.app.Server.DB.Exec(context.Background(), `UPDATE org_members SET joined_at = ? WHERE org_id = ?`, time.Now().AddDate(0, 0, -40).UnixMilli(), org); err != nil {
		t.Fatal(err)
	}

	settings(t, b, org, nil, 403)
	settings(t, a, org, map[string]any{"workStart": "17:00", "workEnd": "08:00"}, 400)
	settings(t, a, org, map[string]any{"allowedNetworks": []string{"not-a-network"}}, 400)
	// Work starts at midnight with no grace: any clock-in today is late.
	settings(t, a, org, nil, 200)

	clockAt(t, b, org, "out", nil, 409)
	today := clockAt(t, b, org, "in", nil, 200)["today"].(map[string]any)
	if today["status"] != "late" || today["lateMinutes"].(float64) <= 0 && time.Now().In(bkk).Hour()*60+time.Now().In(bkk).Minute() > 0 {
		t.Fatal("late not detected", today)
	}
	clockAt(t, b, org, "in", nil, 409)
	out := clockAt(t, b, org, "out", nil, 200)["today"].(map[string]any)
	if out["out"] == nil {
		t.Fatal("clock-out missing", out)
	}

	// Work starts at 23:59: clocking in now is on time.
	settings(t, a, org, map[string]any{"workStart": "23:58", "workEnd": "23:59"}, 200)
	if st := clockAt(t, c, org, "in", nil, 200)["today"].(map[string]any)["status"]; st != "working" {
		t.Fatal("on-time status", st)
	}

	// Network restriction (test client comes from 127.0.0.1).
	settings(t, a, org, map[string]any{"allowedNetworks": []string{"10.9.9.0/24"}}, 200)
	clockAt(t, a, org, "in", nil, 403)
	settings(t, a, org, map[string]any{"allowedNetworks": []string{"127.0.0.1"}}, 200)
	// Location: Siriraj-ish office, 100 m radius.
	settings(t, a, org, map[string]any{"officeLat": 13.7590, "officeLng": 100.4850, "officeRadiusM": 100}, 200)
	clockAt(t, a, org, "in", nil, 400)
	clockAt(t, a, org, "in", map[string]any{"lat": 13.80, "lng": 100.55, "accuracy": 20}, 403)
	clockAt(t, a, org, "in", map[string]any{"lat": 13.7593, "lng": 100.4852, "accuracy": 20}, 200)

	// Month view, approved leave and a correction via approval.
	yesterday := time.Now().In(bkk).AddDate(0, 0, -1).Format("2006-01-02")
	tpls := templatesByName(t, b, org)
	if _, ok := tpls["แก้ไขเวลาทำงาน"]; ok {
		t.Fatal("system template listed")
	}
	var lv map[string]any
	if st := c.call("POST", "/api/v1/approvals", map[string]any{"templateId": tpls["ขอลา"]["id"], "form": map[string]any{"leaveType": "ลาพักร้อน", "from": yesterday, "to": yesterday, "reason": "พักผ่อน"},
		"steps": []map[string]any{{"approverIds": []string{a.id()}}}}, &lv); st != 201 {
		t.Fatal(st, lv)
	}
	decide(t, a, lv["id"].(string), "approve", "", 200)

	if st := b.call("POST", base+"/corrections", map[string]any{"date": "2020-01-01", "kind": "in", "time": "08:00", "reason": "ลืม"}, nil); st != 400 {
		t.Fatal("ancient correction accepted", st)
	}
	var corr map[string]any
	if st := b.call("POST", base+"/corrections", map[string]any{"date": yesterday, "kind": "in", "time": "07:55", "reason": "ลืมลงเวลา"}, &corr); st != 201 {
		t.Fatal(st, corr)
	}
	if corr["templateName"] != "แก้ไขเวลาทำงาน" {
		t.Fatal(corr)
	}
	var tplID string
	if corr["templateId"] != nil {
		tplID = corr["templateId"].(string)
	}
	if st := b.call("POST", "/api/v1/approvals", map[string]any{"templateId": tplID, "form": map[string]any{"date": yesterday, "kind": "เข้างาน", "time": "07:00", "reason": "x"}, "steps": []map[string]any{{"approverIds": []string{a.id()}}}}, nil); st != 400 {
		t.Fatal("system template used directly", st)
	}
	decide(t, a, corr["id"].(string), "approve", "", 200)

	month := time.Now().In(bkk).AddDate(0, 0, -1).Format("2006-01")
	statusOn := func(c *client, date string) map[string]any {
		var days []map[string]any
		if st := c.call("GET", base+"/me?month="+month, nil, &days); st != 200 {
			t.Fatal(st)
		}
		for _, d := range days {
			if d["date"] == date {
				return d
			}
		}
		t.Fatal("date missing", date)
		return nil
	}
	if d := statusOn(c, yesterday); d["status"] != "leave" || d["leave"] != "ลาพักร้อน" {
		t.Fatal("leave day", d)
	}
	if d := statusOn(b, yesterday); d["in"] == nil || d["corrected"] != true {
		t.Fatal("correction not applied", d)
	}

	// Report: admins only, CSV with BOM and formula-safe names.
	if st := b.call("GET", base+"/report?month="+month, nil, nil); st != 403 {
		t.Fatal("member read report", st)
	}
	a.call("PATCH", "/api/v1/me", map[string]any{"displayName": "=HYPERLINK(1)"}, nil)
	var rep map[string]any
	if st := a.call("GET", base+"/report?month="+month, nil, &rep); st != 200 || len(rep["people"].([]any)) != 3 {
		t.Fatal(st, rep)
	}
	req, _ := http.NewRequest("GET", e.url+base+"/report?format=csv&month="+month, nil)
	req.Header.Set("Authorization", "Bearer "+a.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	csv := string(data)
	if !strings.HasPrefix(csv, "\xef\xbb\xbfชื่อ,") || !strings.Contains(csv, "'=HYPERLINK(1)") || strings.Contains(csv, "\n=HYPERLINK") {
		t.Fatalf("csv %q", csv)
	}

	// A newcomer is not absent on days before joining, and cannot correct them.
	newbie := e.register("Newbie", "web")
	var o map[string]any
	a.call("GET", "/api/v1/orgs/"+org, nil, &o)
	newbie.call("POST", "/api/v1/orgs/join", map[string]any{"inviteCode": o["inviteCode"]}, nil)
	if d := statusOn(newbie, yesterday); d["status"] != "not_member" {
		t.Fatal("newcomer counted absent", d)
	}
	if st := newbie.call("POST", base+"/corrections", map[string]any{"date": yesterday, "kind": "in", "time": "08:00", "reason": "x"}, nil); st != 400 {
		t.Fatal("correction before joining accepted", st)
	}

	// Other organizations cannot clock in here.
	other := e.register("Zed", "web")
	other.call("POST", "/api/v1/orgs", map[string]any{"name": "Other"}, nil)
	clockAt(t, other, org, "in", nil, 404)
}

// Once clocked in, clocking out (button or face scan) stays closed until the
// end of the work day; HRD can switch the lock off.
func TestAttendanceEarlyOutLock(t *testing.T) {
	if n := time.Now().In(bkk); n.Hour() == 23 && n.Minute() >= 58 {
		t.Skip("too close to the end of the test work day")
	}
	e := newEnv(t)
	b := e.register("Bob", "web")
	a, org := setupOrg(e, b)
	settings(t, a, org, map[string]any{"workEnd": "23:59", "earlyOutLock": true}, 200)
	var st map[string]any
	a.call("GET", "/api/v1/orgs/"+org+"/attendance/settings", nil, &st)
	if st["earlyOutLock"] != true {
		t.Fatal("lock not saved", st)
	}
	clockAt(t, b, org, "in", nil, 200)
	refused := clockAt(t, b, org, "out", nil, 409)
	if refused["error"].(map[string]any)["code"] != "too_early_out" {
		t.Fatal("early clock-out", refused)
	}
	var ch map[string]any
	if code := b.call("POST", "/api/v1/orgs/"+org+"/attendance/face/challenge", map[string]any{"kind": "out"}, &ch); code != 409 {
		t.Fatal("face challenge for an early clock-out", code, ch)
	}
	// A save without the field (an older page) keeps the lock on.
	var saved map[string]any
	a.call("PUT", "/api/v1/orgs/"+org+"/attendance/settings", map[string]any{"workStart": "00:00", "workEnd": "23:59", "workdays": allDays(), "allowedNetworks": []string{}}, &saved)
	if saved["earlyOutLock"] != true {
		t.Fatal("lock dropped by a save without it", saved)
	}
	settings(t, a, org, map[string]any{"workEnd": "23:59", "earlyOutLock": false}, 200)
	clockAt(t, b, org, "out", nil, 200)
}
