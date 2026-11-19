// Package logfile writes the server log as one file per day
// (server-2026-11-19.log), compresses the days before yesterday
// (server-2026-11-17.log.gz) and deletes files older than the keeping period.
// The hospital keeps a year; the Computer Crime Act asks for at least 90 days.
package logfile

import (
	"compress/gzip"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const prefix = "server-"

// Daily is an io.Writer that starts a new file at local midnight.
type Daily struct {
	dir      string
	keepDays int
	now      func() time.Time

	mu   sync.Mutex
	day  string
	file *os.File
}

// Open starts writing in dir, keeping keepDays days of files.
func Open(dir string, keepDays int) (*Daily, error) {
	if keepDays < 1 {
		keepDays = 365
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, err
	}
	d := &Daily{dir: dir, keepDays: keepDays, now: time.Now}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.rollLocked(); err != nil {
		return nil, err
	}
	return d, nil
}

func (d *Daily) Write(p []byte) (int, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.now().Format("2006-01-02") != d.day {
		if err := d.rollLocked(); err != nil {
			return 0, err
		}
	}
	return d.file.Write(p)
}

// Close closes today's file.
func (d *Daily) Close() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.file == nil {
		return nil
	}
	err := d.file.Close()
	d.file = nil
	return err
}

func (d *Daily) rollLocked() error {
	day := d.now().Format("2006-01-02")
	f, err := os.OpenFile(filepath.Join(d.dir, prefix+day+".log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	if d.file != nil {
		_ = d.file.Close()
	}
	d.file, d.day = f, day
	go d.tidy(day)
	return nil
}

// tidy compresses finished days (keeping yesterday plain for easy reading)
// and deletes files past the keeping period.
func (d *Daily) tidy(today string) {
	t, err := time.ParseInLocation("2006-01-02", today, time.Local)
	if err != nil {
		return
	}
	cutoff := t.AddDate(0, 0, -d.keepDays).Format("2006-01-02")
	yesterday := t.AddDate(0, 0, -1).Format("2006-01-02")
	entries, err := os.ReadDir(d.dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		name := e.Name()
		if !strings.HasPrefix(name, prefix) {
			continue
		}
		day := strings.TrimSuffix(strings.TrimSuffix(strings.TrimPrefix(name, prefix), ".gz"), ".log")
		if _, err := time.Parse("2006-01-02", day); err != nil {
			continue
		}
		full := filepath.Join(d.dir, name)
		switch {
		case day < cutoff:
			_ = os.Remove(full)
		case strings.HasSuffix(name, ".log") && day < yesterday:
			_ = compress(full)
		}
	}
}

func compress(path string) error {
	in, err := os.Open(path)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := path + ".gz.tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	zw := gzip.NewWriter(out)
	zw.Name = filepath.Base(path)
	if _, err := io.Copy(zw, in); err != nil {
		zw.Close()
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := zw.Close(); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	in.Close()
	if err := os.Rename(tmp, path+".gz"); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Remove(path)
}

// Files lists the log files, newest first (for tools and tests).
func Files(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), prefix) {
			out = append(out, e.Name())
		}
	}
	sort.Sort(sort.Reverse(sort.StringSlice(out)))
	return out, nil
}

// String describes the writer.
func (d *Daily) String() string { return fmt.Sprintf("daily log in %s (keep %d days)", d.dir, d.keepDays) }
