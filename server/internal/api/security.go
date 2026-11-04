package api

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

func randomToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}
func (s *Server) sealSecret(value string) (string, error) {
	key := sha256.Sum256(append([]byte("scp-totp-v1:"), s.Cfg.JWTSecret...))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return "", err
	}
	a, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	n := make([]byte, a.NonceSize())
	if _, err = rand.Read(n); err != nil {
		return "", err
	}
	return base64.RawStdEncoding.EncodeToString(a.Seal(n, n, []byte(value), nil)), nil
}
func (s *Server) openSecret(value string) (string, error) {
	key := sha256.Sum256(append([]byte("scp-totp-v1:"), s.Cfg.JWTSecret...))
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return "", err
	}
	a, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	b, err := base64.RawStdEncoding.DecodeString(value)
	if err != nil || len(b) < a.NonceSize() {
		return "", fmt.Errorf("invalid secret")
	}
	p, err := a.Open(nil, b[:a.NonceSize()], b[a.NonceSize():], nil)
	return string(p), err
}
func totp(secret string, counter int64) string {
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secret)
	if err != nil {
		return ""
	}
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], uint64(counter))
	mac := hmac.New(sha1.New, key)
	mac.Write(b[:])
	sum := mac.Sum(nil)
	i := sum[len(sum)-1] & 15
	n := binary.BigEndian.Uint32(sum[i:i+4]) & 0x7fffffff
	return fmt.Sprintf("%06d", n%1000000)
}
func totpCounter(secret, code string, t time.Time) int64 {
	if len(code) != 6 {
		return -1
	}
	for d := int64(-1); d <= 1; d++ {
		c := t.Unix()/30 + d
		if subtle.ConstantTimeCompare([]byte(totp(secret, c)), []byte(code)) == 1 {
			return c
		}
	}
	return -1
}

