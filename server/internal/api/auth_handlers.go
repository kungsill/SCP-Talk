package api

import (
	"context"
	"database/sql"
	"net/http"
	"net/mail"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

type userDTO struct {
	ID          string  `json:"id"`
	Email       string  `json:"email"`
	DisplayName string  `json:"displayName"`
	Phone       string  `json:"phone"`
	Title       string  `json:"title"`
	AvatarID    *string `json:"avatarFileId"`
	CreatedAt   int64   `json:"createdAt"`
	Online      bool    `json:"online"`
	// Only on the user's own record: they still use a temporary password.
	MustChangePassword bool `json:"mustChangePassword,omitempty"`
	Superadmin         bool `json:"superadmin,omitempty"`
	// Only on the user's own record: the terms/privacy version they accepted.
	TermsVersion    string `json:"termsVersion,omitempty"`
	TermsAcceptedAt *int64 `json:"termsAcceptedAt,omitempty"`
}

func (s *Server) loadUser(ctx context.Context, q db.Querier, id string) (*userDTO, error) {
	u := &userDTO{}
	var avatar sql.NullString
	err := q.QueryRow(ctx, `SELECT id, email, display_name, phone, title, avatar_file_id, created_at FROM users WHERE id = ?`, id).
		Scan(&u.ID, &u.Email, &u.DisplayName, &u.Phone, &u.Title, &avatar, &u.CreatedAt)
	if err != nil {
		return nil, err
	}
	if avatar.Valid {
		u.AvatarID = &avatar.String
	}
	u.Email = publicEmail(u.Email)
	if s.Hub != nil {
		u.Online = s.Hub.IsOnline(id)
	}
	return u, nil
}

// loadSelf is loadUser plus what only the user themselves may see.
func (s *Server) loadSelf(ctx context.Context, q db.Querier, id string) (*userDTO, error) {
	u, err := s.loadUser(ctx, q, id)
	if err != nil {
		return nil, err
	}
	var accepted sql.NullInt64
	if err := q.QueryRow(ctx, `SELECT must_change_password, is_superadmin, terms_version, terms_accepted_at FROM users WHERE id = ?`, id).Scan(&u.MustChangePassword, &u.Superadmin, &u.TermsVersion, &accepted); err != nil {
		return nil, err
	}
	if accepted.Valid {
		u.TermsAcceptedAt = &accepted.Int64
	}
	return u, nil
}

// publicEmail hides the internal address given to imported staff without one.
func publicEmail(e string) string {
	if strings.HasPrefix(e, "staff-") && strings.HasSuffix(e, "@scp.local") {
		return ""
	}
	return e
}

func normEmail(e string) string { return strings.ToLower(strings.TrimSpace(e)) }

func validatePassword(pw string) error {
	if utf8.RuneCountInString(pw) < 8 {
		return badRequest("รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร")
	}
	if len(pw) > 72 {
		return badRequest("รหัสผ่านยาวเกินไป (สูงสุด 72 ไบต์)")
	}
	var upper, lower, digit, special bool
	for _, c := range pw {
		switch {
		case c >= 'A' && c <= 'Z':
			upper = true
		case c >= 'a' && c <= 'z':
			lower = true
		case c >= '0' && c <= '9':
			digit = true
		case c > ' ' && !unicode.IsLetter(c) && !unicode.IsNumber(c):
			special = true
		}
	}
	if !upper || !lower || !digit || !special {
		return badRequest("รหัสผ่านต้องมีตัวพิมพ์ใหญ่ ตัวพิมพ์เล็ก ตัวเลข และอักขระพิเศษ")
	}
	return nil
}

type tokenResp struct {
	AccessToken  string   `json:"accessToken"`
	RefreshToken string   `json:"refreshToken,omitempty"` // empty for web sessions (cookie)
	ExpiresAt    int64    `json:"expiresAt"`
	SessionID    string   `json:"sessionId"`
	User         *userDTO `json:"user"`
}

func (s *Server) issueSession(ctx context.Context, q db.Querier, r *http.Request, userID, device, platform string) (*tokenResp, error) {
	refresh, hash, err := auth.NewRefreshToken()
	if err != nil {
		return nil, err
	}
	sid := newID()
	t := now()
	if _, err := q.Exec(ctx, `INSERT INTO sessions (id, user_id, refresh_hash, device_name, platform, ip, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		sid, userID, hash, clip(device, 100), clip(platform, 30), s.clientIP(r), t, t, time.Now().Add(s.Cfg.RefreshTTL).UnixMilli()); err != nil {
		return nil, err
	}
	access, exp, err := s.Signer.Issue(userID, sid)
	if err != nil {
		return nil, err
	}
	u, err := s.loadSelf(ctx, q, userID)
	if err != nil {
		return nil, err
	}
	return &tokenResp{AccessToken: access, RefreshToken: refresh, ExpiresAt: exp.UnixMilli(), SessionID: sid, User: u}, nil
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

type registerInput struct {
	Email       string `json:"email"`
	Password    string `json:"password"`
	DisplayName string `json:"displayName"`
	InviteCode  string `json:"inviteCode"`
	DeviceName  string `json:"deviceName"`
	Platform    string `json:"platform"`
}

func (s *Server) register(w http.ResponseWriter, r *http.Request) error {
	var in registerInput
	if err := decode(r, &in); err != nil {
		return err
	}
	resp, err := s.registerUser(r, in)
	if err != nil {
		return err
	}
	writeJSON(w, 201, resp)
	return nil
}

// registerUser creates an account (optionally joining an org by invite code) and opens a session.
func (s *Server) registerUser(r *http.Request, in registerInput) (*tokenResp, error) {
	if !s.limiter.allow("reg:"+s.clientIP(r), limitPerIP/5) {
		return nil, errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป กรุณารอสักครู่")
	}
	if s.Cfg.RegistrationMode == "closed" {
		return nil, errf(403, "registration_closed", "ปิดรับสมัครสมาชิก กรุณาติดต่อผู้ดูแลระบบ")
	}
	in.Email = normEmail(in.Email)
	if _, err := mail.ParseAddress(in.Email); err != nil || len(in.Email) > 200 {
		return nil, badRequest("อีเมลไม่ถูกต้อง")
	}
	in.DisplayName = clip(in.DisplayName, 80)
	if in.DisplayName == "" {
		return nil, badRequest("กรุณาระบุชื่อที่แสดง")
	}
	if err := validatePassword(in.Password); err != nil {
		return nil, err
	}
	in.InviteCode = strings.ToUpper(strings.TrimSpace(in.InviteCode))
	if s.Cfg.RegistrationMode == "invite" && in.InviteCode == "" {
		return nil, badRequest("ต้องใช้รหัสเชิญขององค์กรในการสมัคร")
	}
	hash, err := auth.HashPassword(in.Password)
	if err != nil {
		return nil, err
	}
	var resp *tokenResp
	err = s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		ctx := r.Context()
		var orgID string
		if in.InviteCode != "" {
			if err := tx.QueryRow(ctx, `SELECT id FROM organizations WHERE invite_code = ?`, in.InviteCode).Scan(&orgID); err != nil {
				if err == sql.ErrNoRows {
					return badRequest("รหัสเชิญไม่ถูกต้อง")
				}
				return err
			}
		}
		uid := newID()
		t := now()
		if _, err := tx.Exec(ctx, `INSERT INTO users (id, email, password_hash, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
			uid, in.Email, hash, in.DisplayName, t, t); err != nil {
			if db.IsUniqueViolation(err) {
				return errf(409, "email_taken", "อีเมลนี้ถูกใช้งานแล้ว")
			}
			return err
		}
		if orgID != "" {
			if _, err := tx.Exec(ctx, `INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)`, orgID, uid, t); err != nil {
				return err
			}
		}
		var err error
		resp, err = s.issueSession(ctx, tx, r, uid, in.DeviceName, in.Platform)
		if err != nil {
			return err
		}
		r = r.WithContext(context.WithValue(ctx, ctxUser, uid))
		s.audit(ctx, tx, r, orgID, "user.register", uid, in.Email)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return resp, nil
}

type loginInput struct {
	Email      string `json:"email"`
	Password   string `json:"password"`
	DeviceName string `json:"deviceName"`
	Platform   string `json:"platform"`
	Code       string `json:"code"`
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) error {
	var in loginInput
	if err := decode(r, &in); err != nil {
		return err
	}
	resp, err := s.passwordLogin(r, in)
	if err != nil {
		return err
	}
	writeJSON(w, 200, resp)
	return nil
}

// passwordLogin verifies credentials and MFA, then opens a session.
func (s *Server) passwordLogin(r *http.Request, in loginInput) (*tokenResp, error) {
	// The identifier is an email or a 13-digit national ID. A national ID is
	// only ever handled as its HMAC; logs and limits see a short prefix of it.
	col, ident, shown := "email", normEmail(in.Email), normEmail(in.Email)
	digits, byID := auth.NormalizeNationalID(in.Email)
	if byID {
		col, ident = "login_key", auth.LoginKey(s.Cfg.NationalIDKey(), digits)
		shown = "national-id:" + ident[:12]
	}
	if !s.limiter.allow("login:"+s.clientIP(r), limitPerIP) || !s.limiter.allow("login:"+shown, limitPerAccount) {
		return nil, errf(429, "rate_limited", "พยายามเข้าสู่ระบบบ่อยเกินไป กรุณารอ 1 นาที")
	}
	var uid, hash string
	var disabled, mustChange bool
	var tempExpires sql.NullInt64
	err := s.DB.QueryRow(r.Context(), `SELECT id, password_hash, disabled, must_change_password, initial_password_expires_at FROM users WHERE `+col+` = ?`, ident).
		Scan(&uid, &hash, &disabled, &mustChange, &tempExpires)
	if err == sql.ErrNoRows {
		auth.BurnPasswordCheck(in.Password)
		s.audit(r.Context(), s.DB, r, "", "auth.login_failed", "", shown)
		return nil, errf(401, "invalid_credentials", "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง")
	}
	if err != nil {
		return nil, err
	}
	if !auth.CheckPassword(hash, in.Password) {
		s.audit(r.Context(), s.DB, r, "", "auth.login_failed", uid, shown)
		return nil, errf(401, "invalid_credentials", "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง")
	}
	if disabled {
		return nil, errf(403, "account_disabled", "บัญชีนี้ถูกระงับการใช้งาน")
	}
	if mustChange && tempExpires.Valid && tempExpires.Int64 < now() {
		s.audit(r.Context(), s.DB, r, "", "auth.initial_password_expired", uid, "")
		return nil, errf(403, "initial_password_expired", "รหัสผ่านเริ่มต้นหมดอายุแล้ว กรุณาติดต่อ HRD เพื่อรีเซ็ตรหัสผ่าน")
	}
	if err := s.checkMFA(r, uid, in.Code); err != nil {
		return nil, err
	}
	if byID {
		// Kept sealed for the online-training records, which are keyed by it.
		if sealed, err := auth.SealNationalID(s.Cfg.NationalIDKey(), digits); err == nil {
			_, _ = s.DB.Exec(r.Context(), `UPDATE users SET national_id_enc = ? WHERE id = ? AND national_id_enc IS NULL`, sealed, uid)
		}
	}
	resp, err := s.issueSession(r.Context(), s.DB, r, uid, in.DeviceName, in.Platform)
	if err != nil {
		return nil, err
	}
	s.audit(r.Context(), s.DB, r.WithContext(context.WithValue(r.Context(), ctxUser, uid)), "", "auth.login", resp.SessionID, in.Platform)
	return resp, nil
}

// refresh rotates the refresh token. Presenting an already-rotated token
// (possible theft) revokes the session.
func (s *Server) refresh(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		RefreshToken string `json:"refreshToken"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	resp, err := s.rotateRefresh(r, in.RefreshToken)
	if err != nil {
		return err
	}
	writeJSON(w, 200, resp)
	return nil
}

func (s *Server) rotateRefresh(r *http.Request, token string) (*tokenResp, error) {
	if !s.limiter.allow("refresh:"+s.clientIP(r), limitPerIP*4) {
		return nil, errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	if token == "" {
		return nil, errUnauthorized
	}
	h := auth.HashToken(token)
	ctx := r.Context()
	// Reuse of an already-rotated token signals theft: revoke that session.
	// Done outside the rotation transaction so the revocation is committed.
	var reusedSid, reusedUid string
	if s.DB.QueryRow(ctx, `SELECT id, user_id FROM sessions WHERE prev_refresh_hash = ?`, h).Scan(&reusedSid, &reusedUid) == nil {
		if _, err := s.DB.Exec(ctx, `UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, now(), reusedSid); err != nil {
			return nil, err
		}
		s.audit(ctx, s.DB, r, "", "auth.refresh_reuse_detected", reusedSid, reusedUid)
		s.kickSession(ctx, reusedUid, reusedSid)
		return nil, errUnauthorized
	}
	var resp *tokenResp
	err := s.DB.InTx(ctx, func(tx *db.Tx) error {
		var sid, uid string
		var revoked sql.NullInt64
		var expires int64
		err := tx.QueryRow(ctx, `SELECT id, user_id, revoked_at, expires_at FROM sessions WHERE refresh_hash = ?`, h).Scan(&sid, &uid, &revoked, &expires)
		if err == sql.ErrNoRows {
			return errUnauthorized
		}
		if err != nil {
			return err
		}
		if revoked.Valid || expires < now() {
			return errUnauthorized
		}
		var disabled bool
		if err := tx.QueryRow(ctx, `SELECT disabled FROM users WHERE id = ?`, uid).Scan(&disabled); err != nil || disabled {
			return errUnauthorized
		}
		newTok, newHash, err := auth.NewRefreshToken()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE sessions SET refresh_hash = ?, prev_refresh_hash = ?, last_used_at = ?, ip = ?, expires_at = ? WHERE id = ?`,
			newHash, h, now(), s.clientIP(r), time.Now().Add(s.Cfg.RefreshTTL).UnixMilli(), sid); err != nil {
			return err
		}
		access, exp, err := s.Signer.Issue(uid, sid)
		if err != nil {
			return err
		}
		u, err := s.loadSelf(ctx, tx, uid)
		if err != nil {
			return err
		}
		resp = &tokenResp{AccessToken: access, RefreshToken: newTok, ExpiresAt: exp.UnixMilli(), SessionID: sid, User: u}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return resp, nil
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) error {
	if _, err := s.DB.Exec(r.Context(), `UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, now(), sessionID(r)); err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, "", "auth.logout", sessionID(r), "")
	s.kickSession(r.Context(), userID(r), sessionID(r))
	w.WriteHeader(204)
	return nil
}

