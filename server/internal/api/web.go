package api

import (
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// webCSP limits the page to its own scripts and to the configured media server.
func (s *Server) webCSP(page string) string {
	connect := "'self'"
	if u, err := url.Parse(s.Cfg.LiveKitURL); err == nil && u.Host != "" {
		httpScheme := "https"
		if u.Scheme == "ws" {
			httpScheme = "http"
		}
		connect += " " + u.Scheme + "://" + u.Host + " " + httpScheme + "://" + u.Host
	}
	// Only the attendance page may run WebAssembly: the face scan's MediaPipe
	// (served from this site). It does not allow eval of JavaScript. Other
	// pages stay without it; the page reloads itself to get this policy.
	script := "script-src 'self'"
	if page == "/attendance" {
		script += " 'wasm-unsafe-eval'"
	}
	return "default-src 'self'; " + script + "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://server.arcgisonline.com; " + // satellite map for clock-in areas
		"media-src 'self' blob:; worker-src 'self' blob:; font-src 'self' data:; connect-src " + connect +
		"; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"
}

// webHandler serves the built web client with an index.html fallback for
// client-side routes. API paths never fall through to the page.
func (s *Server) webHandler() http.Handler {
	root, _ := filepath.Abs(s.Cfg.WebDir)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := path.Clean("/" + r.URL.Path)
		if strings.HasPrefix(p, "/api/") || p == "/api" || p == "/ws" {
			s.fail(w, r, errNotFound)
			return
		}
		h := w.Header()
		h.Set("Content-Security-Policy", s.webCSP(p))
		h.Set("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), geolocation=(self), payment=()")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		file := ""
		if p != "/" && !strings.Contains(p, "/.") {
			candidate := filepath.Join(root, filepath.FromSlash(p))
			if fi, err := os.Stat(candidate); err == nil && fi.Mode().IsRegular() && strings.HasPrefix(candidate, root+string(filepath.Separator)) {
				file = candidate
			}
		}
		if file == "" {
			// Unknown asset files are real 404s; everything else is a page route.
			if strings.HasPrefix(p, "/assets/") || path.Ext(p) != "" {
				http.NotFound(w, r)
				return
			}
			file = filepath.Join(root, "index.html")
		}
		if strings.HasPrefix(p, "/assets/") {
			h.Set("Cache-Control", "public, max-age=31536000, immutable") // content-hashed names
		} else if strings.HasPrefix(p, "/stickers/") && path.Ext(p) == ".webp" {
			h.Set("Cache-Control", "public, max-age=2592000") // a sticker id never changes its picture
		}
		switch path.Ext(file) {
		case ".webmanifest":
			h.Set("Content-Type", "application/manifest+json") // home-screen install
		case ".mjs":
			// The PDF reader's worker; Windows may map .mjs to something else, and
			// browsers refuse a module worker that is not JavaScript.
			h.Set("Content-Type", "text/javascript; charset=utf-8")
		}
		http.ServeFile(w, r, file)
	})
}