// Verification and replay protection share a transaction across all login paths.
func (s *Server) checkMFA(r *http.Request, uid, code string) error {
	return s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		var enabled bool
		var sealed string
		var last int64
		err := tx.QueryRow(r.Context(), `SELECT enabled, secret, last_counter FROM user_security WHERE user_id = ?`, uid).Scan(&enabled, &sealed, &last)
		if err == sql.ErrNoRows || err == nil && !enabled {
			return nil
		}
		if err != nil {
			return err
		}
		if code == "" {
			return errf(401, "mfa_required", "กรุณาระบุรหัสยืนยันจากแอป Authenticator หรือรหัสสำรอง")
		}
		res, err := tx.Exec(r.Context(), `DELETE FROM mfa_recovery WHERE user_id = ? AND hash = ?`, uid, auth.HashToken(code))
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 1 {
			return nil
		}
		secret, err := s.openSecret(sealed)
		if err != nil {
			return err
		}
		counter := totpCounter(secret, code, time.Now())
		if counter < 0 || counter <= last {
			return errf(401, "invalid_mfa", "รหัสยืนยันไม่ถูกต้องหรือใช้แล้ว")
		}
		res, err = tx.Exec(r.Context(), `UPDATE user_security SET last_counter = ? WHERE user_id = ? AND last_counter < ?`, counter, uid, counter)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return errf(401, "invalid_mfa", "รหัสยืนยันใช้แล้ว")
		}
		return nil
	})
}
func (s *Server) checkPassword(r *http.Request, pw string) error {
	var hash string
	if err := s.DB.QueryRow(r.Context(), `SELECT password_hash FROM users WHERE id = ?`, userID(r)).Scan(&hash); err != nil {
		return err
	}
	if !auth.CheckPassword(hash, pw) {
		return errf(401, "invalid_credentials", "รหัสผ่านไม่ถูกต้อง")
	}
	return nil
}
func (s *Server) securityState(w http.ResponseWriter, r *http.Request) error {
	var enabled bool
	var phone sql.NullString
	err := s.DB.QueryRow(r.Context(), `SELECT enabled, verified_phone FROM user_security WHERE user_id = ?`, userID(r)).Scan(&enabled, &phone)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	writeJSON(w, 200, map[string]any{"mfaEnabled": enabled, "verifiedPhone": phone.String, "smsConfigured": s.Cfg.SMSURL != ""})
	return nil
}
func (s *Server) setupMFA(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Password string `json:"password"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if err := s.checkPassword(r, in.Password); err != nil {
		return err
	}
	if !s.limiter.allow("mfa:"+userID(r), 5) {
		return errf(429, "rate_limited", "กรุณารอ 1 นาที")
	}
	b := make([]byte, 20)
	if _, err := rand.Read(b); err != nil {
		return err
	}
	secret := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString(b)
	sealed, err := s.sealSecret(secret)
	if err != nil {
		return err
	}
	var enabled bool
	_ = s.DB.QueryRow(r.Context(), `SELECT enabled FROM user_security WHERE user_id = ?`, userID(r)).Scan(&enabled)
	if enabled {
		return badRequest("เปิด MFA อยู่แล้ว")
	}
	_, err = s.DB.Exec(r.Context(), `INSERT INTO user_security (user_id,pending_secret) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET pending_secret = excluded.pending_secret WHERE user_security.enabled = FALSE`, userID(r), sealed)
	if err != nil {
		return err
	}
	u, err := s.loadUser(r.Context(), s.DB, userID(r))
	if err != nil {
		return err
	}
	uri := "otpauth://totp/" + url.PathEscape("SCP Talk:"+u.Email) + "?secret=" + secret + "&issuer=SCP%20Talk&algorithm=SHA1&digits=6&period=30"
	writeJSON(w, 200, map[string]string{"secret": secret, "uri": uri})
	return nil
}
func (s *Server) enableMFA(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Code string `json:"code"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("mfa:"+userID(r), 10) {
		return errf(429, "rate_limited", "กรุณารอ 1 นาที")
	}
	codes := []string{}
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		var pending string
		var enabled bool
		if err := tx.QueryRow(r.Context(), `SELECT pending_secret,enabled FROM user_security WHERE user_id = ?`, userID(r)).Scan(&pending, &enabled); err != nil {
			return err
		}
		if enabled || pending == "" {
			return badRequest("กรุณาเริ่มตั้งค่าใหม่")
		}
		secret, err := s.openSecret(pending)
		if err != nil {
			return err
		}
		counter := totpCounter(secret, in.Code, time.Now())
		if counter < 0 {
			return badRequest("รหัสยืนยันไม่ถูกต้อง")
		}
		res, err := tx.Exec(r.Context(), `UPDATE user_security SET secret = pending_secret, pending_secret = '', enabled = TRUE, last_counter = ? WHERE user_id = ? AND enabled = FALSE`, counter, userID(r))
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return badRequest("เปิด MFA อยู่แล้ว")
		}
		for i := 0; i < 8; i++ {
			code := randomToken()[:16]
			if _, err := tx.Exec(r.Context(), `INSERT INTO mfa_recovery (user_id,hash) VALUES (?,?)`, userID(r), auth.HashToken(code)); err != nil {
				return err
			}
			codes = append(codes, code)
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, "", "auth.mfa_enabled", userID(r), "")
	writeJSON(w, 200, map[string]any{"recoveryCodes": codes})
	return nil
}
func (s *Server) disableMFA(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("mfa:"+userID(r), 10) {
		return errf(429, "rate_limited", "กรุณารอ 1 นาที")
	}
	if err := s.checkPassword(r, in.Password); err != nil {
		return err
	}
	if err := s.checkMFA(r, userID(r), in.Code); err != nil {
		return err
	}
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		if _, err := tx.Exec(r.Context(), `DELETE FROM mfa_recovery WHERE user_id = ?`, userID(r)); err != nil {
			return err
		}
		_, err := tx.Exec(r.Context(), `UPDATE user_security SET enabled = FALSE, secret = '', pending_secret = '', last_counter = -1 WHERE user_id = ?`, userID(r))
		return err
	})
	if err != nil {
		return err
	}
	s.audit(r.Context(), s.DB, r, "", "auth.mfa_disabled", userID(r), "")
	w.WriteHeader(204)
	return nil
}

