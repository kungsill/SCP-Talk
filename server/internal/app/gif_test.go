package app

import (
	"bytes"
	"encoding/json"
	"image/color"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"scptalk/server/internal/config"
)

// tinyGIF is a valid 1x1 GIF.
var tinyGIF = []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")

func stickerUpload(e *env, c *client, org, pack, label, name string, data []byte) (int, map[string]any) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	mw.WriteField("pack", pack)
	mw.WriteField("label", label)
	fw, _ := mw.CreateFormFile("file", name)
	fw.Write(data)
	mw.Close()
	req, _ := http.NewRequest("POST", e.url+"/api/v1/orgs/"+org+"/stickers", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

// Admins add the hospital's own stickers (PNG, GIF or WebP); everyone in the
// organization can pick and see them; removing one keeps old messages readable.
func TestOrgStickers(t *testing.T) {
	e := newEnv(t)
	b := e.register("Bob", "android")
	outsider := e.register("Eve", "web")
	a, org := setupOrg(e, b)
	conv := openDM(e, a, b)

	st, s1 := stickerUpload(e, a, org, "มาสคอต รพ.", "สู้ๆ", "fight.gif", tinyGIF)
	if st != 201 || s1["pack"] != "มาสคอต รพ." || s1["label"] != "สู้ๆ" {
		t.Fatalf("upload %d %v", st, s1)
	}
	if st, _ := stickerUpload(e, a, org, "มาสคอต รพ.", "", "hi.png", pngBytes(t, color.RGBA{R: 255, A: 255})); st != 201 {
		t.Fatalf("png %d", st)
	}
	if st, _ := stickerUpload(e, b, org, "ของฉัน", "x", "x.png", pngBytes(t, color.RGBA{R: 255, A: 255})); st != 403 {
		t.Fatalf("member uploaded a sticker: %d", st)
	}
	if st, _ := stickerUpload(e, a, org, "x", "x", "doc.pdf", []byte("%PDF-1.4")); st != 415 {
		t.Fatalf("pdf accepted as a sticker: %d", st)
	}
	if st, _ := stickerUpload(e, a, org, "x", "x", "big.gif", append(append([]byte{}, tinyGIF...), make([]byte, 3<<20)...)); st != 413 {
		t.Fatalf("huge sticker accepted: %d", st)
	}
	if st, _ := stickerUpload(e, a, org, "", "x", "x.gif", tinyGIF); st != 400 {
		t.Fatalf("sticker without a pack name: %d", st)
	}

	var list []map[string]any
	if st := b.call("GET", "/api/v1/orgs/"+org+"/stickers", nil, &list); st != 200 || len(list) != 2 {
		t.Fatalf("list %d %v", st, list)
	}
	if st := outsider.call("GET", "/api/v1/orgs/"+org+"/stickers", nil, nil); st != 404 {
		t.Fatalf("outsider listed: %d", st)
	}
	id := s1["id"].(string)
	status, body, h := b.raw("GET", "/api/v1/stickers/"+id, "", nil)
	if status != 200 || !bytes.Equal(body, tinyGIF) || h.Get("Content-Type") != "image/gif" {
		t.Fatalf("image %d %q %v", status, body, h)
	}
	if status, _, _ := outsider.raw("GET", "/api/v1/stickers/"+id, "", nil); status != 404 {
		t.Fatalf("outsider saw the sticker: %d", status)
	}

	var m map[string]any
	if st := b.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "sticker", "body": "org/" + id}, &m); st != 201 || m["body"] != "org/"+id {
		t.Fatalf("send org sticker %d %v", st, m)
	}
	if st := b.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "sticker", "body": "org/00000000-0000-0000-0000-000000000000"}, nil); st != 400 {
		t.Fatalf("unknown org sticker accepted: %d", st)
	}

	if st := b.call("DELETE", "/api/v1/orgs/"+org+"/stickers/"+id, nil, nil); st != 403 {
		t.Fatalf("member deleted: %d", st)
	}
	if st := a.call("DELETE", "/api/v1/orgs/"+org+"/stickers/"+id, nil, nil); st != 204 {
		t.Fatalf("delete %d", st)
	}
	b.call("GET", "/api/v1/orgs/"+org+"/stickers", nil, &list)
	if len(list) != 1 {
		t.Fatalf("deleted sticker still listed: %v", list)
	}
	if status, _, _ := b.raw("GET", "/api/v1/stickers/"+id, "", nil); status != 200 {
		t.Fatalf("old message lost its sticker: %d", status)
	}
	if st := b.call("POST", "/api/v1/conversations/"+conv+"/messages", map[string]any{"clientMsgId": randHex(8), "type": "sticker", "body": "org/" + id}, nil); st != 400 {
		t.Fatalf("deleted sticker sent: %d", st)
	}
}

