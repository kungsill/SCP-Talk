package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"scptalk/server/internal/db"
)

// GIF search through GIPHY. Devices talk only to this server: it searches
// GIPHY with the hospital's key, relays previews, and keeps a copy of every
// GIF that is sent, so chats never depend on GIPHY afterwards. Results are
// rated G (fit for work) and cached, because a free key allows about 100
// calls an hour for the whole hospital.

var giphyID = regexp.MustCompile(`^[A-Za-z0-9]{1,40}$`)

const (
	giphyPage        = 24
	giphySearchTTL   = 15 * time.Minute
	giphyItemTTL     = 6 * time.Hour
	maxGifPreview    = 3 << 20
	maxGifSend       = 8 << 20
	giphyFetchTimeout = 15 * time.Second
)

type giphyItem struct {
	ID      string
	Title   string
	Width   int
	Height  int
	Preview string // fixed_width rendition
	Send    string // downsized rendition (at most a couple of MB)
	at      time.Time
}

type giphySearch struct {
	ids   []string
	total int
	at    time.Time
}

type giphyCache struct {
	mu       sync.Mutex
	items    map[string]*giphyItem
	searches map[string]*giphySearch
}

type gifDTO struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

var giphyHTTP = &http.Client{Timeout: giphyFetchTimeout}

func (s *Server) giphyOn() error {
	if s.Cfg.GiphyKey == "" {
		return errf(404, "gif_off", "ยังไม่ได้เปิดใช้การค้นหา GIF")
	}
	return nil
}

// giphyMediaOK allows GIPHY's own hosts only (and the configured API host, for tests).
func (s *Server) giphyMediaOK(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return false
	}
	if api, err := url.Parse(s.Cfg.GiphyAPI); err == nil && u.Host == api.Host && u.Scheme == api.Scheme {
		return true
	}
	h := u.Hostname()
	return u.Scheme == "https" && (h == "giphy.com" || strings.HasSuffix(h, ".giphy.com"))
}

