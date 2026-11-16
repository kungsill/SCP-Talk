package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"scptalk/server/internal/config"
)

func TestAndroidRelease(t *testing.T) {
	dir := t.TempDir()
	e := newEnv(t, func(c *config.Config) { c.AppDir = dir })
	get := func(path string) (*http.Response, []byte) {
		resp, err := http.Get(e.url + path)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp, b
	}
	manifest := func(m map[string]any) {
		b, _ := json.Marshal(m)
		if err := os.WriteFile(filepath.Join(dir, "android.json"), b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	expect404 := func(name string) {
		t.Helper()
		for _, p := range []string{"/api/v1/app/android", "/api/v1/app/android/apk"} {
			if resp, b := get(p); resp.StatusCode != 404 || (p == "/api/v1/app/android" && !bytes.Contains(b, []byte("no_release"))) {
				t.Fatalf("%s %s: %d %s", name, p, resp.StatusCode, b)
			}
		}
	}

	expect404("no manifest")

	apk := []byte("PK\x03\x04 fake apk bytes")
	sum := sha256.Sum256(apk)
	os.WriteFile(filepath.Join(dir, "scp-talk.apk"), apk, 0o644)
	manifest(map[string]any{"versionCode": 37, "versionName": "1.0.0", "file": "scp-talk.apk", "sha256": hex.EncodeToString(sum[:]), "notes": "สแกนหน้า"})

	resp, b := get("/api/v1/app/android")
	if resp.StatusCode != 200 {
		t.Fatal(resp.StatusCode, string(b))
	}
	var rel map[string]any
	json.Unmarshal(b, &rel)
	if rel["versionCode"].(float64) != 37 || rel["versionName"] != "1.0.0" || rel["sha256"] != hex.EncodeToString(sum[:]) ||
		rel["size"].(float64) != float64(len(apk)) || rel["notes"] != "สแกนหน้า" || rel["url"] != "/api/v1/app/android/apk" {
		t.Fatal("release", rel)
	}
	if _, ok := rel["file"]; ok {
		t.Fatal("file name leaked", rel)
	}

	resp, b = get("/api/v1/app/android/apk")
	if resp.StatusCode != 200 || !bytes.Equal(b, apk) || resp.Header.Get("Content-Type") != "application/vnd.android.package-archive" {
		t.Fatal("apk", resp.StatusCode, resp.Header.Get("Content-Type"), len(b))
	}

	os.WriteFile(filepath.Join(filepath.Dir(dir), "outside.apk"), apk, 0o644)
	for _, bad := range []string{"../outside.apk", "sub/scp-talk.apk", `sub\scp-talk.apk`, ".."} {
		manifest(map[string]any{"versionCode": 37, "versionName": "1.0.0", "file": bad, "sha256": "00"})
		expect404("file " + bad)
	}

	manifest(map[string]any{"versionCode": 37, "versionName": "1.0.0", "file": "missing.apk", "sha256": "00"})
	expect404("missing apk")
}
