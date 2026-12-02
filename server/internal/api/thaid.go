package api

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"scptalk/server/internal/auth"
)

// ThaID (DOPA digital ID) sign-in for the web, OAuth 2.0 authorization code flow:
//
//	login page -> GET /api/v1/auth/thaid/start   (state in an HttpOnly cookie)
//	           -> ThaID authorize page, person confirms in the ThaID app
//	           -> GET /api/v1/auth/thaid/callback?code&state
//	           -> code exchanged server to server for the person's national ID (pid)
//	           -> matched to an existing account by its national-ID login key
//	           -> web session cookie set, redirect into the app
//
// No account is created here: someone ThaID knows but the hospital has not
// imported is sent back to the login page. The national ID is handled the same
// way as a password login with it: only its HMAC is looked up, and the number is
// kept sealed for the online-training records.

const (
	thaidCookie     = "scp_thaid"
	thaidCookiePath = "/api/v1/auth/thaid"
	thaidStateTTL   = 10 * time.Minute
)

var thaidHTTP = &http.Client{Timeout: 15 * time.Second}

func (s *Server) thaidRedirect() string {
	if s.Cfg.ThaIDRedirect != "" {
		return s.Cfg.ThaIDRedirect
	}
	if s.Cfg.PublicURL != "" {
		return s.Cfg.PublicURL + "/api/v1/auth/thaid/callback"
	}
	return ""
}

func (s *Server) thaidReady() bool {
	return s.Cfg.ThaIDClientID != "" && s.Cfg.ThaIDClientSecret != "" && s.thaidRedirect() != ""
}

func (s *Server) thaidBase() string {
	if s.Cfg.ThaIDBase != "" {
		return s.Cfg.ThaIDBase
	}
	return "https://imauth.bora.dopa.go.th"
}

func (s *Server) thaidScope() string {
	if s.Cfg.ThaIDScope != "" {
		return s.Cfg.ThaIDScope
	}
	return "openid pid"
}

// The state cookie has to come back on ThaID's cross-site redirect, so it is
// SameSite=Lax (sent on top-level GET navigations only) and scoped to these two routes.
func (s *Server) setThaidCookie(w http.ResponseWriter, r *http.Request, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: thaidCookie, Value: value, Path: thaidCookiePath, MaxAge: maxAge,
		HttpOnly: true, Secure: s.secureCookie(r), SameSite: http.SameSiteLaxMode,
	})
}

// thaidFail sends the browser back to the login page with a reason it can show.
func thaidFail(w http.ResponseWriter, r *http.Request, reason string) error {
	http.Redirect(w, r, "/login?thaid="+reason, http.StatusSeeOther)
	return nil
}

func (s *Server) thaidStart(w http.ResponseWriter, r *http.Request) error {
	if !s.thaidReady() {
		return thaidFail(w, r, "not_configured")
	}
	if !s.limiter.allow("thaid:"+s.clientIP(r), limitPerIP) {
		return thaidFail(w, r, "rate_limited")
	}
	next := r.URL.Query().Get("next")
	if !validNextPath(next) {
		next = "/"
	}
	state := randomToken()
	// Started from the meeting site: after ThaID (which only returns here) the
	// person is handed over to that site with a one-time code.
	site := ""
	if r.URL.Query().Get("site") == "meeting" && s.meetingBase() != "" {
		site = ".meeting"
	}
	s.setThaidCookie(w, r, state+"."+base64.RawURLEncoding.EncodeToString([]byte(next))+site, int(thaidStateTTL.Seconds()))
	q := url.Values{
		"response_type": {"code"},
		"client_id":     {s.Cfg.ThaIDClientID},
		"redirect_uri":  {s.thaidRedirect()},
		"scope":         {s.thaidScope()},
		"state":         {state},
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, s.thaidBase()+"/api/v2/oauth2/auth/?"+q.Encode(), http.StatusFound)
	return nil
}

