package api

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Web Push (browser notifications, RFC 8030/8291/8292): the server keeps a
// VAPID key pair of its own (made on first start, stored next to the files),
// browsers subscribe with it, and each notification is encrypted for that
// browser alone (aes128gcm), so the push service in between cannot read it.
// Notifications carry no chat content, like the Android ones.

var b64 = base64.RawURLEncoding

type vapidKeys struct {
	priv   *ecdsa.PrivateKey
	public string // uncompressed point, base64url (what browsers need)
}

func (s *Server) initWebPush() {
	path := filepath.Join(s.Cfg.StorageDir, "vapid-private.pem")
	var key *ecdsa.PrivateKey
	if raw, err := os.ReadFile(path); err == nil {
		if blk, _ := pem.Decode(raw); blk != nil {
			if k, err := x509.ParseECPrivateKey(blk.Bytes); err == nil {
				key = k
			}
		}
	}
	if key == nil {
		k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			s.Log.Error("web push key", "err", err)
			return
		}
		der, err := x509.MarshalECPrivateKey(k)
		if err != nil {
			return
		}
		_ = os.MkdirAll(filepath.Dir(path), 0o750)
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der}), 0o600); err != nil {
			s.Log.Error("web push key not saved", "err", err)
			return
		}
		key = k
	}
	pub, err := key.PublicKey.ECDH()
	if err != nil {
		return
	}
	s.vapid = &vapidKeys{priv: key, public: b64.EncodeToString(pub.Bytes())}
}

func (s *Server) webPushReady() bool { return s.vapid != nil }

func (s *Server) webPushKey(w http.ResponseWriter, r *http.Request) error {
	if !s.webPushReady() {
		return errf(503, "push_unavailable", "การแจ้งเตือนยังไม่พร้อม")
	}
	writeJSON(w, 200, map[string]string{"publicKey": s.vapid.public})
	return nil
}

func (s *Server) webPushSubscribe(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Endpoint string `json:"endpoint"`
		Keys     struct {
			P256dh string `json:"p256dh"`
			Auth   string `json:"auth"`
		} `json:"keys"`
	}
	if err := decode(r, &in); err != nil {
		return err
	}
	u, err := url.Parse(in.Endpoint)
	if err != nil || u.Scheme != "https" || u.Host == "" || len(in.Endpoint) > 2048 {
		return badRequest("ที่อยู่การแจ้งเตือนไม่ถูกต้อง")
	}
	if r.Method == http.MethodDelete {
		_, err := s.DB.Exec(r.Context(), `DELETE FROM web_push_subs WHERE endpoint = ? AND user_id = ?`, in.Endpoint, userID(r))
		if err != nil {
			return err
		}
		w.WriteHeader(204)
		return nil
	}
	p, e1 := b64.DecodeString(strings.TrimRight(in.Keys.P256dh, "="))
	a, e2 := b64.DecodeString(strings.TrimRight(in.Keys.Auth, "="))
	if e1 != nil || e2 != nil || len(p) != 65 || len(a) != 16 {
		return badRequest("กุญแจการแจ้งเตือนไม่ถูกต้อง")
	}
	_, err = s.DB.Exec(r.Context(), `INSERT INTO web_push_subs (endpoint, user_id, session_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth`,
		in.Endpoint, userID(r), sessionID(r), b64.EncodeToString(p), b64.EncodeToString(a), now())
	if err != nil {
		return err
	}
	w.WriteHeader(204)
	return nil
}

