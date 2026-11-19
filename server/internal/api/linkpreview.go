package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"syscall"
	"time"

	"golang.org/x/text/encoding/htmlindex"
)

// Link previews: the title, description and picture of a web page sent in a
// chat, like LINE shows. The server fetches the page, so it only ever talks to
// public internet addresses (never the hospital network), with tight size and
// time limits, and keeps results for a few days.

const (
	previewTTL       = 72 * time.Hour
	previewFailTTL   = time.Hour
	previewPageMax   = 1 << 20   // read at most 1 MB of the page
	previewImageMax  = 600 << 10 // pictures up to 600 KB
	previewUserAgent = "Mozilla/5.0 (compatible; SCPTalk-LinkPreview/1.0)"
)

type linkPreviewDTO struct {
	URL         string `json:"url"`
	Host        string `json:"host"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	SiteName    string `json:"siteName,omitempty"`
	Image       string `json:"image,omitempty"` // data: URL (the page's CSP allows only our own and data: images)
}

var errPrivateAddress = errors.New("address not allowed")

// publicIP is false for loopback, private, link-local, CGNAT and other
// non-internet addresses.
func publicIP(ip net.IP) bool {
	if ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() || ip.IsInterfaceLocalMulticast() {
		return false
	}
	if v4 := ip.To4(); v4 != nil {
		switch {
		case v4[0] == 0, v4[0] == 100 && v4[1]&0xc0 == 64, v4[0] == 192 && v4[1] == 0 && v4[2] == 0, v4[0] >= 224:
			return false
		}
	}
	return true
}

// previewClient checks every address at the moment of connecting, so a
// redirect or a DNS answer that changes cannot reach the hospital network.
var previewClient = &http.Client{
	Timeout: 8 * time.Second,
	Transport: &http.Transport{
		Proxy: nil,
		DialContext: (&net.Dialer{
			Timeout: 5 * time.Second,
			Control: func(network, address string, _ syscall.RawConn) error {
				host, _, err := net.SplitHostPort(address)
				if err != nil || !publicIP(net.ParseIP(host)) {
					return errPrivateAddress
				}
				return nil
			},
		}).DialContext,
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: 6 * time.Second,
		MaxIdleConns:          10,
	},
	CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 4 {
			return errors.New("too many redirects")
		}
		if req.URL.Scheme != "http" && req.URL.Scheme != "https" {
			return errors.New("bad redirect")
		}
		return nil
	},
}

func previewTarget(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || len(raw) > 2000 || u.User != nil {
		return nil, badRequest("ลิงก์ไม่ถูกต้อง")
	}
	if ip := net.ParseIP(u.Hostname()); ip != nil && !publicIP(ip) {
		return nil, badRequest("ลิงก์ไม่ถูกต้อง")
	}
	if h := strings.ToLower(u.Hostname()); h == "localhost" || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".internal") || !strings.Contains(h, ".") {
		return nil, badRequest("ลิงก์ไม่ถูกต้อง")
	}
	u.Fragment = ""
	return u, nil
}

// GET /api/v1/link-preview?url=...
func (s *Server) linkPreview(w http.ResponseWriter, r *http.Request) error {
	u, err := previewTarget(r.URL.Query().Get("url"))
	if err != nil {
		return err
	}
	key := u.String()
	ctx := r.Context()
	var data string
	var fetched int64
	err = s.DB.QueryRow(ctx, `SELECT data, fetched_at FROM link_previews WHERE url = ?`, key).Scan(&data, &fetched)
	if err == nil {
		age := time.Since(time.UnixMilli(fetched))
		if (data != "" && age < previewTTL) || (data == "" && age < previewFailTTL) {
			return writePreview(w, data, u)
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if !s.limiter.allow("preview:"+userID(r), 60) {
		return errf(429, "rate_limited", "ขอดูตัวอย่างลิงก์บ่อยเกินไป")
	}
	p := fetchPreview(ctx, u)
	data = ""
	if p != nil {
		b, _ := json.Marshal(p)
		data = string(b)
	}
	if _, err := s.DB.Exec(ctx, `INSERT INTO link_previews (url, data, fetched_at) VALUES (?, ?, ?)
		ON CONFLICT (url) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`, key, data, now()); err != nil {
		return err
	}
	return writePreview(w, data, u)
}

func writePreview(w http.ResponseWriter, data string, u *url.URL) error {
	if data == "" {
		writeJSON(w, 200, linkPreviewDTO{URL: u.String(), Host: u.Hostname()})
		return nil
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	_, _ = w.Write([]byte(data))
	return nil
}

var (
	reMeta    = regexp.MustCompile(`(?is)<meta\s+[^>]*>`)
	reAttr    = regexp.MustCompile(`(?is)([a-z:_-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))`)
	reTitle   = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reCharset = regexp.MustCompile(`(?is)<meta[^>]+charset\s*=\s*["']?([a-z0-9_-]+)`)
	reSpaces  = regexp.MustCompile(`\s+`)
)

func fetchPreview(ctx context.Context, u *url.URL) *linkPreviewDTO {
	req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if err != nil {
		return nil
	}
	req.Header.Set("User-Agent", previewUserAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml")
	req.Header.Set("Accept-Language", "th,en;q=0.8")
	resp, err := previewClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	final := resp.Request.URL
	if resp.StatusCode >= 400 || !strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "html") {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, previewPageMax))
	if err != nil && len(body) == 0 {
		return nil
	}
	p, img := parsePreview(decodePage(body, resp.Header.Get("Content-Type")), u, final)
	if p == nil {
		return nil
	}
	if img != nil {
		p.Image = fetchPreviewImage(ctx, img)
	}
	return p
}

