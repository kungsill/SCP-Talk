package app

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"testing"
	"time"
)

func pngBytes(t *testing.T, c color.Color) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	for x := 0; x < 4; x++ {
		for y := 0; y < 4; y++ {
			img.Set(x, y, c)
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// raw sends a body with a content type and returns status and body bytes.
func (c *client) raw(method, path, ctype string, body []byte) (int, []byte, http.Header) {
	c.e.t.Helper()
	req, _ := http.NewRequest(method, c.e.url+path, bytes.NewReader(body))
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, data, resp.Header
}

func TestAvatar(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "web")
	outsider := e.register("Eve", "web")
	a, org := setupOrg(e, b)
	path := "/api/v1/users/" + a.id() + "/avatar"

	if st, _, _ := b.raw("GET", path, "", nil); st != 404 {
		t.Fatalf("no avatar yet: %d", st)
	}
	// Not an image: refused.
	if st, _, _ := a.raw("POST", "/api/v1/me/avatar", "image/png", []byte("<svg onload=alert(1)>")); st != 415 {
		t.Fatalf("non-image accepted: %d", st)
	}
	red := pngBytes(t, color.RGBA{255, 0, 0, 255})
	st, body, _ := a.raw("POST", "/api/v1/me/avatar", "image/png", red)
	if st != 200 || !bytes.Contains(body, []byte(`"avatarFileId":"`)) {
		t.Fatalf("upload: %d %s", st, body)
	}

	// A colleague sees it (and the member list says so); a stranger does not.
	st, got, h := b.raw("GET", path, "", nil)
	if st != 200 || !bytes.Equal(got, red) || h.Get("Content-Type") != "image/png" {
		t.Fatalf("colleague get: %d %q", st, h.Get("Content-Type"))
	}
	if st, _, _ := outsider.raw("GET", path, "", nil); st != 404 {
		t.Fatalf("stranger saw the photo: %d", st)
	}
	var members []map[string]any
	b.call("GET", "/api/v1/orgs/"+org+"/members", nil, &members)
	found := false
	for _, m := range members {
		if m["userId"] == a.id() && m["avatarFileId"] != nil && m["avatarFileId"] != "" {
			found = true
		}
	}
	if !found {
		t.Fatalf("member list lacks avatarFileId: %v", members)
	}

	// Chats carry the picture too: the peer's in the list, each member's in the room.
	var direct map[string]any
	a.call("POST", "/api/v1/conversations/direct", map[string]any{"userId": b.id()}, &direct)
	var convs []map[string]any
	b.call("GET", "/api/v1/conversations", nil, &convs)
	if len(convs) == 0 || convs[0]["peerAvatarFileId"] == nil || convs[0]["peerAvatarFileId"] == "" {
		t.Fatalf("chat list lacks the peer's picture: %v", convs)
	}
	var room map[string]any
	b.call("GET", "/api/v1/conversations/"+direct["id"].(string), nil, &room)
	pics := 0
	for _, m := range room["members"].([]any) {
		if p, _ := m.(map[string]any)["avatarFileId"].(string); p != "" {
			pics++
		}
	}
	if pics != 1 {
		t.Fatalf("room members should carry Ann's picture only: %v", room["members"])
	}

	// So do meeting participants.
	var mtg map[string]any
	start := time.Now().Add(time.Hour).UnixMilli()
	if st := a.call("POST", "/api/v1/meetings", map[string]any{"orgId": org, "title": "รูป", "startAt": start, "endAt": start + 3_600_000,
		"participantIds": []string{b.id()}}, &mtg); st != 201 {
		t.Fatalf("create meeting: %d", st)
	}
	b.call("GET", "/api/v1/meetings/"+mtg["id"].(string), nil, &mtg)
	pics = 0
	for _, p := range mtg["participants"].([]any) {
		if f, _ := p.(map[string]any)["avatarFileId"].(string); f != "" {
			pics++
		}
	}
	if pics != 1 {
		t.Fatalf("meeting participants should carry Ann's picture only: %v", mtg["participants"])
	}

	// Replacing serves the new picture; deleting removes it.
	blue := pngBytes(t, color.RGBA{0, 0, 255, 255})
	if st, _, _ := a.raw("POST", "/api/v1/me/avatar", "image/png", blue); st != 200 {
		t.Fatalf("replace: %d", st)
	}
	if _, got, _ := b.raw("GET", path, "", nil); !bytes.Equal(got, blue) {
		t.Fatal("old picture still served")
	}
	if st, _, _ := a.raw("DELETE", "/api/v1/me/avatar", "", nil); st != 200 {
		t.Fatalf("delete: %d", st)
	}
	if st, _, _ := b.raw("GET", path, "", nil); st != 404 {
		t.Fatalf("deleted avatar still served: %d", st)
	}
	// Too big is refused before it fills the disk.
	if st, _, _ := a.raw("POST", "/api/v1/me/avatar", "image/png", append(red, make([]byte, 11<<20)...)); st != 413 {
		t.Fatalf("oversized: %d", st)
	}
}
