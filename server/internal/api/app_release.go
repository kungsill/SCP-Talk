package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// The Android app checks here for a newer build and downloads it; the
// release is published by tools/publish-android.ps1 into Cfg.AppDir.
type androidManifest struct {
	VersionCode int    `json:"versionCode"`
	VersionName string `json:"versionName"`
	File        string `json:"file"`
	SHA256      string `json:"sha256"`
	Notes       string `json:"notes"`
}

var errNoRelease = errf(404, "no_release", "ยังไม่มีรุ่นสำหรับดาวน์โหลด")

// release reads the manifest and returns it with the APK's path and size.
// The file name must be a bare name inside AppDir.
func (s *Server) release() (*androidManifest, string, int64, error) {
	if s.Cfg.AppDir == "" {
		return nil, "", 0, errNoRelease
	}
	b, err := os.ReadFile(filepath.Join(s.Cfg.AppDir, "android.json"))
	if err != nil {
		return nil, "", 0, errNoRelease
	}
	var m androidManifest
	if err := json.Unmarshal(b, &m); err != nil || m.VersionCode <= 0 {
		return nil, "", 0, errNoRelease
	}
	if m.File == "" || m.File == "." || m.File == ".." || strings.ContainsAny(m.File, `/\:`) {
		return nil, "", 0, errNoRelease
	}
	path := filepath.Join(s.Cfg.AppDir, m.File)
	fi, err := os.Stat(path)
	if err != nil || !fi.Mode().IsRegular() {
		return nil, "", 0, errNoRelease
	}
	return &m, path, fi.Size(), nil
}

func (s *Server) androidRelease(w http.ResponseWriter, r *http.Request) error {
	m, _, size, err := s.release()
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{
		"versionCode": m.VersionCode, "versionName": m.VersionName, "sha256": strings.ToLower(m.SHA256),
		"size": size, "notes": m.Notes, "url": "/api/v1/app/android/apk",
	})
	return nil
}

func (s *Server) androidAPK(w http.ResponseWriter, r *http.Request) error {
	_, path, _, err := s.release()
	if err != nil {
		return err
	}
	f, err := os.Open(path)
	if err != nil {
		return errNoRelease
	}
	defer f.Close()
	fi, _ := f.Stat()
	w.Header().Set("Content-Type", "application/vnd.android.package-archive")
	w.Header().Set("Content-Disposition", `attachment; filename="scp-talk.apk"`)
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, "", fi.ModTime(), f)
	return nil
}
