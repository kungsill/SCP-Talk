package api

import (
	"testing"
	"time"
)

func TestOutOpensAt(t *testing.T) {
	off := false
	at := func(day, hm string) time.Time {
		v, err := time.ParseInLocation("2006-01-02 15:04", day+" "+hm, bangkok)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	base := func() *attendanceSettings {
		on := true
		return &attendanceSettings{WorkStart: "08:30", WorkEnd: "16:30", Workdays: []int{1, 2, 3, 4, 5}, EarlyOutLock: &on}
	}
	// 2026-11-27 is a Friday, 2026-11-28 a Saturday.
	cases := []struct {
		name   string
		st     func() *attendanceSettings
		t      time.Time
		locked bool
	}{
		{"before the end of a workday", base, at("2026-11-27", "10:00"), true},
		{"one minute before the end", base, at("2026-11-27", "16:29"), true},
		{"at the end", base, at("2026-11-27", "16:30"), false},
		{"after the end", base, at("2026-11-27", "20:30"), false},
		{"day off", base, at("2026-11-28", "10:00"), false},
		{"holiday", func() *attendanceSettings {
			st := base()
			st.Holidays = []holiday{{Date: "2026-11-27", Name: "หยุด"}}
			return st
		}, at("2026-11-27", "10:00"), false},
		{"switched off by HRD", func() *attendanceSettings {
			st := base()
			st.EarlyOutLock = &off
			return st
		}, at("2026-11-27", "10:00"), false},
	}
	for _, c := range cases {
		got, locked := c.st().outOpensAt(c.t)
		if locked != c.locked || (locked && got != "16:30") {
			t.Errorf("%s: got %q %v, want locked=%v", c.name, got, locked, c.locked)
		}
	}
}
