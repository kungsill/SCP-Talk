package app

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
)

func jpegBytes(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 32, 32))
	for x := 0; x < 32; x++ {
		for y := 0; y < 32; y++ {
			img.Set(x, y, color.RGBA{200, 80, 120, 255})
		}
	}
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func uploadPhoto(t *testing.T, c *client, org string, data []byte, want int) string {
	t.Helper()
	st, body, _ := c.raw("POST", "/api/v1/orgs/"+org+"/attendance/photo", "image/jpeg", data)
	if st != want {
		t.Fatalf("upload photo %d %s", st, body)
	}
	var out struct {
		PhotoID string `json:"photoId"`
	}
	_ = json.Unmarshal(body, &out)
	return out.PhotoID
}

func TestAttendancePhoto(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	c := e.register("Carol", "web")
	a, org := setupOrg(e, b, c)
	settings(t, a, org, map[string]any{"photoRequired": true}, 200)

	var st map[string]any
	if a.call("GET", "/api/v1/orgs/"+org+"/attendance/settings", nil, &st); st["photoRequired"] != true {
		t.Fatal("photoRequired not saved", st)
	}

	// Required: no photo is refused, and there is no way around it.
	clockAt(t, b, org, "in", nil, 400)
	clockAt(t, b, org, "in", map[string]any{"noPhotoReason": "ไม่มีกล้อง"}, 400)
	// Only JPEG pictures are taken.
	uploadPhoto(t, b, org, pngBytes(t, color.White), 415)
	// Someone else's picture cannot be used.
	carols := uploadPhoto(t, c, org, jpegBytes(t), 201)
	clockAt(t, b, org, "in", map[string]any{"photoId": carols}, 400)

	bobs := uploadPhoto(t, b, org, jpegBytes(t), 201)
	clockAt(t, b, org, "in", map[string]any{"photoId": bobs}, 200)
	// The same picture cannot be used twice.
	clockAt(t, b, org, "out", map[string]any{"photoId": bobs}, 400)
	// Photos switched off: clocking without one works and shows as "none".
	settings(t, a, org, map[string]any{"photoRequired": false}, 200)
	clockAt(t, b, org, "out", nil, 200)

	var log struct {
		Records []struct {
			ID              string `json:"id"`
			UserID          string `json:"userId"`
			Kind            string `json:"kind"`
			Photo           string `json:"photo"`
			PhotoSkipReason string `json:"photoSkipReason"`
		} `json:"records"`
	}
	if s := b.call("GET", "/api/v1/orgs/"+org+"/attendance/log", nil, &log); s != 403 {
		t.Fatal("members must not read the log", s)
	}
	if s := a.call("GET", "/api/v1/orgs/"+org+"/attendance/log", nil, &log); s != 200 || len(log.Records) != 2 {
		t.Fatal("log", s, log)
	}
	in, out := log.Records[0], log.Records[1]
	if in.Kind != "in" || in.Photo != "ok" || out.Photo != "none" {
		t.Fatal("log entries", log.Records)
	}

	photo := "/api/v1/orgs/" + org + "/attendance/records/" + in.ID + "/photo"
	for name, who := range map[string]*client{"owner of the record": b, "admin": a} {
		if s, body, h := who.raw("GET", photo, "", nil); s != 200 || h.Get("Content-Type") != "image/jpeg" || len(body) == 0 {
			t.Fatal(name, "cannot see the photo", s)
		}
	}
	if s, _, _ := c.raw("GET", photo, "", nil); s != 404 {
		t.Fatal("a colleague must not see the photo", s)
	}
	if s, _, _ := c.raw("GET", "/api/v1/files/"+bobs, "", nil); s != 404 {
		t.Fatal("files API must not hand the photo to a colleague", s)
	}
}
