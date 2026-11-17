package api

import (
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
)

// SCP Office in the browser: WordSCP, GridSCP, DeckSCP and PdfSCP built as
// WebAssembly (tools/build-office.ps1) and served from Cfg.OfficeDir. The page
// that edits a Drive file frames one of them; the app gets the file and hands
// back saves through postMessage, so it never holds the user's token.

// hashedName matches trunk's content-hashed file names (app-0123456789abcdef_bg.wasm).
var hashedName = regexp.MustCompile(`-[0-9a-f]{16}(_bg)?\.[a-z]+$`)

var officeApps = map[string]bool{"word": true, "grid": true, "deck": true, "pdf": true, "fonts": true} // fonts: the Thai fonts the apps share

// officeCSP lets the app compile WebAssembly and be framed by SCP Talk itself only.
func officeCSP() string {
	return "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
		"font-src 'self' data:; connect-src 'self' data: blob:; worker-src 'self' blob:; frame-src blob:; " +
		"frame-ancestors 'self'; base-uri 'none'; form-action 'none'; object-src 'none'"
}

func (s *Server) officeHandler() http.Handler {
	root, _ := filepath.Abs(s.Cfg.OfficeDir)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := path.Clean("/" + strings.TrimPrefix(r.URL.Path, "/office/"))
		app, _, _ := strings.Cut(strings.TrimPrefix(p, "/"), "/")
		if !officeApps[app] || strings.Contains(p, "/.") {
			http.NotFound(w, r)
			return
		}
		file := filepath.Join(root, filepath.FromSlash(p))
		if !strings.HasPrefix(file, filepath.Join(root, app)) {
			http.NotFound(w, r)
			return
		}
		if fi, err := os.Stat(file); err == nil && fi.IsDir() {
			file = filepath.Join(file, "index.html")
		}
		fi, err := os.Stat(file)
		if err != nil || !fi.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		h.Set("Content-Security-Policy", officeCSP())
		h.Set("X-Frame-Options", "SAMEORIGIN")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
		if hashedName.MatchString(filepath.Base(file)) {
			h.Set("Cache-Control", "public, max-age=31536000, immutable") // the name changes with the content
		} else {
			h.Set("Cache-Control", "no-cache") // index.html, boot.js, the bridge, fonts: revalidated each time
		}
		ext := path.Ext(file)
		switch ext {
		case ".wasm":
			h.Set("Content-Type", "application/wasm")
		case ".js":
			h.Set("Content-Type", "text/javascript; charset=utf-8")
		}
		// A precompressed copy (name.gz) saves most of the download on 4G.
		if ext == ".wasm" || ext == ".js" {
			h.Add("Vary", "Accept-Encoding")
			if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
				if gz, err := os.Stat(file + ".gz"); err == nil && gz.Mode().IsRegular() {
					file, fi = file+".gz", gz
					h.Set("Content-Encoding", "gzip")
				}
			}
		}
		f, err := os.Open(file)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		http.ServeContent(w, r, "", fi.ModTime(), f)
	})
}

// officeInstalled lists the apps built into Cfg.OfficeDir, so the website offers
// "open online" only for files one of them can edit.
func (s *Server) officeInstalled() []string {
	out := []string{}
	if s.Cfg.OfficeDir == "" || s.Cfg.Role == "realtime" {
		return out
	}
	for _, app := range []string{"word", "grid", "deck", "pdf"} {
		if fi, err := os.Stat(filepath.Join(s.Cfg.OfficeDir, app, "index.html")); err == nil && fi.Mode().IsRegular() {
			out = append(out, app)
		}
	}
	return out
}
