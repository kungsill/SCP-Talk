package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// An iPhone rings with CallKit even while SCP Talk is closed, so declining
// there happens before the app (and its sign-in) is running. The VoIP push
// carries a token that can decline that one call, for that person, for ten
// minutes, and nothing else.

func (s *Server) callPushKey() []byte {
	k := sha256.Sum256(append([]byte("scp-call-push-v1:"), s.Cfg.JWTSecret...))
	return k[:]
}

func (s *Server) callPushSign(callID, uid string, exp int64) string {
	m := hmac.New(sha256.New, s.callPushKey())
	m.Write([]byte(callID + "\n" + uid + "\n" + strconv.FormatInt(exp, 10)))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// CallPushToken: "<user>.<expiry>.<signature>".
func (s *Server) CallPushToken(callID, uid string, until time.Time) string {
	exp := until.Unix()
	return uid + "." + strconv.FormatInt(exp, 10) + "." + s.callPushSign(callID, uid, exp)
}

// callPushUser checks a token for this call and returns whose it is.
func (s *Server) callPushUser(callID, token string) (string, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return "", false
	}
	exp, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return "", false
	}
	want := s.callPushSign(callID, parts[0], exp)
	return parts[0], hmac.Equal([]byte(want), []byte(parts[2]))
}

// pushDeclineCall: "ปฏิเสธ" on the iPhone's incoming call screen.
func (s *Server) pushDeclineCall(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Token string `json:"token"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	if !s.limiter.allow("push-decline:"+s.clientIP(r), 60) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	id := r.PathValue("id")
	uid, ok := s.callPushUser(id, in.Token)
	if !ok {
		return errf(403, "forbidden", "ลิงก์ปฏิเสธสายหมดอายุ")
	}
	if err := s.callMemberDone(r.Context(), id, uid, true); err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}
