package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// NormalizeNationalID strips spaces and dashes and reports whether what is
// left is 13 digits (the shape of a Thai national ID; the checksum is not
// checked here).
func NormalizeNationalID(s string) (string, bool) {
	d := strings.Map(func(r rune) rune {
		if r == ' ' || r == '-' {
			return -1
		}
		return r
	}, strings.TrimSpace(s))
	if len(d) != 13 {
		return "", false
	}
	for i := 0; i < 13; i++ {
		if d[i] < '0' || d[i] > '9' {
			return "", false
		}
	}
	return d, true
}

// ValidNationalID checks 13 digits and the check digit.
func ValidNationalID(d string) bool {
	if n, ok := NormalizeNationalID(d); !ok || n != d {
		return false
	}
	sum := 0
	for i := 0; i < 12; i++ {
		sum += int(d[i]-'0') * (13 - i)
	}
	return int(d[12]-'0') == (11-sum%11)%10
}

// LoginKey is what the server stores instead of a national ID: enough to find
// the account at login, useless for listing or showing the ID.
func LoginKey(key []byte, digits string) string {
	m := hmac.New(sha256.New, key)
	m.Write([]byte("scp-national-id-v1:" + digits))
	return hex.EncodeToString(m.Sum(nil))
}
