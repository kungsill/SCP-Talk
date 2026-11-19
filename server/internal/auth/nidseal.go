package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
)

// A national ID is kept sealed (AES-256-GCM) only where another hospital
// system needs the number itself, such as the online-training records that are
// keyed by it. The key is derived from the server's ID key and never stored in
// the database, so a copy of the database alone does not reveal the IDs.

func nidAEAD(key []byte) (cipher.AEAD, error) {
	k := sha256.Sum256(append([]byte("scp-national-id-seal-v1:"), key...))
	block, err := aes.NewCipher(k[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// SealNationalID encrypts 13 digits for storage.
func SealNationalID(key []byte, digits string) (string, error) {
	g, err := nidAEAD(key)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, g.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return base64.RawStdEncoding.EncodeToString(g.Seal(nonce, nonce, []byte(digits), []byte("nid"))), nil
}

// OpenNationalID returns the digits sealed by SealNationalID.
func OpenNationalID(key []byte, sealed string) (string, error) {
	raw, err := base64.RawStdEncoding.DecodeString(sealed)
	if err != nil {
		return "", err
	}
	g, err := nidAEAD(key)
	if err != nil {
		return "", err
	}
	if len(raw) < g.NonceSize() {
		return "", errors.New("sealed national id too short")
	}
	out, err := g.Open(nil, raw[:g.NonceSize()], raw[g.NonceSize():], []byte("nid"))
	if err != nil {
		return "", err
	}
	return string(out), nil
}
