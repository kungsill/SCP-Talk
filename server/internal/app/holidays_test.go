package app

import (
	"testing"
	"time"
)

// Holidays: a late clock-in on a holiday is not "late", a holiday is not
// "absent", and saving settings without the list keeps it.
func TestAttendanceHolidays(t *testing.T) {
	e := newEnv(t)
	bob := e.register("Bob", "web")
	admin, org := setupOrg(e, bob)
	base := "/api/v1/orgs/" + org + "/attendance"
	bkk := time.FixedZone("ICT", 7*3600)
	now := time.Now().In(bkk)
	today := now.Format("2006-01-02")
	var st map[string]any
	admin.call("GET", base+"/settings", nil, &st)
	if hs, _ := st["holidays"].([]any); hs == nil || len(hs) != 0 {
		t.Fatal("holidays should start empty", st["holidays"])
	}
	// Work starts at midnight, every day: clocking in now is always late...
	st["workStart"], st["workEnd"], st["graceMinutes"], st["workdays"] = "00:00", "23:59", 0, []int{1, 2, 3, 4, 5, 6, 7}
	// ...but today is a holiday.
	st["holidays"] = []map[string]string{{"date": today, "name": "วันพ่อแห่งชาติ"}}
	if code := admin.call("PUT", base+"/settings", st, &st); code != 200 || len(st["holidays"].([]any)) != 1 {
		t.Fatal("save", code, st["holidays"])
	}
	if code := bob.call("POST", base+"/clock", map[string]any{"kind": "in"}, nil); code != 201 && code != 200 {
		t.Fatal("clock", code)
	}
	var days []map[string]any
	bob.call("GET", base+"/me?month="+now.Format("2006-01"), nil, &days)
	for _, d := range days {
		if d["date"] == today && (d["status"] == "late" || d["lateMinutes"].(float64) != 0) {
			t.Fatal("late on a holiday", d)
		}
	}
	// Saving without the list keeps it; a bad date is refused.
	delete(st, "holidays")
	admin.call("PUT", base+"/settings", st, &st)
	if len(st["holidays"].([]any)) != 1 {
		t.Fatal("holidays lost by a save without them", st["holidays"])
	}
	st["holidays"] = []map[string]string{{"date": "2026-13-01"}}
	if code := admin.call("PUT", base+"/settings", st, nil); code != 400 {
		t.Fatal("bad date accepted", code)
	}
	if code := bob.call("PUT", base+"/settings", st, nil); code != 403 {
		t.Fatal("member changed settings", code)
	}
}
