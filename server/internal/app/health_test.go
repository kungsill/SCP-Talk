package app

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The admins hear about unplanned stops (with how long), not about planned
// updates; a watchdog restart and late backups are reported too.
func TestHealthAlerts(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	admin, _ := setupOrg(e, bob)
	srv := e.app.Server
	// A server laid out like the hospital one: <root>\data\files and <root>\backups\db.
	root := t.TempDir()
	srv.Cfg.StorageDir = filepath.Join(root, "data", "files")
	if err := os.MkdirAll(srv.Cfg.StorageDir, 0o750); err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(root, "data")
	lastRun := func(ago time.Duration, planned string) {
		os.WriteFile(filepath.Join(state, "heartbeat"), []byte(strconv.FormatInt(time.Now().Add(-ago).UnixMilli(), 10)), 0o640)
		if planned != "" {
			os.WriteFile(filepath.Join(state, "planned-stop.txt"), []byte(planned), 0o640)
		}
		srv.CheckLastRun(t.Context())
	}
	alerts := func(c *client) []string {
		var out struct {
			Items []struct {
				Type, Title, Body string
			} `json:"items"`
		}
		c.call("GET", "/api/v1/notifications", nil, &out)
		var got []string
		for _, n := range out.Items {
			if n.Type == "system.alert" {
				got = append(got, n.Title+" | "+n.Body)
			}
		}
		return got
	}

	lastRun(0, "") // first ever run: nothing to say
	lastRun(10*time.Minute, "update")
	if got := alerts(admin); len(got) != 0 {
		t.Fatal("planned update alerted", got)
	}
	lastRun(10*time.Minute, "")
	got := alerts(admin)
	if len(got) != 1 || !strings.Contains(got[0], "หยุดทำงานโดยไม่ได้ตั้งใจ") || !strings.Contains(got[0], "10 นาที") {
		t.Fatal("unplanned stop", got)
	}
	if len(alerts(bob)) != 0 {
		t.Fatal("a member got a system alert")
	}
	lastRun(time.Minute, "watchdog")
	if got := alerts(admin); len(got) != 2 || !strings.Contains(got[0], "ค้าง") {
		t.Fatal("watchdog restart", got)
	}

	// Backups stopped three days ago.
	bdir := filepath.Join(root, "backups", "db")
	os.MkdirAll(bdir, 0o750)
	old := filepath.Join(bdir, "scptalk-2026-11-01-0230.db")
	os.WriteFile(old, []byte("x"), 0o640)
	three := time.Now().Add(-72 * time.Hour)
	os.Chtimes(old, three, three)
	srv.CheckResources(t.Context())
	srv.CheckResources(t.Context()) // once a day, not every hour
	if got := alerts(admin); len(got) != 3 || !strings.Contains(got[0], "ไม่ได้สำรองข้อมูล") {
		t.Fatal("late backup", got)
	}

	var h struct {
		DiskTotal  uint64 `json:"diskTotalBytes"`
		LastBackup *int64 `json:"lastBackupAt"`
		Events     []struct{ Kind string } `json:"events"`
	}
	if st := admin.call("GET", "/api/v1/admin/health", nil, &h); st != 200 || h.DiskTotal == 0 || h.LastBackup == nil || len(h.Events) < 4 {
		t.Fatal("health page", st, h)
	}
	if st := bob.call("GET", "/api/v1/admin/health", nil, nil); st != 403 {
		t.Fatal("member saw the health page", st)
	}
}
