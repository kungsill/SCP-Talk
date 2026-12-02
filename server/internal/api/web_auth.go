package api

import (
	"context"
	"database/sql"
	"net"
	"net/http"
	"strings"
	"time"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

// Web sessions keep the refresh token in an HttpOnly cookie so page scripts
// never see it; the short-lived access token lives only in page memory.

const (
	webCookie     = "scp_refresh"
	webCookiePath = "/api/v1/auth/web"
	handoffTTL    = 60 * time.Second
)

// requireWebHeader blocks cross-site form posts to cookie-authenticated
// endpoints: a custom header cannot be sent cross-origin without CORS, which
// this server never grants.
func requireWebHeader(r *http.Request) error {
	if r.Header.Get("X-SCP-Web") != "1" {
		return errf(403, "web_header_required", "คำขอนี้ต้องมาจากหน้าเว็บ SCP Talk")
	}
	return nil
}

func (s *Server) secureCookie(r *http.Request) bool {
	if r.TLS != nil || (s.Cfg.TrustProxy && r.Header.Get("X-Forwarded-Proto") == "https") {
		return true
	}
	host, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		host = r.Host
	}
	// Plain HTTP is accepted only for local development on loopback.
	return !(host == "localhost" || host == "127.0.0.1" || host == "[::1]" || host == "::1")
}

func (s *Server) setWebCookie(w http.ResponseWriter, r *http.Request, token string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: webCookie, Value: token, Path: webCookiePath, MaxAge: maxAge,
		HttpOnly: true, Secure: s.secureCookie(r), SameSite: http.SameSiteStrictMode,
	})
}

// webResponse moves the refresh token from the body into the cookie.
func (s *Server) webResponse(w http.ResponseWriter, r *http.Request, resp *tokenResp, extra map[string]any) {
	s.setWebCookie(w, r, resp.RefreshToken, int(s.Cfg.RefreshTTL.Seconds()))
	resp.RefreshToken = ""
	out := map[string]any{"accessToken": resp.AccessToken, "expiresAt": resp.ExpiresAt, "sessionId": resp.SessionID, "user": resp.User}
	for k, v := range extra {
		out[k] = v
	}
	writeJSON(w, 200, out)
}

func (s *Server) webLogin(w http.ResponseWriter, r *http.Request) error {
	if err := requireWebHeader(r); err != nil {
		return err
	}
	var in loginInput
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Platform = "web"
	if in.DeviceName == "" {
		in.DeviceName = "เว็บเบราว์เซอร์"
	}
	resp, err := s.passwordLogin(r, in)
	if err != nil {
		return err
	}
	s.webResponse(w, r, resp, nil)
	return nil
}

func (s *Server) webRegister(w http.ResponseWriter, r *http.Request) error {
	if err := requireWebHeader(r); err != nil {
		return err
	}
	var in registerInput
	if err := decode(r, &in); err != nil {
		return err
	}
	in.Platform, in.DeviceName = "web", "เว็บเบราว์เซอร์"
	resp, err := s.registerUser(r, in)
	if err != nil {
		return err
	}
	s.webResponse(w, r, resp, nil)
	return nil
}

func (s *Server) webRefresh(w http.ResponseWriter, r *http.Request) error {
	if err := requireWebHeader(r); err != nil {
		return err
	}
	c, err := r.Cookie(webCookie)
	if err != nil {
		return errUnauthorized
	}
	resp, err := s.rotateRefresh(r, c.Value)
	if err != nil {
		if err == errUnauthorized {
			s.setWebCookie(w, r, "", -1)
		}
		return err
	}
	s.webResponse(w, r, resp, nil)
	return nil
}

