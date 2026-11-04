package api

import (
	"encoding/base32"
	"scptalk/server/internal/config"
	"testing"
	"time"
)

func TestTOTPStandardVectorAndSecretEncryption(t *testing.T) {
	secret := base32.StdEncoding.WithPadding(base32.NoPadding).EncodeToString([]byte("12345678901234567890"))
	if got := totp(secret, 1); got != "287082" {
		t.Fatalf("RFC 6238 SHA1 vector last six digits: %s", got)
	}
	if got := totpCounter(secret, "287082", time.Unix(59, 0)); got != 1 {
		t.Fatal(got)
	}
	if totpCounter(secret, "bad", time.Unix(59, 0)) != -1 {
		t.Fatal("invalid code accepted")
	}
	s := &Server{Cfg: &config.Config{JWTSecret: []byte("test-secret-at-least-32-characters")}}
	first, err := s.sealSecret(secret)
	if err != nil {
		t.Fatal(err)
	}
	second, _ := s.sealSecret(secret)
	if first == second {
		t.Fatal("nonce reuse")
	}
	plain, err := s.openSecret(first)
	if err != nil || plain != secret {
		t.Fatal(err)
	}
	s.Cfg.JWTSecret = []byte("another-server-secret-32-characters")
	if _, err := s.openSecret(first); err == nil {
		t.Fatal("wrong wrapping key accepted")
	}
}