func (s *Server) thaidCallback(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "no-store")
	q := r.URL.Query()
	c, cookieErr := r.Cookie(thaidCookie)
	s.setThaidCookie(w, r, "", -1) // one use, whatever happens next
	if q.Get("error") != "" {
		return thaidFail(w, r, "cancelled")
	}
	if !s.thaidReady() {
		return thaidFail(w, r, "not_configured")
	}
	if !s.limiter.allow("thaid-cb:"+s.clientIP(r), limitPerIP) {
		return thaidFail(w, r, "rate_limited")
	}
	if cookieErr != nil {
		return thaidFail(w, r, "expired")
	}
	state, nextEnc, _ := strings.Cut(c.Value, ".")
	nextEnc, site, _ := strings.Cut(nextEnc, ".")
	got := q.Get("state")
	if state == "" || got == "" || subtle.ConstantTimeCompare([]byte(state), []byte(got)) != 1 {
		return thaidFail(w, r, "expired")
	}
	next := "/"
	if b, err := base64.RawURLEncoding.DecodeString(nextEnc); err == nil && validNextPath(string(b)) {
		next = string(b)
	}
	code := q.Get("code")
	if code == "" || len(code) > 2048 {
		return thaidFail(w, r, "failed")
	}

	ctx := r.Context()
	pid, err := s.thaidPID(ctx, code)
	if err != nil {
		s.Log.Warn("thaid sign-in failed", "err", err)
		return thaidFail(w, r, "failed")
	}
	digits, ok := auth.NormalizeNationalID(pid)
	if !ok {
		s.Log.Warn("thaid sign-in: pid is not a valid national ID")
		return thaidFail(w, r, "failed")
	}
	key := auth.LoginKey(s.Cfg.NationalIDKey(), digits)
	shown := "national-id:" + key[:12]
	var uid string
	var disabled bool
	switch err := s.DB.QueryRow(ctx, `SELECT id, disabled FROM users WHERE login_key = ?`, key).Scan(&uid, &disabled); {
	case err == nil:
	case errors.Is(err, sql.ErrNoRows):
		s.audit(ctx, s.DB, r, "", "auth.thaid_unknown", "", shown)
		return thaidFail(w, r, "not_found")
	default:
		s.Log.Error("thaid sign-in: user lookup", "err", err)
		return thaidFail(w, r, "failed")
	}
	if disabled {
		s.audit(ctx, s.DB, r, "", "auth.login_failed", uid, "thaid: account disabled")
		return thaidFail(w, r, "disabled")
	}
	// Kept sealed for the online-training records, as a password login with the number does.
	if sealed, err := auth.SealNationalID(s.Cfg.NationalIDKey(), digits); err == nil {
		_, _ = s.DB.Exec(ctx, `UPDATE users SET national_id_enc = ? WHERE id = ? AND national_id_enc IS NULL`, sealed, uid)
	}
	resp, err := s.issueSession(ctx, s.DB, r, uid, "เว็บเบราว์เซอร์ (ThaID)", "web")
	if err != nil {
		s.Log.Error("thaid sign-in: session", "err", err)
		return thaidFail(w, r, "failed")
	}
	s.setWebCookie(w, r, resp.RefreshToken, int(s.Cfg.RefreshTTL.Seconds()))
	s.audit(ctx, s.DB, r.WithContext(context.WithValue(ctx, ctxUser, uid)), "", "auth.login", resp.SessionID, "web thaid")
	if site == "meeting" && s.meetingBase() != "" {
		code, _, err := s.newHandoff(ctx, uid, resp.SessionID, next)
		if err != nil {
			s.Log.Error("thaid sign-in: handoff to meeting site", "err", err)
			return thaidFail(w, r, "failed")
		}
		http.Redirect(w, r, s.meetingBase()+"/handoff#code="+code, http.StatusSeeOther)
		return nil
	}
	http.Redirect(w, r, next, http.StatusSeeOther)
	return nil
}

// thaidPID exchanges the authorization code for the person's national ID.
// ThaID puts the requested claims in the token response itself; the id_token's
// claims and the userinfo endpoint are fallbacks for other deployments.
func (s *Server) thaidPID(ctx context.Context, code string) (string, error) {
	form := url.Values{
		"grant_type":   {"authorization_code"},
		"code":         {code},
		"redirect_uri": {s.thaidRedirect()},
	}
	req, err := http.NewRequestWithContext(ctx, "POST", s.thaidBase()+"/api/v2/oauth2/token/", strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	req.SetBasicAuth(s.Cfg.ThaIDClientID, s.Cfg.ThaIDClientSecret)
	tok, err := thaidJSON(req)
	if err != nil {
		return "", fmt.Errorf("token: %w", err)
	}
	if pid := claimString(tok, "pid"); pid != "" {
		return pid, nil
	}
	// The id_token came straight from the token endpoint over TLS, which OpenID
	// Connect Core 3.1.3.7 accepts in place of checking its signature.
	if idt := claimString(tok, "id_token"); idt != "" {
		if parts := strings.Split(idt, "."); len(parts) == 3 {
			if raw, err := base64.RawURLEncoding.DecodeString(parts[1]); err == nil {
				var claims map[string]any
				if json.Unmarshal(raw, &claims) == nil {
					if pid := claimString(claims, "pid"); pid != "" {
						return pid, nil
					}
				}
			}
		}
	}
	if at := claimString(tok, "access_token"); at != "" {
		req, err := http.NewRequestWithContext(ctx, "GET", s.thaidBase()+"/api/v2/oauth2/userinfo/", nil)
		if err != nil {
			return "", err
		}
		req.Header.Set("Authorization", "Bearer "+at)
		req.Header.Set("Accept", "application/json")
		info, err := thaidJSON(req)
		if err != nil {
			return "", fmt.Errorf("userinfo: %w", err)
		}
		if pid := claimString(info, "pid"); pid != "" {
			return pid, nil
		}
	}
	return "", errors.New("no pid in the ThaID response (is the pid scope approved for this client?)")
}

func thaidJSON(req *http.Request) (map[string]any, error) {
	resp, err := thaidHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != 200 {
		// Error bodies carry only an error code and description, never personal data.
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, clip(string(body), 200))
	}
	var out map[string]any
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("not JSON: %w", err)
	}
	return out, nil
}

func claimString(m map[string]any, k string) string {
	switch v := m[k].(type) {
	case string:
		return v
	case json.Number:
		return v.String()
	case float64:
		return fmt.Sprintf("%.0f", v)
	}
	return ""
}