// fakeGiphy stands in for api.giphy.com and its media CDN.
func fakeGiphy(t *testing.T, calls *atomic.Int32, gotQuery *atomic.Value) *httptest.Server {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/media/"):
			w.Header().Set("Content-Type", "image/gif")
			w.Write(tinyGIF)
			return
		case r.URL.Query().Get("api_key") != "test-key":
			http.Error(w, "bad key", 401)
			return
		}
		calls.Add(1)
		gotQuery.Store(r.URL.RawQuery)
		item := func(id string) map[string]any {
			return map[string]any{"id": id, "title": "cat " + id, "images": map[string]any{
				"fixed_width": map[string]any{"url": srv.URL + "/media/" + id + "-p.gif", "width": "200", "height": "150"},
				"downsized":   map[string]any{"url": srv.URL + "/media/" + id + ".gif"},
			}}
		}
		switch r.URL.Path {
		case "/v1/gifs/search", "/v1/gifs/trending":
			json.NewEncoder(w).Encode(map[string]any{"data": []any{item("Abc123"), item("Def456"),
				// A result pointing anywhere else is dropped, never fetched.
				map[string]any{"id": "Evil1", "title": "x", "images": map[string]any{"fixed_width": map[string]any{"url": "http://169.254.169.254/latest"}, "downsized": map[string]any{"url": "http://169.254.169.254/x"}}},
			}, "pagination": map[string]any{"total_count": 50, "count": 3, "offset": 0}})
		case "/v1/gifs/Zzz999":
			json.NewEncoder(w).Encode(map[string]any{"data": item("Zzz999")})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestGiphySearchAndSend(t *testing.T) {
	var calls atomic.Int32
	var gotQuery atomic.Value
	giphy := fakeGiphy(t, &calls, &gotQuery)
	e := newEnv(t, func(c *config.Config) { c.GiphyKey = "test-key"; c.GiphyAPI = giphy.URL })
	b := e.register("Bob", "android")
	outsider := e.register("Eve", "web")
	a, org := setupOrg(e, b)
	conv := openDM(e, a, b)

	var info map[string]any
	a.call("GET", "/api/v1/server-info", nil, &info)
	if info["gifSearch"] != true {
		t.Fatalf("server-info %v", info)
	}
	type result struct {
		Gifs []struct {
			ID     string `json:"id"`
			Title  string `json:"title"`
			Width  int    `json:"width"`
			Height int    `json:"height"`
		} `json:"gifs"`
		Next *int `json:"next"`
	}
	var res result
	if st := a.call("GET", "/api/v1/gifs?q=แมว", nil, &res); st != 200 || len(res.Gifs) != 2 || res.Gifs[0].ID != "Abc123" || res.Gifs[0].Width != 200 {
		t.Fatalf("search %d %+v", st, res)
	}
	q := gotQuery.Load().(string)
	if !strings.Contains(q, "rating=g") || !strings.Contains(q, "q=%E0%B9%81%E0%B8%A1%E0%B8%A7") {
		t.Fatalf("query sent to GIPHY: %s", q)
	}
	// The same search again comes from the cache: the free key allows ~100 calls an hour.
	before := calls.Load()
	a.call("GET", "/api/v1/gifs?q=แมว", nil, &res)
	b.call("GET", "/api/v1/gifs?q=แมว", nil, &res)
	if calls.Load() != before {
		t.Fatalf("repeat search hit GIPHY again")
	}
	if st := a.call("GET", "/api/v1/gifs", nil, &res); st != 200 || len(res.Gifs) != 2 {
		t.Fatalf("trending %d %+v", st, res)
	}
	status, body, h := a.raw("GET", "/api/v1/gifs/Abc123/preview", "", nil)
	if status != 200 || !bytes.Equal(body, tinyGIF) || h.Get("Content-Type") != "image/gif" {
		t.Fatalf("preview %d %v", status, h)
	}
	if status, _, _ := a.raw("GET", "/api/v1/gifs/Evil1/preview", "", nil); status != 404 {
		t.Fatalf("preview outside GIPHY: %d", status)
	}
	if status, _, _ := a.raw("GET", "/api/v1/gifs/..%2Fx/preview", "", nil); status != 400 && status != 404 {
		t.Fatalf("bad id: %d", status)
	}

	// Sending stores a copy here, so the chat keeps it even if GIPHY goes away.
	var m map[string]any
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/gif", map[string]any{"gifId": "Abc123", "clientMsgId": "gif-1"}, &m); st != 201 {
		t.Fatalf("send %d %v", st, m)
	}
	file, _ := m["file"].(map[string]any)
	if m["type"] != "image" || file == nil || file["mime"] != "image/gif" {
		t.Fatalf("gif message %v", m)
	}
	status, body, _ = b.raw("GET", "/api/v1/files/"+file["id"].(string), "", nil)
	if status != 200 || !bytes.Equal(body, tinyGIF) {
		t.Fatalf("Bob opens the gif: %d", status)
	}
	var again map[string]any
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/gif", map[string]any{"gifId": "Abc123", "clientMsgId": "gif-1"}, &again); st != 200 || again["id"] != m["id"] {
		t.Fatalf("retry made a second message: %d %v", st, again)
	}
	// A GIF id never seen in a search is looked up by id.
	if st := a.call("POST", "/api/v1/conversations/"+conv+"/gif", map[string]any{"gifId": "Zzz999", "clientMsgId": "gif-2"}, nil); st != 201 {
		t.Fatalf("send by id %d", st)
	}
	if st := outsider.call("POST", "/api/v1/conversations/"+conv+"/gif", map[string]any{"gifId": "Abc123", "clientMsgId": "gif-3"}, nil); st != 404 {
		t.Fatalf("outsider sent: %d", st)
	}
	var secret map[string]any
	a.call("POST", "/api/v1/conversations/group", map[string]any{"orgId": org, "name": "ลับ", "memberIds": []string{b.id()}, "secret": true}, &secret)
	if st := a.call("POST", "/api/v1/conversations/"+secret["id"].(string)+"/gif", map[string]any{"gifId": "Abc123", "clientMsgId": "gif-4"}, nil); st != 400 {
		t.Fatalf("gif into a secret room: %d", st)
	}
	// The key never reaches clients.
	_, raw, _ := a.raw("GET", "/api/v1/gifs?q=dog", "", nil)
	if bytes.Contains(raw, []byte("test-key")) || bytes.Contains(raw, []byte(giphy.URL)) {
		t.Fatalf("search leaked the key or GIPHY URLs: %s", raw)
	}
}

func TestGiphyOffWithoutKey(t *testing.T) {
	e := newEnv(t)
	a, _ := setupOrg(e)
	var info map[string]any
	a.call("GET", "/api/v1/server-info", nil, &info)
	if info["gifSearch"] != false {
		t.Fatalf("server-info %v", info)
	}
	resp, _ := http.Get(e.url + "/api/v1/gifs?q=x")
	io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if st := a.call("GET", "/api/v1/gifs?q=x", nil, nil); st != 404 {
		t.Fatalf("search without a key: %d", st)
	}
}