func (s *Server) getMe(w http.ResponseWriter, r *http.Request) error {
	u, err := s.loadSelf(r.Context(), s.DB, userID(r))
	if err != nil {
		return err
	}
	writeJSON(w, 200, u)
	return nil
}

func (s *Server) getUser(w http.ResponseWriter, r *http.Request) error {
	target := r.PathValue("id")
	if target != userID(r) {
		// Only users who share an organization or a conversation may see each other.
		var n int
		if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM org_members a JOIN org_members b ON a.org_id = b.org_id
			WHERE a.user_id = ? AND b.user_id = ? AND a.status = 'active' AND b.status = 'active'`, userID(r), target).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if err := s.DB.QueryRow(r.Context(), `SELECT COUNT(*) FROM conversation_members a JOIN conversation_members b ON a.conversation_id = b.conversation_id
				WHERE a.user_id = ? AND b.user_id = ?`, userID(r), target).Scan(&n); err != nil {
				return err
			}
		}
		if n == 0 {
			return errNotFound
		}
	}
	u, err := s.loadUser(r.Context(), s.DB, target)
	if err != nil {
		return err
	}
	writeJSON(w, 200, u)
	return nil
}

func (s *Server) updateMe(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		DisplayName *string `json:"displayName"`
		Phone       *string `json:"phone"`
		Title       *string `json:"title"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	ctx := r.Context()
	if in.DisplayName != nil {
		v := clip(*in.DisplayName, 80)
		if v == "" {
			return badRequest("กรุณาระบุชื่อที่แสดง")
		}
		if _, err := s.DB.Exec(ctx, `UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?`, v, now(), userID(r)); err != nil {
			return err
		}
	}
	if in.Phone != nil {
		if _, err := s.DB.Exec(ctx, `UPDATE users SET phone = ?, updated_at = ? WHERE id = ?`, clip(*in.Phone, 30), now(), userID(r)); err != nil {
			return err
		}
	}
	if in.Title != nil {
		if _, err := s.DB.Exec(ctx, `UPDATE users SET title = ?, updated_at = ? WHERE id = ?`, clip(*in.Title, 80), now(), userID(r)); err != nil {
			return err
		}
	}
	return s.getMe(w, r)
}

func (s *Server) changePassword(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("pw:"+userID(r), limitPerAccount) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	var hash string
	if err := s.DB.QueryRow(r.Context(), `SELECT password_hash FROM users WHERE id = ?`, userID(r)).Scan(&hash); err != nil {
		return err
	}
	if !auth.CheckPassword(hash, in.CurrentPassword) {
		return errf(400, "wrong_password", "รหัสผ่านปัจจุบันไม่ถูกต้อง")
	}
	if err := validatePassword(in.NewPassword); err != nil {
		return err
	}
	if in.NewPassword == in.CurrentPassword {
		return badRequest("รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม")
	}
	nh, err := auth.HashPassword(in.NewPassword)
	if err != nil {
		return err
	}
	ctx := r.Context()
	var others []string
	err = s.DB.InTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = ?, must_change_password = FALSE, initial_password_expires_at = NULL, updated_at = ? WHERE id = ?`, nh, now(), userID(r)); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT id FROM sessions WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`, userID(r), sessionID(r))
		if err != nil {
			return err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			others = append(others, id)
		}
		rows.Close()
		if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`, now(), userID(r), sessionID(r)); err != nil {
			return err
		}
		s.audit(ctx, tx, r, "", "auth.password_changed", userID(r), "")
		return nil
	})
	if err != nil {
		return err
	}
	for _, sid := range others {
		s.kickSession(ctx, userID(r), sid)
	}
	w.WriteHeader(204)
	return nil
}

func (s *Server) listSessions(w http.ResponseWriter, r *http.Request) error {
	rows, err := s.DB.Query(r.Context(), `SELECT id, device_name, platform, ip, created_at, last_used_at FROM sessions
		WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_used_at DESC`, userID(r), now())
	if err != nil {
		return err
	}
	defer rows.Close()
	type sess struct {
		ID         string `json:"id"`
		DeviceName string `json:"deviceName"`
		Platform   string `json:"platform"`
		IP         string `json:"ip"`
		CreatedAt  int64  `json:"createdAt"`
		LastUsedAt int64  `json:"lastUsedAt"`
		Current    bool   `json:"current"`
	}
	out := []sess{}
	for rows.Next() {
		var x sess
		if err := rows.Scan(&x.ID, &x.DeviceName, &x.Platform, &x.IP, &x.CreatedAt, &x.LastUsedAt); err != nil {
			return err
		}
		x.Current = x.ID == sessionID(r)
		out = append(out, x)
	}
	writeJSON(w, 200, out)
	return rows.Err()
}

func (s *Server) revokeSession(w http.ResponseWriter, r *http.Request) error {
	sid := r.PathValue("id")
	res, err := s.DB.Exec(r.Context(), `UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL`, now(), sid, userID(r))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return errNotFound
	}
	s.audit(r.Context(), s.DB, r, "", "auth.session_revoked", sid, "")
	s.kickSession(r.Context(), userID(r), sid)
	w.WriteHeader(204)
	return nil
}
