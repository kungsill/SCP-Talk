package api

import (
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"html"
	"net/http"
	"net/url"
	"strings"
	"time"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

// OAuth 2.1 for AI apps that connect to the meeting site's /mcp (the way the
// MCP spec asks: protected-resource metadata, authorization-server metadata,
// dynamic client registration, authorization code with PKCE S256, public
// clients, rotating refresh tokens). The person approves on the meeting site
// while signed in with their own SCP Talk account; the token they hand the app
// works at /mcp only and only for meetings that person can see.

const (
	oauthRequestTTL = 10 * time.Minute
	oauthCodeTTL    = 5 * time.Minute
	mcpAccessTTL    = time.Hour
	mcpRefreshTTL   = 30 * 24 * time.Hour
	oauthScope      = "meetings"
)

// meetingBase is the meeting site's address; empty turns the AI connection off.
func (s *Server) meetingBase() string { return s.Cfg.MeetingURL }

func (s *Server) mcpResourceMeta() string {
	return s.meetingBase() + "/.well-known/oauth-protected-resource"
}

// oauthCORS lets browser-based MCP clients reach the token and MCP endpoints;
// they carry bearer tokens, never cookies, so any origin may.
func oauthCORS(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version")
	h.Set("Access-Control-Expose-Headers", "WWW-Authenticate, Mcp-Session-Id")
	h.Set("Access-Control-Max-Age", "600")
}

func (s *Server) oauthPreflight(w http.ResponseWriter, r *http.Request) error {
	oauthCORS(w)
	w.WriteHeader(204)
	return nil
}

func (s *Server) requireMeetingSite() error {
	if s.meetingBase() == "" {
		return errNotFound
	}
	return nil
}

// GET /.well-known/oauth-protected-resource (RFC 9728)
func (s *Server) protectedResourceMeta(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireMeetingSite(); err != nil {
		return err
	}
	oauthCORS(w)
	writeJSON(w, 200, map[string]any{
		"resource":                 s.meetingBase() + "/mcp",
		"authorization_servers":    []string{s.meetingBase()},
		"bearer_methods_supported": []string{"header"},
		"scopes_supported":         []string{oauthScope},
		"resource_name":            "SCP Meeting",
	})
	return nil
}

// GET /.well-known/oauth-authorization-server (RFC 8414)
func (s *Server) authServerMeta(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireMeetingSite(); err != nil {
		return err
	}
	b := s.meetingBase()
	oauthCORS(w)
	writeJSON(w, 200, map[string]any{
		"issuer":                                b,
		"authorization_endpoint":                b + "/oauth/authorize",
		"token_endpoint":                        b + "/oauth/token",
		"registration_endpoint":                 b + "/oauth/register",
		"response_types_supported":              []string{"code"},
		"grant_types_supported":                 []string{"authorization_code", "refresh_token"},
		"code_challenge_methods_supported":      []string{"S256"},
		"token_endpoint_auth_methods_supported": []string{"none"},
		"scopes_supported":                      []string{oauthScope},
	})
	return nil
}

func oauthError(w http.ResponseWriter, status int, code, desc string) error {
	oauthCORS(w)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, status, map[string]string{"error": code, "error_description": desc})
	return nil
}

