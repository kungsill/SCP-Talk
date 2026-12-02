package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"scptalk/server/internal/config"
)

type boReceived struct {
	token, deviceSN string
	rows            []map[string]any
}

func fakeBackoffice(t *testing.T, fail *bool) (*httptest.Server, func() []boReceived) {
	var mu sync.Mutex
	var got []boReceived
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/time_attendance/receive":
			var in struct {
				DeviceSN string           `json:"device_sn"`
				Data     []map[string]any `json:"data"`
			}
			_ = json.NewDecoder(r.Body).Decode(&in)
			mu.Lock()
			got = append(got, boReceived{r.Header.Get("api-token"), in.DeviceSN, in.Data})
			mu.Unlock()
			if *fail {
				w.WriteHeader(500)
				_, _ = w.Write([]byte("down"))
				return
			}
			for _, d := range in.Data {
				d["result"] = true
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"message": "success", "data": in.Data})
		case "/api/v1/time_attendance/device/view":
			if r.Header.Get("api-token") != "bo-token" || r.URL.Query().Get("device_sn") == "" || r.URL.Query().Get("start_date") == "" {
				w.WriteHeader(401)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"message": "success", "data": []any{map[string]any{"user_id": 4, "time_attendance": "2026-11-18 08:41:00", "result": true}}})
		default:
			w.WriteHeader(404)
		}
	}))
	return ts, func() []boReceived { mu.Lock(); defer mu.Unlock(); return append([]boReceived(nil), got...) }
}

func TestBackoffice(t *testing.T) {
	fail := false
	bo, received := fakeBackoffice(t, &fail)
	defer bo.Close()
	e := newEnv(t, func(c *config.Config) {
		c.BackofficeURL, c.BackofficeToken, c.BackofficeDeviceSN = bo.URL, "bo-token", "SCPTALK01"
	})
	bob := e.register("Bob", "web")
	carol := e.register("Carol", "web")
	admin, org := setupOrg(e, bob, carol)
	settings(t, admin, org, map[string]any{}, 200)
	base := "/api/v1/orgs/" + org
	bobID, carolID := bob.user["id"].(string), carol.user["id"].(string)
	setBO := func(uid, id string, want int) {
		t.Helper()
		if st := admin.call("PATCH", base+"/members/"+uid, map[string]any{"backofficeId": id}, nil); st != want {
			t.Fatal("set backoffice id", id, st)
		}
	}
	setBO(bobID, "abc", 400)
	setBO(bobID, "90417", 204)
	setBO(carolID, "90417", 409) // already Bob's
	if st := bob.call("PATCH", base+"/members/"+carolID, map[string]any{"backofficeId": "9"}, nil); st != 403 {
		t.Fatal("member set someone's id", st)
	}
	// Names: only staff the org imported, or one's own; Carol registered herself.
	if st := admin.call("PATCH", base+"/members/"+carolID, map[string]any{"displayName": "Carol X"}, nil); st != 403 {
		t.Fatal("renamed a self-registered member", st)
	}
	if st := admin.call("PATCH", base+"/members/"+admin.user["id"].(string), map[string]any{"displayName": "Alice HRD"}, nil); st != 204 {
		t.Fatal("rename self", st)
	}
	var members []struct {
		UserID       string `json:"userId"`
		BackofficeID string `json:"backofficeId"`
	}
	admin.call("GET", base+"/members?q=90417", nil, &members)
	if len(members) != 1 || members[0].UserID != bobID || members[0].BackofficeID != "90417" {
		t.Fatal("search by BACKoffice id", members)
	}

	var test map[string]any
	if st := admin.call("POST", base+"/attendance/backoffice/test", map[string]any{"deviceSn": "FP001"}, &test); st != 200 || test["ok"] != true || test["count"] != 1.0 {
		t.Fatal("connection test", st, test)
	}

	var info struct {
		Counts           map[string]int `json:"counts"`
		MembersWithoutID int            `json:"membersWithoutId"`
	}
	// The background loop may be the one that sends: run and wait until done.
	settle := func(done func() bool) {
		t.Helper()
		for i := 0; i < 100 && !done(); i++ {
			e.app.Server.ExpireOnce(t.Context())
			time.Sleep(50 * time.Millisecond)
			info.Counts = nil
			admin.call("GET", base+"/attendance/backoffice", nil, &info)
		}
	}
	clockAt(t, bob, org, "in", nil, 200)
	clockAt(t, carol, org, "in", nil, 200)
	settle(func() bool { return info.Counts["sent"] == 1 && info.Counts["no_id"] == 1 })
	got := received()
	if len(got) != 1 || got[0].token != "bo-token" || got[0].deviceSN != "SCPTALK01" || len(got[0].rows) != 1 || got[0].rows[0]["user_id"] != 90417.0 {
		t.Fatal("sent to BACKoffice", got)
	}

	info.Counts = nil
	admin.call("GET", base+"/attendance/backoffice", nil, &info)
	if info.Counts["sent"] != 1 || info.Counts["no_id"] != 1 {
		t.Fatal("status", info)
	}
	// Carol gets an id: her waiting clock-in goes; BACKoffice is down this time.
	setBO(carolID, "7", 204)
	fail = true
	info.Counts = nil
	admin.call("POST", base+"/attendance/backoffice/retry", nil, &info)
	settle(func() bool { return len(received()) >= 2 })
	info.Counts = nil
	admin.call("GET", base+"/attendance/backoffice", nil, &info)
	if info.Counts["pending"] != 1 {
		t.Fatal("kept for retry", info)
	}
	var log struct {
		Records []struct {
			UserID          string `json:"userId"`
			Backoffice      string `json:"backoffice"`
			BackofficeError string `json:"backofficeError"`
		} `json:"records"`
	}
	admin.call("GET", base+"/attendance/log", nil, &log)
	for _, r := range log.Records {
		if r.UserID == carolID && (r.Backoffice != "pending" || r.BackofficeError == "") {
			t.Fatal("log shows the problem", r)
		}
	}
	fail = false
	info.Counts = nil
	admin.call("POST", base+"/attendance/backoffice/retry", nil, &info)
	settle(func() bool { return info.Counts["sent"] == 2 })
	if info.Counts["sent"] != 2 || info.Counts["pending"] != 0 {
		t.Fatal("sent after retry", info)
	}
}

