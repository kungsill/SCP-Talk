package app

import (
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"scptalk/server/internal/config"
)

// A ~100 m square around รพ.สีชมพู, as [lat, lng] pairs.
const areaLat, areaLng = 16.7970, 102.1872

func offLat(m float64) float64 { return m / 111320 }
func offLng(m float64) float64 { return m / (111320 * math.Cos(areaLat*math.Pi/180)) }

func areaSquare() [][2]float64 {
	dy, dx := offLat(50), offLng(50)
	return [][2]float64{{areaLat + dy, areaLng - dx}, {areaLat + dy, areaLng + dx}, {areaLat - dy, areaLng + dx}, {areaLat - dy, areaLng - dx}}
}

func at(eastM float64) map[string]any {
	return map[string]any{"lat": areaLat, "lng": areaLng + offLng(eastM), "accuracy": 10}
}

func TestAttendanceArea(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	d := e.register("Dan", "web")
	a, org := setupOrg(e, b, c, d)
	getSettings := func() map[string]any {
		var out map[string]any
		if st := a.call("GET", "/api/v1/orgs/"+org+"/attendance/settings", nil, &out); st != 200 {
			t.Fatal(st, out)
		}
		return out
	}

	t.Run("legacy circle still enforced", func(t *testing.T) {
		settings(t, a, org, map[string]any{"officeLat": areaLat, "officeLng": areaLng, "officeRadiusM": 100}, 200)
		if m := getSettings()["areaMode"]; m != "circle" {
			t.Fatal("legacy mode", m)
		}
		clockAt(t, b, org, "in", at(1000), 403)
	})

	sq := areaSquare()
	bow := [][2]float64{sq[0], sq[2], sq[1], sq[3]}
	for name, body := range map[string]map[string]any{
		"two points":         {"areaMode": "polygon", "areaPolygon": sq[:2], "areaMarginM": 20},
		"crossing":           {"areaMode": "polygon", "areaPolygon": bow, "areaMarginM": 20},
		"margin too large":   {"areaMode": "polygon", "areaPolygon": sq, "areaMarginM": 201},
		"circle w/o center":  {"areaMode": "circle", "officeRadiusM": 100},
		"unknown mode":       {"areaMode": "triangle"},
		"circle w/o radius":  {"areaMode": "circle", "officeLat": areaLat, "officeLng": areaLng, "officeRadiusM": 0},
		"polygon w/o points": {"areaMode": "polygon", "areaMarginM": 20},
	} {
		t.Run("rejects "+name, func(t *testing.T) { settings(t, a, org, body, 400) })
	}

	settings(t, a, org, map[string]any{"areaMode": "polygon", "areaPolygon": sq, "areaMarginM": 20}, 200)
	st := getSettings()
	if st["areaMode"] != "polygon" || len(st["areaPolygon"].([]any)) != 4 || st["areaMarginM"].(float64) != 20 {
		t.Fatal("saved polygon", st)
	}

	clockAt(t, b, org, "in", nil, 400)
	clockAt(t, b, org, "in", at(0), 200)
	out := clockAt(t, c, org, "in", at(100), 403) // 50 m beyond the east edge
	if msg, _ := out["error"].(map[string]any)["message"].(string); !strings.Contains(msg, "ห่างจากขอบประมาณ") {
		t.Fatal("message", out)
	}
	clockAt(t, c, org, "in", map[string]any{"lat": areaLat, "lng": areaLng + offLng(100), "accuracy": 5000}, 403)
	clockAt(t, c, org, "in", at(60), 200) // 10 m outside, within the margin

	settings(t, a, org, map[string]any{"areaMode": "none", "officeLat": areaLat, "officeLng": areaLng, "officeRadiusM": 100}, 200)
	clockAt(t, d, org, "in", nil, 200)
}

func TestMapTilesAllowedByCSP(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html>"), 0o644)
	e := newEnv(t, func(c *config.Config) { c.WebDir = dir })
	resp, err := http.Get(e.url + "/attendance")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	csp := resp.Header.Get("Content-Security-Policy")
	if !strings.Contains(csp, "img-src 'self' data: blob: https://server.arcgisonline.com") {
		t.Fatal(csp)
	}
}

// The phone web app is added to the home screen from this manifest.
func TestWebManifestServedAsManifest(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "index.html"), []byte("<!doctype html>"), 0o644)
	os.WriteFile(filepath.Join(dir, "manifest.webmanifest"), []byte(`{"name":"SCP Talk"}`), 0o644)
	e := newEnv(t, func(c *config.Config) { c.WebDir = dir })
	resp, err := http.Get(e.url + "/manifest.webmanifest")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if ct := resp.Header.Get("Content-Type"); resp.StatusCode != 200 || ct != "application/manifest+json" {
		t.Fatal(resp.StatusCode, ct)
	}
}

func TestClockOutOutsideWithReason(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	a, org := setupOrg(e, b)
	settings(t, a, org, map[string]any{"areaMode": "polygon", "areaPolygon": areaSquare(), "areaMarginM": 20}, 200)
	far := at(3000) // 3 km away

	// Clocking in outside: only with a reason, too.
	clockAt(t, b, org, "in", far, 403)
	clockAt(t, b, org, "in", map[string]any{"lat": far["lat"], "lng": far["lng"], "accuracy": 10, "outsideType": "community", "outsideReason": "เยี่ยมบ้านผู้ป่วยตั้งแต่เช้า"}, 200)
	out := clockAt(t, b, org, "out", far, 403)
	if out["error"].(map[string]any)["code"] != "outside_reason_required" {
		t.Fatal("asks for a reason", out)
	}
	bad := map[string]any{"lat": far["lat"], "lng": far["lng"], "accuracy": 10, "outsideType": "holiday", "outsideReason": "x"}
	clockAt(t, b, org, "out", bad, 403)
	noText := map[string]any{"lat": far["lat"], "lng": far["lng"], "accuracy": 10, "outsideType": "official", "outsideReason": "  "}
	clockAt(t, b, org, "out", noText, 403)
	good := map[string]any{"lat": far["lat"], "lng": far["lng"], "accuracy": 10, "outsideType": "official", "outsideReason": "ประชุมที่ สสจ."}
	clockAt(t, b, org, "out", good, 200)

	var log struct {
		Records []struct {
			Kind            string `json:"kind"`
			OutsideType     string `json:"outsideType"`
			OutsideLabel    string `json:"outsideLabel"`
			OutsideReason   string `json:"outsideReason"`
			OutsideDistance *int   `json:"outsideDistance"`
		} `json:"records"`
	}
	a.call("GET", "/api/v1/orgs/"+org+"/attendance/log", nil, &log)
	if first := log.Records[0]; first.Kind != "in" || first.OutsideType != "community" {
		t.Fatal("outside clock-in", first)
	}
	last := log.Records[len(log.Records)-1]
	if last.Kind != "out" || last.OutsideType != "official" || last.OutsideLabel == "" || last.OutsideReason != "ประชุมที่ สสจ." || last.OutsideDistance == nil || *last.OutsideDistance < 2000 {
		t.Fatal("HRD sees the outside clock-out", last)
	}
}