// validRedirect accepts https addresses, and http only on this computer (apps
// that listen on localhost for the answer).
func validRedirect(raw string) bool {
	if len(raw) > 500 {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.Fragment != "" || u.User != nil {
		return false
	}
	return u.Scheme == "https" || (u.Scheme == "http" && isLoopbackHost(u.Hostname()))
}

func isLoopbackHost(h string) bool {
	return h == "localhost" || h == "127.0.0.1" || h == "::1"
}

// POST /oauth/register (RFC 7591): an AI app introduces itself.
func (s *Server) oauthRegister(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireMeetingSite(); err != nil {
		return err
	}
	if !s.limiter.allow("oauth-reg:"+s.clientIP(r), 10) {
		return oauthError(w, 429, "slow_down", "too many registrations")
	}
	var in struct {
		ClientName   string   `json:"client_name"`
		RedirectURIs []string `json:"redirect_uris"`
		AuthMethod   string   `json:"token_endpoint_auth_method"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&in); err != nil {
		return oauthError(w, 400, "invalid_client_metadata", "body must be JSON")
	}
	if len(in.RedirectURIs) == 0 || len(in.RedirectURIs) > 5 {
		return oauthError(w, 400, "invalid_redirect_uri", "give 1 to 5 redirect_uris")
	}
	for _, u := range in.RedirectURIs {
		if !validRedirect(u) {
			return oauthError(w, 400, "invalid_redirect_uri", "redirect_uris must be https (http only for localhost)")
		}
	}
	if in.AuthMethod != "" && in.AuthMethod != "none" {
		return oauthError(w, 400, "invalid_client_metadata", "only public clients (token_endpoint_auth_method none) are supported")
	}
	name := cleanSpeech(in.ClientName, 80)
	if name == "" {
		name = "แอป AI"
	}
	uris, _ := json.Marshal(in.RedirectURIs)
	id := newID()
	at := now()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO oauth_clients (id, name, redirect_uris, ip, created_at) VALUES (?, ?, ?, ?, ?)`, id, name, string(uris), s.clientIP(r), at); err != nil {
		return err
	}
	oauthCORS(w)
	writeJSON(w, 201, map[string]any{
		"client_id": id, "client_name": name, "redirect_uris": in.RedirectURIs, "client_id_issued_at": at / 1000,
		"token_endpoint_auth_method": "none", "grant_types": []string{"authorization_code", "refresh_token"}, "response_types": []string{"code"},
	})
	return nil
}

type oauthClient struct {
	ID, Name  string
	Redirects []string
}

func (s *Server) oauthClientByID(r *http.Request, id string) (*oauthClient, error) {
	c := &oauthClient{ID: id}
	var uris string
	if err := s.DB.QueryRow(r.Context(), `SELECT name, redirect_uris FROM oauth_clients WHERE id = ?`, id).Scan(&c.Name, &uris); err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(uris), &c.Redirects)
	return c, nil
}

func (c *oauthClient) allows(redirect string) bool {
	for _, u := range c.Redirects {
		if u == redirect {
			return true
		}
	}
	return false
}

func withQuery(base string, q url.Values) string {
	sep := "?"
	if strings.Contains(base, "?") {
		sep = "&"
	}
	return base + sep + q.Encode()
}

