package api

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Health watch: tells the organization admins when the system was down
// without a planned stop (power cut, PC restart, crash, or hung and restarted
// by the watchdog), when the disk is nearly full and when backups stopped.
//
// Files next to the storage folder (data\ on the hospital server):
//   heartbeat         written every 30 s while the server runs
//   planned-stop.txt  written by update.ps1 / restart.ps1 ("update", "restart")
//                     or watchdog.ps1 ("watchdog") just before they stop it

const (
	heartbeatEvery  = 30 * time.Second
	downAlertAfter  = 2 * time.Minute
	diskLowBytes    = 10 << 30 // 10 GB
	diskLowPercent  = 10
	backupLateAfter = 36 * time.Hour
	realertAfter    = 24 * time.Hour
)

func (s *Server) stateDir() string { return filepath.Dir(s.Cfg.StorageDir) }

// RunHealth runs for the life of the server.
func (s *Server) RunHealth(ctx context.Context) {
	s.started = time.Now()
	s.CheckLastRun(ctx)
	t := time.NewTicker(heartbeatEvery)
	defer t.Stop()
	for i := 0; ; i++ {
		s.beat()
		if i%120 == 0 { // hourly
			s.CheckResources(ctx)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *Server) beat() {
	p := filepath.Join(s.stateDir(), "heartbeat")
	_ = os.WriteFile(p+".tmp", []byte(strconv.FormatInt(time.Now().UnixMilli(), 10)), 0o640)
	_ = os.Rename(p+".tmp", p)
}

// CheckLastRun looks at how the previous run ended (called once at start).
func (s *Server) CheckLastRun(ctx context.Context) {
	dir := s.stateDir()
	reason := ""
	if fi, err := os.Stat(filepath.Join(dir, "planned-stop.txt")); err == nil {
		b, _ := os.ReadFile(filepath.Join(dir, "planned-stop.txt"))
		if time.Since(fi.ModTime()) < 2*time.Hour { // an old note does not excuse a later crash
			reason = strings.TrimSpace(string(b))
		}
		_ = os.Remove(filepath.Join(dir, "planned-stop.txt"))
	}
	b, err := os.ReadFile(filepath.Join(dir, "heartbeat"))
	if err != nil {
		return // first run
	}
	ms, err := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
	if err != nil {
		return
	}
	last := time.UnixMilli(ms)
	down := time.Since(last)
	span := fmt.Sprintf("ตั้งแต่ประมาณ %s ถึง %s (%s)", clock(last), clock(time.Now()), minutesText(down))
	switch {
	case reason == "watchdog":
		s.alert(ctx, "down", "ระบบค้างและเริ่มใหม่อัตโนมัติ", "SCP Talk ไม่ตอบสนอง ตัวเฝ้าระบบจึงเปิดใหม่ให้ "+span+" ตอนนี้ใช้งานได้ตามปกติ", true)
	case reason != "":
		s.event(ctx, "planned", "หยุดตามแผน ("+reason+") "+span)
	case down >= downAlertAfter:
		s.alert(ctx, "down", "ระบบหยุดทำงานโดยไม่ได้ตั้งใจ", "SCP Talk หยุดทำงาน "+span+" อาจเกิดจากไฟดับ เครื่องรีสตาร์ท หรือโปรแกรมขัดข้อง ตอนนี้กลับมาใช้งานได้แล้ว", true)
	}
}

// CheckResources warns about a nearly full disk and late backups.
func (s *Server) CheckResources(ctx context.Context) {
	if free, total, err := diskSpace(s.Cfg.StorageDir); err == nil && total > 0 {
		pct := int(free * 100 / total)
		if free < diskLowBytes || pct < diskLowPercent {
			s.alert(ctx, "disk", "พื้นที่ดิสก์ใกล้เต็ม",
				fmt.Sprintf("ดิสก์ที่เก็บไฟล์ของ SCP Talk เหลือ %.1f GB (%d%%) ถ้าเต็ม จะส่งรูปและไฟล์ไม่ได้ ควรลบไฟล์ที่ไม่ใช้ หรือย้ายที่เก็บไฟล์ไปดิสก์ใหญ่ขึ้น", float64(free)/(1<<30), pct), false)
		}
	}
	if last, ok := s.lastBackup(); ok && !last.IsZero() && time.Since(last) > backupLateAfter {
		s.alert(ctx, "backup", "ไม่ได้สำรองข้อมูล",
			fmt.Sprintf("สำรองข้อมูลครั้งล่าสุดเมื่อ %s (%s ที่แล้ว) ตรวจงาน \"SCP Talk Backup\" ใน Task Scheduler และ logs\\backup.log", last.Format("02/01/2006 15:04"), minutesText(time.Since(last))), false)
	} else if ok && last.IsZero() && time.Since(s.started) > backupLateAfter {
		s.alert(ctx, "backup", "ยังไม่มีการสำรองข้อมูล", "ยังไม่พบไฟล์สำรองข้อมูลใน backups\\db ตรวจงาน \"SCP Talk Backup\" ใน Task Scheduler", false)
	}
}

// lastBackup is the newest database backup on the hospital server
// (backups\db next to data\); ok is false when there is no such folder.
func (s *Server) lastBackup() (time.Time, bool) {
	dir := filepath.Join(filepath.Dir(s.stateDir()), "backups", "db")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return time.Time{}, false
	}
	var newest time.Time
	for _, e := range entries {
		if !strings.HasPrefix(e.Name(), "scptalk-") || !strings.HasSuffix(e.Name(), ".db") {
			continue
		}
		if fi, err := e.Info(); err == nil && fi.ModTime().After(newest) {
			newest = fi.ModTime()
		}
	}
	return newest, true
}

// alert tells the admins (once a day per kind unless always) and keeps a record.
func (s *Server) alert(ctx context.Context, kind, title, body string, always bool) {
	s.event(ctx, kind, title+": "+body)
	s.alertMu.Lock()
	if s.alertSent == nil {
		s.alertSent = map[string]time.Time{}
	}
	if last, ok := s.alertSent[kind]; ok && !always && time.Since(last) < realertAfter {
		s.alertMu.Unlock()
		return
	}
	s.alertSent[kind] = time.Now()
	s.alertMu.Unlock()
	users, err := queryStrings(ctx, s.DB, `SELECT DISTINCT user_id FROM org_members WHERE status = 'active' AND role IN ('owner','admin')
		UNION SELECT id FROM users WHERE is_superadmin = TRUE`)
	if err != nil {
		s.Log.Warn("health alert recipients", "err", err)
		return
	}
	s.Log.Warn("health alert", "kind", kind, "title", title)
	s.notify(ctx, users, "system.alert", "⚠️ "+title, body, map[string]string{"kind": kind})
}

func (s *Server) event(ctx context.Context, kind, detail string) {
	if _, err := s.DB.Exec(ctx, `INSERT INTO system_events (id, kind, detail, created_at) VALUES (?, ?, ?, ?)`, newID(), kind, detail, now()); err != nil {
		s.Log.Warn("system event", "err", err)
	}
}

func clock(t time.Time) string { return t.Format("02/01 15:04") }

func minutesText(d time.Duration) string {
	m := int(d.Round(time.Minute).Minutes())
	switch {
	case m < 1:
		return "ไม่ถึง 1 นาที"
	case m < 60:
		return fmt.Sprintf("%d นาที", m)
	case m < 48*60:
		return fmt.Sprintf("%d ชั่วโมง %d นาที", m/60, m%60)
	}
	return fmt.Sprintf("%d วัน", m/(24*60))
}

// ---------- GET /api/v1/admin/health (org admins and superadmins) ----------

type healthDTO struct {
	UptimeSeconds int64            `json:"uptimeSeconds"`
	DiskFree      uint64           `json:"diskFreeBytes"`
	DiskTotal     uint64           `json:"diskTotalBytes"`
	FilesBytes    int64            `json:"filesBytes"`
	LastBackup    *int64           `json:"lastBackupAt"`
	Online        int              `json:"online"`
	Events        []systemEventDTO `json:"events"`
}

type systemEventDTO struct {
	Kind      string `json:"kind"`
	Detail    string `json:"detail"`
	CreatedAt int64  `json:"createdAt"`
}

func (s *Server) isSomeAdmin(ctx context.Context, uid string) bool {
	var n int
	err := s.DB.QueryRow(ctx, `SELECT (SELECT COUNT(*) FROM org_members WHERE user_id = ? AND status = 'active' AND role IN ('owner','admin'))
		+ (SELECT COUNT(*) FROM users WHERE id = ? AND is_superadmin = TRUE)`, uid, uid).Scan(&n)
	return err == nil && n > 0
}

func (s *Server) getHealth(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if !s.isSomeAdmin(ctx, userID(r)) {
		return errForbidden
	}
	h := healthDTO{Events: []systemEventDTO{}}
	if !s.started.IsZero() {
		h.UptimeSeconds = int64(time.Since(s.started).Seconds())
	}
	h.DiskFree, h.DiskTotal, _ = diskSpace(s.Cfg.StorageDir)
	_ = s.DB.QueryRow(ctx, `SELECT COALESCE(SUM(size), 0) FROM files WHERE deleted_at IS NULL`).Scan(&h.FilesBytes)
	if last, ok := s.lastBackup(); ok && !last.IsZero() {
		ms := last.UnixMilli()
		h.LastBackup = &ms
	}
	if s.Hub != nil {
		h.Online = s.Hub.OnlineCount()
	}
	rows, err := s.DB.Query(ctx, `SELECT kind, detail, created_at FROM system_events ORDER BY created_at DESC LIMIT 20`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var e systemEventDTO
		if err := rows.Scan(&e.Kind, &e.Detail, &e.CreatedAt); err != nil {
			return err
		}
		h.Events = append(h.Events, e)
	}
	sort.SliceStable(h.Events, func(i, j int) bool { return h.Events[i].CreatedAt > h.Events[j].CreatedAt })
	writeJSON(w, 200, h)
	return nil
}
