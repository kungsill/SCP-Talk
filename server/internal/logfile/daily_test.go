package logfile

import (
	"compress/gzip"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	for i := 0; i < 200; i++ {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timed out")
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

// A new file each day; older days compressed; files past a year deleted.
func TestDaily(t *testing.T) {
	dir := t.TempDir()
	day := time.Date(2026, 11, 19, 23, 59, 0, 0, time.Local)
	// Leftovers: a day long ago, a week ago (plain), and the day before yesterday.
	old := filepath.Join(dir, "server-2025-11-01.log.gz")
	week := filepath.Join(dir, "server-2026-11-12.log")
	os.WriteFile(old, []byte("x"), 0o640)
	os.WriteFile(week, []byte(`{"msg":"a week ago"}`+"\n"), 0o640)
	os.WriteFile(filepath.Join(dir, "unrelated.txt"), []byte("keep"), 0o640)

	d := &Daily{dir: dir, keepDays: 365, now: func() time.Time { return day }}
	d.mu.Lock()
	if err := d.rollLocked(); err != nil {
		t.Fatal(err)
	}
	d.mu.Unlock()
	if _, err := d.Write([]byte("before midnight\n")); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return !exists(old) && exists(week+".gz") && !exists(week) })
	day = day.Add(2 * time.Minute) // past midnight
	d.Write([]byte("after midnight\n"))
	d.Close()

	b, _ := os.ReadFile(filepath.Join(dir, "server-2026-11-19.log"))
	if string(b) != "before midnight\n" {
		t.Fatalf("19th: %q", b)
	}
	b, _ = os.ReadFile(filepath.Join(dir, "server-2026-11-20.log"))
	if string(b) != "after midnight\n" {
		t.Fatalf("20th: %q", b)
	}
	f, _ := os.Open(week + ".gz")
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	plain, _ := io.ReadAll(zr)
	f.Close()
	if !strings.Contains(string(plain), "a week ago") {
		t.Fatalf("compressed day lost: %q", plain)
	}
	if !exists(filepath.Join(dir, "unrelated.txt")) {
		t.Fatal("deleted a file that is not a log")
	}
}