func oauthPage(w http.ResponseWriter, status int, msg string) error {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, err := w.Write([]byte(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>SCP Meeting</title><body style="font-family:sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem"><h1>เชื่อมต่อไม่ได้</h1><p>` + html.EscapeString(msg) + `</p></body>`))
	return err
}

// GET /oauth/authorize: checks the app's request, keeps it for ten minutes and
// sends the person to the meeting site's page that asks them to allow it.
func (s *Server) oauthAuthorize(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireMeetingSite(); err != nil {
		return err
	}
	if !s.limiter.allow("oauth-auth:"+s.clientIP(r), 60) {
		return oauthPage(w, 429, "ส่งคำขอบ่อยเกินไป รอสักครู่แล้วลองใหม่")
	}
	q := r.URL.Query()
	c, err := s.oauthClientByID(r, q.Get("client_id"))
	if err != nil {
		return oauthPage(w, 400, "ไม่รู้จักแอปนี้ (client_id) ให้ลบการเชื่อมต่อในแอป AI แล้วเพิ่มใหม่")
	}
	redirect := q.Get("redirect_uri")
	if redirect == "" && len(c.Redirects) == 1 {
		redirect = c.Redirects[0]
	}
	if !c.allows(redirect) {
		return oauthPage(w, 400, "ที่อยู่ส่งกลับ (redirect_uri) ไม่ตรงกับที่แอปลงทะเบียนไว้")
	}
	back := func(code, desc string) error {
		v := url.Values{"error": {code}, "error_description": {desc}}
		if st := q.Get("state"); st != "" {
			v.Set("state", st)
		}
		http.Redirect(w, r, withQuery(redirect, v), http.StatusFound)
		return nil
	}
	if q.Get("response_type") != "code" {
		return back("unsupported_response_type", "only response_type=code")
	}
	challenge := q.Get("code_challenge")
	if challenge == "" || q.Get("code_challenge_method") != "S256" || len(challenge) < 43 || len(challenge) > 128 {
		return back("invalid_request", "PKCE with code_challenge_method=S256 is required")
	}
	if res := q.Get("resource"); res != "" && strings.TrimRight(res, "/") != s.meetingBase()+"/mcp" && strings.TrimRight(res, "/") != s.meetingBase() {
		return back("invalid_target", "unknown resource")
	}
	state := q.Get("state")
	if len(state) > 500 {
		return back("invalid_request", "state too long")
	}
	id := randomToken()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO oauth_requests (id, client_id, redirect_uri, state, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
		id, c.ID, redirect, state, challenge, time.Now().Add(oauthRequestTTL).UnixMilli()); err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	http.Redirect(w, r, s.meetingBase()+"/connect?req="+url.QueryEscape(id), http.StatusFound)
	return nil
}

type oauthPending struct {
	ClientID, ClientName, Redirect, State, Challenge string
}

func (s *Server) pendingRequest(r *http.Request, q db.Querier, id string) (*oauthPending, error) {
	p := &oauthPending{}
	err := q.QueryRow(r.Context(), `SELECT q.client_id, c.name, q.redirect_uri, q.state, q.code_challenge FROM oauth_requests q JOIN oauth_clients c ON c.id = q.client_id
		WHERE q.id = ? AND q.expires_at > ?`, id, now()).Scan(&p.ClientID, &p.ClientName, &p.Redirect, &p.State, &p.Challenge)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errf(404, "request_expired", "คำขอเชื่อมต่อหมดอายุแล้ว กลับไปกดเชื่อมต่อในแอป AI อีกครั้ง")
	}
	return p, err
}

// GET /api/v1/oauth/requests/{id}: what the consent page shows.
func (s *Server) getOAuthRequest(w http.ResponseWriter, r *http.Request) error {
	p, err := s.pendingRequest(r, s.DB, r.PathValue("rid"))
	if err != nil {
		return err
	}
	host := p.Redirect
	if u, err := url.Parse(p.Redirect); err == nil {
		host = u.Host
	}
	writeJSON(w, 200, map[string]string{"clientName": p.ClientName, "redirectHost": host})
	return nil
}

// POST /api/v1/oauth/requests/{id} {approve}: the signed-in person allows or
// refuses; the answer is where the browser goes next (back to the app).
func (s *Server) decideOAuthRequest(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Approve bool `json:"approve"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	var p *oauthPending
	code := ""
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		var err error
		if p, err = s.pendingRequest(r, tx, r.PathValue("rid")); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM oauth_requests WHERE id = ?`, r.PathValue("rid")); err != nil {
			return err
		}
		if !in.Approve {
			return nil
		}
		code = randomToken()
		_, err = tx.Exec(ctx, `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
			auth.HashToken(code), p.ClientID, userID(r), p.Redirect, p.Challenge, time.Now().Add(oauthCodeTTL).UnixMilli())
		return err
	})
	if err != nil {
		return err
	}
	v := url.Values{}
	if in.Approve {
		v.Set("code", code)
		s.audit(ctx, s.DB, r, "", "mcp.connect_approved", p.ClientID, p.ClientName)
	} else {
		v.Set("error", "access_denied")
	}
	if p.State != "" {
		v.Set("state", p.State)
	}
	v.Set("iss", s.meetingBase())
	writeJSON(w, 200, map[string]string{"redirect": withQuery(p.Redirect, v)})
	return nil
}

func pkceOK(verifier, challenge string) bool {
	if len(verifier) < 43 || len(verifier) > 128 {
		return false
	}
	sum := sha256.Sum256([]byte(verifier))
	return subtle.ConstantTimeCompare([]byte(base64.RawURLEncoding.EncodeToString(sum[:])), []byte(challenge)) == 1
}

type mcpTokenPair struct {
	access, refresh string
}

