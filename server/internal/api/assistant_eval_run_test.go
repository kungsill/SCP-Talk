package api

import (
	"testing"
	"time"
)

func TestEvalInWindow(t *testing.T) {
	at := func(hm string) time.Time {
		v, _ := time.ParseInLocation("2006-01-02 15:04", "2026-12-03 "+hm, bangkok)
		return v
	}
	cases := []struct {
		start, end, now string
		in              bool
	}{
		{"01:00", "05:00", "00:59", false}, {"01:00", "05:00", "01:00", true}, {"01:00", "05:00", "04:59", true},
		{"01:00", "05:00", "05:00", false}, {"01:00", "05:00", "23:30", false},
		{"23:00", "05:00", "23:30", true}, {"23:00", "05:00", "04:59", true}, {"23:00", "05:00", "12:00", false},
		{"08:00", "17:00", "12:00", true},
	}
	for _, c := range cases {
		if got := evalInWindow(at(c.now), c.start, c.end); got != c.in {
			t.Errorf("%s-%s at %s: %v, want %v", c.start, c.end, c.now, got, c.in)
		}
	}
	// A time given in another zone is read as Bangkok time.
	if !evalInWindow(at("02:00").UTC(), "01:00", "05:00") {
		t.Error("time zone")
	}
}

func TestEvalWindowStart(t *testing.T) {
	at := func(day, hm string) time.Time {
		v, _ := time.ParseInLocation("2006-01-02 15:04", day+" "+hm, bangkok)
		return v
	}
	if got := evalWindowStart(at("2026-12-03", "02:00"), "01:00"); !got.Equal(at("2026-12-03", "01:00")) {
		t.Error("same day", got)
	}
	if got := evalWindowStart(at("2026-12-03", "03:00"), "23:00"); !got.Equal(at("2026-12-02", "23:00")) {
		t.Error("window that began yesterday", got)
	}
}