func (s *Server) giphyCall(ctx context.Context, path string, q url.Values) (json.RawMessage, error) {
	q.Set("api_key", s.Cfg.GiphyKey)
	req, err := http.NewRequestWithContext(ctx, "GET", s.Cfg.GiphyAPI+path+"?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	resp, err := giphyHTTP.Do(req)
	if err != nil {
		return nil, errf(502, "gif_unavailable", "ติดต่อ GIPHY ไม่ได้ ลองใหม่อีกครั้ง")
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		return nil, errNotFound
	}
	if resp.StatusCode == 429 {
		return nil, errf(429, "gif_busy", "ค้นหา GIF ครบโควตาชั่วโมงนี้แล้ว ลองใหม่ภายหลัง")
	}
	if resp.StatusCode != 200 {
		return nil, errf(502, "gif_unavailable", fmt.Sprintf("GIPHY ตอบกลับผิดปกติ (%d)", resp.StatusCode))
	}
	var body struct {
		Data       json.RawMessage `json:"data"`
		Pagination struct {
			Total int `json:"total_count"`
		} `json:"pagination"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&body); err != nil {
		return nil, errf(502, "gif_unavailable", "อ่านผลจาก GIPHY ไม่ได้")
	}
	return body.Data, nil
}

type giphyRaw struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Images map[string]struct {
		URL    string `json:"url"`
		Webp   string `json:"webp"`
		Width  string `json:"width"`
		Height string `json:"height"`
	} `json:"images"`
}

// remember keeps a usable result (GIPHY hosts only) and returns it.
func (s *Server) remember(r giphyRaw) *giphyItem {
	pv, sd := r.Images["fixed_width"], r.Images["downsized"]
	if sd.URL == "" {
		sd = r.Images["fixed_height"]
	}
	if !giphyID.MatchString(r.ID) || !s.giphyMediaOK(pv.URL) || !s.giphyMediaOK(sd.URL) {
		return nil
	}
	w, _ := strconv.Atoi(pv.Width)
	h, _ := strconv.Atoi(pv.Height)
	it := &giphyItem{ID: r.ID, Title: strings.TrimSpace(r.Title), Width: w, Height: h, Preview: pv.URL, Send: sd.URL, at: time.Now()}
	s.gifs.mu.Lock()
	if s.gifs.items == nil {
		s.gifs.items = map[string]*giphyItem{}
	}
	if len(s.gifs.items) > 5000 {
		for k, v := range s.gifs.items {
			if time.Since(v.at) > giphyItemTTL {
				delete(s.gifs.items, k)
			}
		}
	}
	s.gifs.items[r.ID] = it
	s.gifs.mu.Unlock()
	return it
}

func (s *Server) giphyItem(ctx context.Context, id string) (*giphyItem, error) {
	if !giphyID.MatchString(id) {
		return nil, badRequest("รหัส GIF ไม่ถูกต้อง")
	}
	s.gifs.mu.Lock()
	it := s.gifs.items[id]
	s.gifs.mu.Unlock()
	if it != nil && time.Since(it.at) < giphyItemTTL {
		return it, nil
	}
	data, err := s.giphyCall(ctx, "/v1/gifs/"+id, url.Values{})
	if err != nil {
		return nil, err
	}
	var raw giphyRaw
	if json.Unmarshal(data, &raw) != nil {
		return nil, errNotFound
	}
	if it = s.remember(raw); it == nil {
		return nil, errNotFound
	}
	return it, nil
}

// searchGifs: GET /api/v1/gifs?q=&offset= (no q: trending).
func (s *Server) searchGifs(w http.ResponseWriter, r *http.Request) error {
	if err := s.giphyOn(); err != nil {
		return err
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8Len(q) > 50 {
		return badRequest("คำค้นยาวเกินไป")
	}
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if offset < 0 || offset > 480 {
		offset = 0
	}
	key := strings.ToLower(q) + "\x00" + strconv.Itoa(offset)
	s.gifs.mu.Lock()
	cached := s.gifs.searches[key]
	s.gifs.mu.Unlock()
	var ids []string
	if cached != nil && time.Since(cached.at) < giphySearchTTL {
		ids = cached.ids
	} else {
		if !s.limiter.allow("gif:"+userID(r), 30) {
			return errf(429, "rate_limited", "ค้นหาเร็วเกินไป")
		}
		path, params := "/v1/gifs/trending", url.Values{"limit": {strconv.Itoa(giphyPage)}, "offset": {strconv.Itoa(offset)}, "rating": {"g"}}
		if q != "" {
			path = "/v1/gifs/search"
			params.Set("q", q)
			params.Set("lang", "th")
		}
		data, err := s.giphyCall(r.Context(), path, params)
		if err != nil {
			return err
		}
		var raws []giphyRaw
		json.Unmarshal(data, &raws)
		for _, raw := range raws {
			if it := s.remember(raw); it != nil {
				ids = append(ids, it.ID)
			}
		}
		s.gifs.mu.Lock()
		if s.gifs.searches == nil || len(s.gifs.searches) > 500 {
			s.gifs.searches = map[string]*giphySearch{}
		}
		cached = &giphySearch{ids: ids, total: len(raws), at: time.Now()}
		s.gifs.searches[key] = cached
		s.gifs.mu.Unlock()
	}
	out := struct {
		Gifs []gifDTO `json:"gifs"`
		Next *int     `json:"next"`
	}{Gifs: []gifDTO{}}
	s.gifs.mu.Lock()
	for _, id := range ids {
		if it := s.gifs.items[id]; it != nil {
			out.Gifs = append(out.Gifs, gifDTO{ID: it.ID, Title: it.Title, Width: it.Width, Height: it.Height})
		}
	}
	s.gifs.mu.Unlock()
	if cached != nil && cached.total >= giphyPage && offset+giphyPage <= 480 {
		n := offset + giphyPage
		out.Next = &n
	}
	writeJSON(w, 200, out)
	return nil
}

func utf8Len(s string) int { return len([]rune(s)) }

// fetchGiphy downloads a GIPHY rendition, keeping a disk copy for previews.
func (s *Server) fetchGiphy(ctx context.Context, raw string, limit int64) ([]byte, string, error) {
	if !s.giphyMediaOK(raw) {
		return nil, "", errNotFound
	}
	req, err := http.NewRequestWithContext(ctx, "GET", raw, nil)
	if err != nil {
		return nil, "", err
	}
	resp, err := giphyHTTP.Do(req)
	if err != nil {
		return nil, "", errf(502, "gif_unavailable", "โหลด GIF จาก GIPHY ไม่ได้")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, "", errf(502, "gif_unavailable", "โหลด GIF จาก GIPHY ไม่ได้")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, "", errf(502, "gif_unavailable", "GIF ใหญ่เกินไป")
	}
	mime := http.DetectContentType(data)
	if mime != "image/gif" && mime != "image/webp" {
		return nil, "", errf(502, "gif_unavailable", "ไฟล์จาก GIPHY ไม่ใช่รูปเคลื่อนไหว")
	}
	return data, mime, nil
}

// gifPreview: GET /api/v1/gifs/{id}/preview, relayed so devices never contact GIPHY.
func (s *Server) gifPreview(w http.ResponseWriter, r *http.Request) error {
	if err := s.giphyOn(); err != nil {
		return err
	}
	id := r.PathValue("id")
	if !giphyID.MatchString(id) {
		return badRequest("รหัส GIF ไม่ถูกต้อง")
	}
	cache := filepath.Join(s.Cfg.StorageDir, "gif-previews", id)
	data, err := os.ReadFile(cache)
	if err != nil {
		it, err := s.giphyItem(r.Context(), id)
		if err != nil {
			return err
		}
		if data, _, err = s.fetchGiphy(r.Context(), it.Preview, maxGifPreview); err != nil {
			return err
		}
		if os.MkdirAll(filepath.Dir(cache), 0o750) == nil {
			os.WriteFile(cache, data, 0o640)
		}
	}
	h := w.Header()
	h.Set("Content-Type", http.DetectContentType(data))
	h.Set("Cache-Control", "private, max-age=86400")
	h.Set("X-Content-Type-Options", "nosniff")
	_, err = w.Write(data)
	return err
}

// sendGif: POST /api/v1/conversations/{id}/gif {gifId, clientMsgId} stores the
// GIF here and posts it as an ordinary image message.
func (s *Server) sendGif(w http.ResponseWriter, r *http.Request) error {
	if err := s.giphyOn(); err != nil {
		return err
	}
	var in struct {
		GifID       string `json:"gifId"`
		ClientMsgID string `json:"clientMsgId"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx, convID, me := r.Context(), r.PathValue("id"), userID(r)
	in.ClientMsgID = strings.TrimSpace(in.ClientMsgID)
	if in.ClientMsgID == "" || len(in.ClientMsgID) > 64 {
		return badRequest("ต้องระบุ clientMsgId (ไม่เกิน 64 ตัวอักษร)")
	}
	if _, _, err := convMembership(ctx, s.DB, convID, me); err != nil {
		return err
	}
	if m, err := s.existingByClientID(ctx, me, in.ClientMsgID); err == nil {
		if m.ConversationID != convID {
			return badRequest("clientMsgId ซ้ำกับข้อความในห้องอื่น")
		}
		writeJSON(w, 200, m)
		return nil
	}
	var secret bool
	if err := s.DB.QueryRow(ctx, `SELECT secret FROM conversations WHERE id = ?`, convID).Scan(&secret); err != nil {
		return err
	}
	if secret {
		return badRequest("ห้องเข้ารหัสส่ง GIF ไม่ได้")
	}
	if !s.msgLimiter.allow(me, limitMessages) {
		return errf(429, "rate_limited", "ส่งข้อความเร็วเกินไป")
	}
	it, err := s.giphyItem(ctx, in.GifID)
	if err != nil {
		return err
	}
	data, mime, err := s.fetchGiphy(ctx, it.Send, maxGifSend)
	if err != nil {
		return err
	}
	fileID := newID()
	key := time.Now().UTC().Format("2006/01") + "/" + fileID
	dst := s.storagePath(key)
	if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
		return err
	}
	if err := os.WriteFile(dst, data, 0o640); err != nil {
		return err
	}
	sum := sha256.Sum256(data)
	ext := ".gif"
	if mime == "image/webp" {
		ext = ".webp"
	}
	var msg *messageDTO
	var members []string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO files (id, uploader_id, conversation_id, name, mime, size, sha256, storage_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			fileID, me, convID, "GIF-"+it.ID+ext, mime, len(data), hex.EncodeToString(sum[:]), key, now()); err != nil {
			return err
		}
		clientID := in.ClientMsgID
		if msg, err = s.insertMessage(ctx, tx, convID, &me, &clientID, "image", "", &fileID, nil); err != nil {
			return err
		}
		members, err = activeMembers(ctx, tx, convID)
		return err
	})
	if err != nil {
		os.Remove(dst)
		return err
	}
	s.Pub.To(ctx, members, "message.new", msg)
	s.publishSenderRead(ctx, members, convID, me)
	s.pushMessage(ctx, msg, members)
	writeJSON(w, 201, msg)
	return nil
}