func (s *Server) issueMCPTokens(r *http.Request, q db.Querier, tokenID, clientID, uid string) (*mcpTokenPair, error) {
	t := &mcpTokenPair{access: "mcp_" + randomToken(), refresh: "mcpr_" + randomToken()}
	at := time.Now()
	ctx := r.Context()
	if tokenID == "" {
		_, err := q.Exec(ctx, `INSERT INTO mcp_tokens (id, client_id, user_id, access_hash, refresh_hash, access_expires_at, refresh_expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			newID(), clientID, uid, auth.HashToken(t.access), auth.HashToken(t.refresh), at.Add(mcpAccessTTL).UnixMilli(), at.Add(mcpRefreshTTL).UnixMilli(), at.UnixMilli())
		return t, err
	}
	_, err := q.Exec(ctx, `UPDATE mcp_tokens SET access_hash = ?, refresh_hash = ?, access_expires_at = ?, refresh_expires_at = ? WHERE id = ?`,
		auth.HashToken(t.access), auth.HashToken(t.refresh), at.Add(mcpAccessTTL).UnixMilli(), at.Add(mcpRefreshTTL).UnixMilli(), tokenID)
	return t, err
}

// POST /oauth/token: code (with the PKCE verifier) or refresh token in, tokens out.
func (s *Server) oauthToken(w http.ResponseWriter, r *http.Request) error {
	if err := s.requireMeetingSite(); err != nil {
		return err
	}
	if !s.limiter.allow("oauth-token:"+s.clientIP(r), 60) {
		return oauthError(w, 429, "slow_down", "too many requests")
	}
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	if err := r.ParseForm(); err != nil {
		return oauthError(w, 400, "invalid_request", "form body expected")
	}
	ctx := r.Context()
	clientID := r.PostForm.Get("client_id")
	var uid, tokenID string
	switch r.PostForm.Get("grant_type") {
	case "authorization_code":
		h := auth.HashToken(r.PostForm.Get("code"))
		var codeClient, redirect, challenge string
		err := s.DB.InTx(ctx, func(tx *db.Tx) error {
			res, err := tx.Exec(ctx, `UPDATE oauth_codes SET consumed = TRUE WHERE code_hash = ? AND consumed = FALSE AND expires_at > ?`, h, now())
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n != 1 {
				return errNotFound
			}
			return tx.QueryRow(ctx, `SELECT client_id, user_id, redirect_uri, code_challenge FROM oauth_codes WHERE code_hash = ?`, h).Scan(&codeClient, &uid, &redirect, &challenge)
		})
		if errors.Is(err, errNotFound) {
			return oauthError(w, 400, "invalid_grant", "the code is wrong, used or expired")
		}
		if err != nil {
			return err
		}
		if clientID != codeClient || (r.PostForm.Get("redirect_uri") != "" && r.PostForm.Get("redirect_uri") != redirect) {
			return oauthError(w, 400, "invalid_grant", "client_id or redirect_uri does not match")
		}
		if !pkceOK(r.PostForm.Get("code_verifier"), challenge) {
			return oauthError(w, 400, "invalid_grant", "code_verifier does not match")
		}
	case "refresh_token":
		var revoked sql.NullInt64
		var expires int64
		var tokClient string
		err := s.DB.QueryRow(ctx, `SELECT id, client_id, user_id, refresh_expires_at, revoked_at FROM mcp_tokens WHERE refresh_hash = ?`, auth.HashToken(r.PostForm.Get("refresh_token"))).
			Scan(&tokenID, &tokClient, &uid, &expires, &revoked)
		if err != nil || revoked.Valid || expires < now() || (clientID != "" && clientID != tokClient) {
			return oauthError(w, 400, "invalid_grant", "the refresh token is wrong, revoked or expired")
		}
		clientID = tokClient
	default:
		return oauthError(w, 400, "unsupported_grant_type", "use authorization_code or refresh_token")
	}
	var disabled bool
	if err := s.DB.QueryRow(ctx, `SELECT disabled FROM users WHERE id = ?`, uid).Scan(&disabled); err != nil || disabled {
		return oauthError(w, 400, "invalid_grant", "the account is not active")
	}
	t, err := s.issueMCPTokens(r, s.DB, tokenID, clientID, uid)
	if err != nil {
		return err
	}
	oauthCORS(w)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{
		"access_token": t.access, "token_type": "Bearer", "expires_in": int(mcpAccessTTL.Seconds()),
		"refresh_token": t.refresh, "scope": oauthScope,
	})
	return nil
}

// mcpCaller is who an /mcp request acts for.
type mcpCaller struct {
	UserID, ClientName string
}

// mcpAuth checks the bearer token; a missing or bad one gets the 401 that
// tells the app where to sign in (RFC 9728 resource_metadata).
func (s *Server) mcpAuth(w http.ResponseWriter, r *http.Request) (*mcpCaller, bool) {
	tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	c := &mcpCaller{}
	var id string
	var disabled bool
	if tok != "" && strings.HasPrefix(tok, "mcp_") {
		err := s.DB.QueryRow(r.Context(), `SELECT t.id, t.user_id, c.name, u.disabled FROM mcp_tokens t JOIN oauth_clients c ON c.id = t.client_id JOIN users u ON u.id = t.user_id
			WHERE t.access_hash = ? AND t.revoked_at IS NULL AND t.access_expires_at > ?`, auth.HashToken(tok), now()).Scan(&id, &c.UserID, &c.ClientName, &disabled)
		if err == nil && !disabled {
			_, _ = s.DB.Exec(r.Context(), `UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?`, now(), id)
			return c, true
		}
	}
	oauthCORS(w)
	v := `Bearer resource_metadata="` + s.mcpResourceMeta() + `"`
	if tok != "" {
		v += `, error="invalid_token"`
	}
	w.Header().Set("WWW-Authenticate", v)
	writeJSON(w, 401, map[string]string{"error": "unauthorized", "error_description": "sign in to SCP Meeting first"})
	return nil, false
}

type mcpConnection struct {
	ID         string `json:"id"`
	ClientName string `json:"clientName"`
	CreatedAt  int64  `json:"createdAt"`
	LastUsedAt *int64 `json:"lastUsedAt,omitempty"`
}

// GET /api/v1/mcp/connections: the AI apps this person has connected.
func (s *Server) listMCPConnections(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.DB.Query(r.Context(), `SELECT t.id, c.name, t.created_at, t.last_used_at FROM mcp_tokens t JOIN oauth_clients c ON c.id = t.client_id
		WHERE t.user_id = ? AND t.revoked_at IS NULL AND t.refresh_expires_at > ? ORDER BY t.created_at DESC`, userID(r), now())
	if err != nil {
		return err
	}
	defer rows.Close()
	out := []mcpConnection{}
	for rows.Next() {
		var c mcpConnection
		var last sql.NullInt64
		if err := rows.Scan(&c.ID, &c.ClientName, &c.CreatedAt, &last); err != nil {
			return err
		}
		if last.Valid {
			c.LastUsedAt = &last.Int64
		}
		out = append(out, c)
	}
	writeJSON(w, 200, map[string]any{"connections": out, "mcpUrl": s.mcpURL()})
	return rows.Err()
}

func (s *Server) mcpURL() string {
	if s.meetingBase() == "" {
		return ""
	}
	return s.meetingBase() + "/mcp"
}

// DELETE /api/v1/mcp/connections/{cid}: cut an app off at once.
func (s *Server) revokeMCPConnection(w http.ResponseWriter, r *http.Request) error {
	res, err := s.DB.Exec(r.Context(), `UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`, now(), r.PathValue("cid"), userID(r))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	s.audit(r.Context(), s.DB, r, "", "mcp.connection_revoked", r.PathValue("cid"), "")
	w.WriteHeader(204)
	return nil
}

// siteOf tells the web app which site it was opened as: "meeting" when the
// request came in on the meeting site's address, otherwise "talk".
func (s *Server) siteOf(r *http.Request) string {
	if s.meetingBase() == "" {
		return "talk"
	}
	u, err := url.Parse(s.meetingBase())
	if err == nil && strings.EqualFold(u.Host, r.Host) {
		return "meeting"
	}
	return "talk"
}