func TestApprovalsSwitchedOff(t *testing.T) {
	e := newEnv(t, func(c *config.Config) { c.ApprovalsOff = true })
	bob := e.register("Bob", "web")
	admin, org := setupOrg(e, bob)
	var info map[string]any
	e.call("", "GET", "/api/v1/server-info", nil, &info)
	if info["approvals"] != false {
		t.Fatal("server-info", info)
	}
	for _, p := range []string{"/api/v1/approvals", "/api/v1/orgs/" + org + "/approval-templates"} {
		if st := admin.call("GET", p, nil, nil); st != 404 {
			t.Fatal(p, st)
		}
	}
	settings(t, admin, org, map[string]any{}, 200)
	if st := bob.call("POST", "/api/v1/orgs/"+org+"/attendance/corrections", map[string]any{"date": "2026-11-17", "kind": "in", "time": "08:00", "reason": "ลืม"}, nil); st != 404 {
		t.Fatal("correction while approvals are off", st)
	}
	clockAt(t, bob, org, "in", nil, 200) // clocking itself still works
}

// A time fixed through an approved correction request goes to BACKoffice like
// one HRD adds; otherwise the two systems would disagree.
func TestBackofficeCorrection(t *testing.T) {
	fail := false
	bo, received := fakeBackoffice(t, &fail)
	defer bo.Close()
	e := newEnv(t, func(c *config.Config) {
		c.BackofficeURL, c.BackofficeToken, c.BackofficeDeviceSN = bo.URL, "bo-token", "SCPTALK01"
	})
	bob := e.register("Bob", "web")
	admin, org := setupOrg(e, bob)
	base := "/api/v1/orgs/" + org
	if _, err := e.app.Server.DB.Exec(context.Background(), `UPDATE org_members SET joined_at = ? WHERE org_id = ?`, time.Now().AddDate(0, 0, -10).UnixMilli(), org); err != nil {
		t.Fatal(err)
	}
	if st := admin.call("PATCH", base+"/members/"+bob.user["id"].(string), map[string]any{"backofficeId": "90417"}, nil); st != 204 {
		t.Fatal("set backoffice id", st)
	}
	yesterday := time.Now().In(bkk).AddDate(0, 0, -1).Format("2006-01-02")
	var corr map[string]any
	if st := bob.call("POST", base+"/attendance/corrections", map[string]any{"date": yesterday, "kind": "out", "time": "16:35", "reason": "ลืมสแกนออก"}, &corr); st != 201 {
		t.Fatal(st, corr)
	}
	decide(t, admin, corr["id"].(string), "approve", "", 200)
	for i := 0; i < 100 && len(received()) == 0; i++ {
		e.app.Server.ExpireOnce(t.Context())
		time.Sleep(50 * time.Millisecond)
	}
	got := received()
	if len(got) != 1 || len(got[0].rows) != 1 || got[0].rows[0]["user_id"] != 90417.0 || got[0].rows[0]["time_attendance"] != yesterday+" 16:35:00" {
		t.Fatal("correction sent to BACKoffice", got)
	}
}
