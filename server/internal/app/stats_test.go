package app

import (
	"context"
	"testing"
	"time"
)

// Admins see how the organization uses SCP Talk; members cannot.
func TestOrgStats(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	admin, org := setupOrg(e, bob, carol)
	var g, d map[string]any
	bob.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ทีมพยาบาล", "memberIds": []string{carol.user["id"].(string)}}, &g)
	bob.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": carol.user["id"]}, &d)
	for i, body := range []string{"หนึ่ง", "สอง", "สาม"} {
		bob.call("POST", "/api/v1/conversations/"+g["id"].(string)+"/messages", map[string]any{"type": "text", "body": body, "clientMsgId": "g" + string(rune('a'+i))}, nil)
	}
	carol.call("POST", "/api/v1/conversations/"+d["id"].(string)+"/messages", map[string]any{"type": "text", "body": "ส่วนตัว", "clientMsgId": "d1"}, nil)

	var st struct {
		Members       int `json:"members"`
		ActiveToday   int `json:"activeToday"`
		MessagesToday int `json:"messagesToday"`
		Days          []struct {
			Day      string `json:"day"`
			Messages int    `json:"messages"`
			Senders  int    `json:"senders"`
		} `json:"days"`
		TopGroups []struct {
			Name     string `json:"name"`
			Messages int    `json:"messages"`
		} `json:"topGroups"`
	}
	if code := admin.call("GET", "/api/v1/orgs/"+org+"/stats", nil, &st); code != 200 {
		t.Fatal("stats", code)
	}
	today := st.Days[len(st.Days)-1]
	if st.Members != 3 || st.ActiveToday != 3 || len(st.Days) != 14 || st.MessagesToday != 4 || today.Senders != 2 {
		t.Fatalf("stats %+v", st)
	}
	if len(st.TopGroups) != 1 || st.TopGroups[0].Name != "ทีมพยาบาล" || st.TopGroups[0].Messages != 3 {
		t.Fatalf("top groups %+v", st.TopGroups)
	}
	if code := bob.call("GET", "/api/v1/orgs/"+org+"/stats", nil, nil); code != 403 {
		t.Fatal("member saw stats", code)
	}
}

// The 14-day figures for management: how clocking works and online meeting use.
func TestOrgStatsQuality(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	admin, org := setupOrg(e, bob, carol)
	db := e.app.Server.DB
	ctx := context.Background()
	if _, err := db.Exec(ctx, `UPDATE org_members SET joined_at = ? WHERE org_id = ?`, time.Now().AddDate(0, 0, -10).UnixMilli(), org); err != nil {
		t.Fatal(err)
	}
	settings(t, admin, org, map[string]any{}, 200)
	base := "/api/v1/orgs/" + org
	yesterday := time.Now().In(bkk).AddDate(0, 0, -1).Format("2006-01-02")
	// Bob clocks in himself today; HRD adds Carol's clock-in yesterday (no clock-out: a miss).
	clockAt(t, bob, org, "in", nil, 200)
	if st := admin.call("POST", base+"/attendance/users/"+carol.id()+"/records", map[string]any{"date": yesterday, "kind": "in", "time": "08:00"}, nil); st != 200 {
		t.Fatal("hrd add", st)
	}
	if _, err := db.Exec(ctx, `INSERT INTO attendance_scan_failures (id, org_id, user_id, work_date, kind, at, reason) VALUES ('f1', ?, ?, ?, 'in', ?, 'ภาพมืด')`, org, carol.id(), yesterday, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	// A meeting held: Bob was in the room 30 minutes and captions were saved.
	mid := liveMeeting(e, admin, org, bob)
	start := time.Now().Add(-40 * time.Minute).UnixMilli()
	if _, err := db.Exec(ctx, `INSERT INTO meeting_attendance (id, meeting_id, user_id, joined_at, left_at) VALUES ('a1', ?, ?, ?, ?)`, mid, bob.id(), start, start+30*60_000); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, `INSERT INTO meeting_transcripts (id, meeting_id, user_id, speaker, at, text, created_at) VALUES ('t1', ?, ?, 'Bob', ?, 'สวัสดี', ?)`, mid, bob.id(), start, start); err != nil {
		t.Fatal(err)
	}

	var st struct {
		Attendance struct {
			Records, Self, HrdFixes, Corrections, ScanFailures, MissedOut int
		} `json:"attendance"`
		Meetings struct {
			Held, People, Minutes, Transcribed, Summaries int
		} `json:"meetings"`
	}
	if code := admin.call("GET", base+"/stats", nil, &st); code != 200 {
		t.Fatal("stats", code)
	}
	a, m := st.Attendance, st.Meetings
	if a.Records != 2 || a.Self != 1 || a.HrdFixes != 1 || a.Corrections != 0 || a.ScanFailures != 1 || a.MissedOut != 1 {
		t.Fatalf("attendance %+v", a)
	}
	if m.Held != 1 || m.People != 1 || m.Minutes != 30 || m.Transcribed != 1 || m.Summaries != 0 {
		t.Fatalf("meetings %+v", m)
	}
}