func (s *Server) webLogout(w http.ResponseWriter, r *http.Request) error {
	if err := requireWebHeader(r); err != nil {
		return err
	}
	if c, err := r.Cookie(webCookie); err == nil && c.Value != "" {
		var sid, uid string
		if s.DB.QueryRow(r.Context(), `SELECT id, user_id FROM sessions WHERE refresh_hash = ?`, auth.HashToken(c.Value)).Scan(&sid, &uid) == nil {
			if _, err := s.DB.Exec(r.Context(), `UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, now(), sid); err != nil {
				return err
			}
			s.kickSession(r.Context(), uid, sid)
		}
	}
	s.setWebCookie(w, r, "", -1)
	w.WriteHeader(204)
	return nil
}

// validNextPath accepts only same-site absolute paths.
func validNextPath(p string) bool {
	return len(p) <= 200 && strings.HasPrefix(p, "/") && !strings.HasPrefix(p, "//") &&
		!strings.ContainsAny(p, "\\\r\n\t #") && !strings.HasPrefix(p, "/api/")
}

// createHandoff lets a signed-in app open the website without a second login.
func (s *Server) createHandoff(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Next string `json:"next"`
		Site string `json:"site"` // "meeting": open the meeting site instead
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if in.Next == "" {
		in.Next = "/"
	}
	if !validNextPath(in.Next) {
		return badRequest("ปลายทางไม่ถูกต้อง")
	}
	if !s.limiter.allow("handoff:"+userID(r), 20) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	code, exp, err := s.newHandoff(r.Context(), userID(r), sessionID(r), in.Next)
	if err != nil {
		return err
	}
	path := "/handoff#code=" + code
	out := map[string]any{"path": path, "expiresAt": exp}
	base := s.Cfg.PublicURL
	if in.Site == "meeting" {
		if s.meetingBase() == "" {
			return errf(404, "no_meeting_site", "ยังไม่ได้ตั้งค่าเว็บประชุม")
		}
		base = s.meetingBase()
	}
	if base != "" {
		out["url"] = base + path
	}
	writeJSON(w, 201, out)
	return nil
}

// newHandoff makes a one-time code (one minute) that opens a web session for
// uid, tied to the live session sid it came from.
func (s *Server) newHandoff(ctx context.Context, uid, sid, next string) (string, int64, error) {
	code := randomToken()
	exp := time.Now().Add(handoffTTL).UnixMilli()
	_, err := s.DB.Exec(ctx, `INSERT INTO web_handoffs (code_hash, user_id, session_id, next_path, expires_at) VALUES (?, ?, ?, ?, ?)`,
		auth.HashToken(code), uid, sid, next, exp)
	return code, exp, err
}

func (s *Server) exchangeHandoff(w http.ResponseWriter, r *http.Request) error {
	if err := requireWebHeader(r); err != nil {
		return err
	}
	var in struct {
		Code string `json:"code"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("handoff-x:"+s.clientIP(r), limitPerIP/5) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	invalid := errf(401, "handoff_invalid", "ลิงก์จากแอปหมดอายุหรือถูกใช้แล้ว กรุณากดจากแอปอีกครั้ง")
	if in.Code == "" {
		return invalid
	}
	ctx := r.Context()
	h := auth.HashToken(in.Code)
	var resp *tokenResp
	var next string
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		res, err := tx.Exec(ctx, `UPDATE web_handoffs SET consumed = TRUE WHERE code_hash = ? AND consumed = FALSE AND expires_at > ?`, h, now())
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return invalid
		}
		var uid, appSession string
		if err := tx.QueryRow(ctx, `SELECT user_id, session_id, next_path FROM web_handoffs WHERE code_hash = ?`, h).Scan(&uid, &appSession, &next); err != nil {
			return err
		}
		// The app session must still be live: revoking it also stops pending handoffs.
		var revoked sql.NullInt64
		var expires int64
		var disabled bool
		if err := tx.QueryRow(ctx, `SELECT s.revoked_at, s.expires_at, u.disabled FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`, appSession).
			Scan(&revoked, &expires, &disabled); err != nil || revoked.Valid || expires < now() || disabled {
			return invalid
		}
		resp, err = s.issueSession(ctx, tx, r, uid, "เว็บ (เปิดจากแอป)", "web")
		return err
	})
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, "", "auth.web_handoff", resp.SessionID, "")
	s.webResponse(w, r, resp, map[string]any{"next": next})
	return nil
}
