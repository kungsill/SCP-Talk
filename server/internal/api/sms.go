package api

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"time"

	"scptalk/server/internal/db"
)

func (s *Server) smsHash(id, code string) string {
	m := hmac.New(sha256.New, s.Cfg.JWTSecret)
	m.Write([]byte(id + ":" + code))
	return hex.EncodeToString(m.Sum(nil))
}
func (s *Server) startSMS(w http.ResponseWriter, r *http.Request) error {
	if s.Cfg.SMSURL == "" {
		return errf(503, "sms_unconfigured", "ยังไม่ได้ตั้งค่าบริการ SMS")
	}
	var in struct {
		Phone    string `json:"phone"`
		Password string `json:"password"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	phone := normalizedPhone(in.Phone)
	if phone == "" {
		return badRequest("ใช้เบอร์รูปแบบสากล เช่น +66812345678")
	}
	enroll := userID(r) != ""
	kind := "login"
	var uid any
	if !s.limiter.allow("sms-ip:"+s.clientIP(r), 10) || !s.limiter.allow("sms-phone:"+phone, 2) {
		return errf(429, "rate_limited", "กรุณารอก่อนขอรหัสใหม่")
	}
	if enroll {
		if err := s.checkPassword(r, in.Password); err != nil {
			return err
		}
		uid = userID(r)
		kind = "enroll"
	} else {
		var id string
		err := s.DB.QueryRow(r.Context(), `SELECT us.user_id FROM user_security us JOIN users u ON u.id = us.user_id WHERE us.verified_phone = ? AND u.disabled = FALSE`, phone).Scan(&id)
		if err != nil && err != sql.ErrNoRows {
			return err
		}
		if err == nil {
			uid = id
		}
	}
	n, err := rand.Int(rand.Reader, big.NewInt(1000000))
	if err != nil {
		return err
	}
	code := fmt.Sprintf("%06d", n.Int64())
	id := newID()
	if _, err := s.DB.Exec(r.Context(), `INSERT INTO sms_challenges (id,user_id,phone,kind,code_hash,expires_at) VALUES (?,?,?,?,?,?)`, id, uid, phone, kind, s.smsHash(id, code), now()+300000); err != nil {
		return err
	}
	if uid != nil {
		body, _ := json.Marshal(map[string]string{"to": phone, "message": "SCP Talk รหัสยืนยัน " + code + " ใช้ได้ 5 นาที ห้ามบอกรหัสแก่ผู้อื่น"})
		req, err := http.NewRequestWithContext(r.Context(), "POST", s.Cfg.SMSURL, bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+s.Cfg.SMSToken)
		client := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }}
		resp, err := client.Do(req)
		if err == nil {
			resp.Body.Close()
		}
		if err != nil || resp.StatusCode < 200 || resp.StatusCode >= 300 {
			_, _ = s.DB.Exec(r.Context(), `DELETE FROM sms_challenges WHERE id = ?`, id)
			return errf(502, "sms_unavailable", "ส่ง SMS ไม่สำเร็จ กรุณาลองใหม่ภายหลัง")
		}
	}
	writeJSON(w, 202, map[string]any{"challengeId": id, "expiresAt": now() + 300000, "message": "หากเบอร์นี้ลงทะเบียนแล้ว ระบบจะส่งรหัสให้"})
	return nil
}
func (s *Server) verifySMS(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		ChallengeID string `json:"challengeId"`
		Code        string `json:"code"`
		MFACode     string `json:"mfaCode"`
		DeviceName  string `json:"deviceName"`
		Platform    string `json:"platform"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("sms-verify:"+s.clientIP(r), 30) {
		return errf(429, "rate_limited", "กรุณารอ 1 นาที")
	}
	var uid sql.NullString
	var phone, kind, hash string
	var attempts int
	// Increment failed attempts outside the consuming transaction so errors do not undo them.
	err := s.DB.QueryRow(r.Context(), `UPDATE sms_challenges SET attempts = attempts + 1 WHERE id = ? AND expires_at > ? AND consumed = FALSE AND attempts < 5 RETURNING user_id,phone,kind,code_hash,attempts`, in.ChallengeID, now()).Scan(&uid, &phone, &kind, &hash, &attempts)
	if err == sql.ErrNoRows {
		return errf(401, "invalid_code", "รหัสไม่ถูกต้อง หมดอายุ หรือพยายามเกินกำหนด")
	}
	if err != nil {
		return err
	}
	if !uid.Valid || subtle.ConstantTimeCompare([]byte(hash), []byte(s.smsHash(in.ChallengeID, in.Code))) != 1 {
		return errf(401, "invalid_code", "รหัสไม่ถูกต้องหรือหมดอายุ")
	}
	if kind == "enroll" && userID(r) != uid.String {
		return errForbidden
	}
	if kind == "login" {
		if err := s.checkMFA(r, uid.String, in.MFACode); err != nil {
			return err
		}
	}
	var token *tokenResp
	err = s.DB.InTx(r.Context(), func(tx *db.Tx) error {
		res, err := tx.Exec(r.Context(), `UPDATE sms_challenges SET consumed = TRUE WHERE id = ? AND consumed = FALSE AND expires_at > ?`, in.ChallengeID, now())
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return errUnauthorized
		}
		if kind == "enroll" {
			_, err = tx.Exec(r.Context(), `INSERT INTO user_security (user_id,verified_phone) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET verified_phone = excluded.verified_phone`, uid.String, phone)
			if db.IsUniqueViolation(err) {
				return badRequest("เบอร์นี้ลงทะเบียนกับบัญชีอื่นแล้ว")
			}
			return err
		}
		var disabled bool
		if err := tx.QueryRow(r.Context(), `SELECT disabled FROM users WHERE id = ?`, uid.String).Scan(&disabled); err != nil {
			return err
		}
		if disabled {
			return errForbidden
		}
		token, err = s.issueSession(r.Context(), tx, r, uid.String, in.DeviceName, in.Platform)
		return err
	})
	if err != nil {
		return err
	}
	if token == nil {
		w.WriteHeader(204)
	} else {
		writeJSON(w, 200, token)
	}
	return nil
}