// parsePreview reads the title, description, site name and picture address
// from a page's <head>.
func parsePreview(page string, u, final *url.URL) (*linkPreviewDTO, *url.URL) {
	if i := strings.Index(strings.ToLower(page), "</head>"); i > 0 {
		page = page[:i]
	}
	meta := map[string]string{}
	for _, tag := range reMeta.FindAllString(page, 200) {
		attrs := map[string]string{}
		for _, m := range reAttr.FindAllStringSubmatch(tag, -1) {
			attrs[strings.ToLower(m[1])] = m[3] + m[4] + m[5]
		}
		name := strings.ToLower(attrs["property"] + attrs["name"])
		if name != "" && attrs["content"] != "" {
			if _, seen := meta[name]; !seen {
				meta[name] = attrs["content"]
			}
		}
	}
	clean := func(v string, n int) string { return clip(strings.TrimSpace(reSpaces.ReplaceAllString(html.UnescapeString(v), " ")), n) }
	p := &linkPreviewDTO{URL: u.String(), Host: final.Hostname()}
	p.Title = clean(first(meta["og:title"], meta["twitter:title"]), 200)
	if p.Title == "" {
		if m := reTitle.FindStringSubmatch(page); m != nil {
			p.Title = clean(m[1], 200)
		}
	}
	p.Description = clean(first(meta["og:description"], meta["twitter:description"], meta["description"]), 300)
	p.SiteName = clean(meta["og:site_name"], 80)
	if p.Title == "" && p.Description == "" {
		return nil, nil
	}
	var img *url.URL
	if raw := first(meta["og:image"], meta["og:image:url"], meta["twitter:image"]); raw != "" {
		img, _ = final.Parse(html.UnescapeString(raw))
	}
	return p, img
}

func first(v ...string) string {
	for _, s := range v {
		if strings.TrimSpace(s) != "" {
			return s
		}
	}
	return ""
}

// decodePage turns a Thai page in TIS-620 / windows-874 (or another charset) into UTF-8.
func decodePage(b []byte, ctype string) string {
	name := ""
	if i := strings.Index(strings.ToLower(ctype), "charset="); i >= 0 {
		name = strings.Trim(ctype[i+8:], `"' ;`)
	} else if m := reCharset.FindSubmatch(b[:min(len(b), 4096)]); m != nil {
		name = string(m[1])
	}
	if name == "" || strings.EqualFold(name, "utf-8") || strings.EqualFold(name, "utf8") {
		return string(b)
	}
	if strings.EqualFold(name, "tis-620") {
		name = "windows-874"
	}
	enc, err := htmlindex.Get(name)
	if err != nil {
		return string(b)
	}
	out, err := enc.NewDecoder().Bytes(b)
	if err != nil {
		return string(b)
	}
	return string(out)
}

func fetchPreviewImage(ctx context.Context, u *url.URL) string {
	if u.Scheme != "http" && u.Scheme != "https" {
		return ""
	}
	req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", previewUserAgent)
	resp, err := previewClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, previewImageMax+1))
	if err != nil || len(b) > previewImageMax || resp.StatusCode >= 400 {
		return ""
	}
	ct := http.DetectContentType(b)
	switch ct {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
	default:
		return ""
	}
	var buf bytes.Buffer
	fmt.Fprintf(&buf, "data:%s;base64,", ct)
	buf.WriteString(base64.StdEncoding.EncodeToString(b))
	return buf.String()
}