// encryptWebPush builds an aes128gcm body for one browser (RFC 8291).
func encryptWebPush(p256dh, auth, plaintext []byte) ([]byte, error) {
	curve := ecdh.P256()
	ua, err := curve.NewPublicKey(p256dh)
	if err != nil {
		return nil, err
	}
	as, err := curve.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	shared, err := as.ECDH(ua)
	if err != nil {
		return nil, err
	}
	asPub := as.PublicKey().Bytes()
	info := append(append([]byte("WebPush: info\x00"), p256dh...), asPub...)
	ikm, err := hkdf.Key(sha256.New, shared, auth, string(info), 32)
	if err != nil {
		return nil, err
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	cek, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(cek)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	sealed := gcm.Seal(nil, nonce, append(append([]byte{}, plaintext...), 0x02), nil)
	var head bytes.Buffer
	head.Write(salt)
	_ = binary.Write(&head, binary.BigEndian, uint32(4096))
	head.WriteByte(byte(len(asPub)))
	head.Write(asPub)
	return append(head.Bytes(), sealed...), nil
}

func (s *Server) vapidHeader(endpoint string) (string, error) {
	u, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	sub := "mailto:admin@scptalk.invalid"
	if s.Cfg.PublicURL != "" {
		sub = s.Cfg.PublicURL
	}
	tok, err := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{
		"aud": u.Scheme + "://" + u.Host, "exp": time.Now().Add(12 * time.Hour).Unix(), "sub": sub,
	}).SignedString(s.vapid.priv)
	if err != nil {
		return "", err
	}
	return "vapid t=" + tok + ", k=" + s.vapid.public, nil
}

var errSubGone = errors.New("subscription gone")

// sendWebPush delivers one encrypted notification; errSubGone means the
// browser unsubscribed and the subscription should be dropped.
func (s *Server) sendWebPush(ctx context.Context, endpoint, p256dh, auth string, payload []byte, urgent bool) error {
	p, err := b64.DecodeString(p256dh)
	if err != nil {
		return errSubGone
	}
	a, err := b64.DecodeString(auth)
	if err != nil {
		return errSubGone
	}
	body, err := encryptWebPush(p, a, payload)
	if err != nil {
		return err
	}
	authz, err := s.vapidHeader(endpoint)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", authz)
	req.Header.Set("Content-Encoding", "aes128gcm")
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("TTL", "86400")
	if urgent {
		req.Header.Set("Urgency", "high")
	} else {
		req.Header.Set("Urgency", "normal")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	switch {
	case resp.StatusCode == 404 || resp.StatusCode == 410:
		return errSubGone
	case resp.StatusCode >= 400:
		return fmt.Errorf("web push %d", resp.StatusCode)
	}
	return nil
}

// webPushJob sends a queued notification to every browser of the user.
// It returns whether a retry is worth it.
func (s *Server) webPushJob(ctx context.Context, uid, title, body string, fields map[string]string) (retry bool) {
	if !s.webPushReady() || title == "" { // call.end and other silent jobs: nothing to show
		return false
	}
	link := "/chats"
	switch {
	case fields["type"] == "call" && fields["callId"] != "":
		link = "/call/" + fields["callId"] + "?answer=1"
	case fields["conversationId"] != "":
		link = "/chats/" + fields["conversationId"]
	case fields["link"] != "":
		link = fields["link"]
	}
	tag := fields["conversationId"]
	if fields["type"] == "call" {
		tag = "call-" + fields["callId"]
	}
	payload, _ := json.Marshal(map[string]any{"title": title, "body": body, "url": link, "tag": tag, "urgent": fields["ding"] == "true" || fields["type"] == "call"})
	rows, err := s.DB.Query(ctx, `SELECT w.endpoint, w.p256dh, w.auth FROM web_push_subs w JOIN sessions s ON s.id = w.session_id
		WHERE w.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?`, uid, now())
	if err != nil {
		return true
	}
	type sub struct{ endpoint, p256dh, auth string }
	var subs []sub
	for rows.Next() {
		var x sub
		if rows.Scan(&x.endpoint, &x.p256dh, &x.auth) == nil {
			subs = append(subs, x)
		}
	}
	rows.Close()
	for _, x := range subs {
		err := s.sendWebPush(ctx, x.endpoint, x.p256dh, x.auth, payload, fields["ding"] == "true" || fields["type"] == "call")
		switch {
		case errors.Is(err, errSubGone):
			_, _ = s.DB.Exec(ctx, `DELETE FROM web_push_subs WHERE endpoint = ?`, x.endpoint)
		case err != nil:
			s.Log.Warn("web push delivery", "err", err)
			retry = true
		}
	}
	return retry
}