func (s *Server) createQRLogin(w http.ResponseWriter, r *http.Request) error {
	if !s.limiter.allow("qr:"+s.clientIP(r), 10) {
		return errf(429, "rate_limited", "กรุณารอ 1 นาที")
	}
	var in struct {
		DeviceName string `json:"deviceName"`
		Platform   string `json:"platform"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	id, poll, approval := newID(), randomToken(), randomToken()
	expiry := now() + 120000
	_, err := s.DB.Exec(r.Context(), `INSERT INTO qr_logins (id,poll_hash,approval_hash,device_name,platform,expires_at) VALUES (?,?,?,?,?,?)`, id, auth.HashToken(poll), auth.HashToken(approval), clip(in.DeviceName, 100), clip(in.Platform, 30), expiry)
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 201, map[string]any{"id": id, "pollSecret": poll, "approvalSecret": approval, "expiresAt": expiry})
	return nil
}
func (s *Server) inspectQRLogin(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		ID             string `json:"id"`
		ApprovalSecret string `json:"approvalSecret"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	var name, platform string
	var expiry int64
	if err := s.DB.QueryRow(r.Context(), `SELECT device_name,platform,expires_at FROM qr_logins WHERE id = ? AND approval_hash = ? AND expires_at > ? AND consumed = FALSE AND approved_by IS NULL`, in.ID, auth.HashToken(in.ApprovalSecret), now()).Scan(&name, &platform, &expiry); err != nil {
		return err
	}
	writeJSON(w, 200, map[string]any{"deviceName": name, "platform": platform, "expiresAt": expiry})
	return nil
}
func (s *Server) approveQRLogin(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		ID             string `json:"id"`
		ApprovalSecret string `json:"approvalSecret"`
		Password       string `json:"password"`
		Code           string `json:"code"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("qr-approve:"+userID(r), 10) {
		return errf(429, "rate_limited", "กรุณารอ 1 นาที")
	}
	if err := s.checkPassword(r, in.Password); err != nil {
		return err
	}
	if err := s.checkMFA(r, userID(r), in.Code); err != nil {
		return err
	}
	res, err := s.DB.Exec(r.Context(), `UPDATE qr_logins SET approved_by = ? WHERE id = ? AND approval_hash = ? AND expires_at > ? AND approved_by IS NULL AND consumed = FALSE`, userID(r), in.ID, auth.HashToken(in.ApprovalSecret), now())
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return errNotFound
	}
	s.audit(r.Context(), s.DB, r, "", "auth.qr_approved", in.ID, "")
	w.WriteHeader(204)
	return nil
}
func (s *Server) pollQRLogin(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		ID         string `json:"id"`
		PollSecret string `json:"pollSecret"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("qr-poll:"+s.clientIP(r), 300) {
		return errf(429, "rate_limited", "กรุณารอ 1 นาที")
	}
	var resp *tokenResp
	err := s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		var uid sql.NullString
		var name, platform string
		err := tx.QueryRow(r.Context(), `SELECT approved_by,device_name,platform FROM qr_logins WHERE id = ? AND poll_hash = ? AND expires_at > ? AND consumed = FALSE`, in.ID, auth.HashToken(in.PollSecret), now()).Scan(&uid, &name, &platform)
		if err != nil {
			return err
		}
		if !uid.Valid {
			return nil
		}
		var disabled bool
		if err := tx.QueryRow(r.Context(), `SELECT disabled FROM users WHERE id = ?`, uid.String).Scan(&disabled); err != nil {
			return err
		}
		if disabled {
			return errForbidden
		}
		res, err := tx.Exec(r.Context(), `UPDATE qr_logins SET consumed = TRUE WHERE id = ? AND consumed = FALSE`, in.ID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return errNotFound
		}
		resp, err = s.issueSession(r.Context(), tx, r, uid.String, name, platform)
		return err
	})
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "no-store")
	if resp == nil {
		writeJSON(w, 202, map[string]string{"status": "pending"})
	} else {
		writeJSON(w, 200, resp)
	}
	return nil
}

func normalizedPhone(p string) string {
	p = strings.TrimSpace(p)
	if len(p) < 9 || len(p) > 16 || p[0] != '+' {
		return ""
	}
	for _, c := range p[1:] {
		if c < '0' || c > '9' {
			return ""
		}
	}
	return p
}
