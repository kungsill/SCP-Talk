package api

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"testing"
)

// decryptWebPush is what a browser does (RFC 8291), to check our encryption.
func decryptWebPush(t *testing.T, ua *ecdh.PrivateKey, auth, body []byte) []byte {
	t.Helper()
	salt, rs, idlen := body[:16], binary.BigEndian.Uint32(body[16:20]), int(body[20])
	if rs != 4096 || idlen != 65 {
		t.Fatal("header", rs, idlen)
	}
	asPub, ct := body[21:21+idlen], body[21+idlen:]
	as, err := ecdh.P256().NewPublicKey(asPub)
	if err != nil {
		t.Fatal(err)
	}
	shared, _ := ua.ECDH(as)
	info := append(append([]byte("WebPush: info\x00"), ua.PublicKey().Bytes()...), asPub...)
	ikm, _ := hkdf.Key(sha256.New, shared, auth, string(info), 32)
	cek, _ := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: aes128gcm\x00", 16)
	nonce, _ := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: nonce\x00", 12)
	block, _ := aes.NewCipher(cek)
	gcm, _ := cipher.NewGCM(block)
	plain, err := gcm.Open(nil, nonce, ct, nil)
	if err != nil {
		t.Fatal("decrypt", err)
	}
	if plain[len(plain)-1] != 0x02 {
		t.Fatal("record delimiter")
	}
	return plain[:len(plain)-1]
}

func TestWebPushEncryption(t *testing.T) {
	ua, _ := ecdh.P256().GenerateKey(rand.Reader)
	auth := make([]byte, 16)
	_, _ = rand.Read(auth)
	msg := []byte(`{"title":"SCP Talk","body":"คุณมีข้อความใหม่"}`)
	body, err := encryptWebPush(ua.PublicKey().Bytes(), auth, msg)
	if err != nil {
		t.Fatal(err)
	}
	if got := decryptWebPush(t, ua, auth, body); !bytes.Equal(got, msg) {
		t.Fatalf("round trip: %q", got)
	}
	// Each notification uses a fresh key and salt.
	again, _ := encryptWebPush(ua.PublicKey().Bytes(), auth, msg)
	if bytes.Equal(body[:16], again[:16]) || bytes.Equal(body[21:86], again[21:86]) {
		t.Fatal("salt or key reused")
	}
}
