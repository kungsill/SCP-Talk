package api

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

// Push to iPhones straight through Apple (APNs), with the token-based key
// (.p8) from the Apple Developer account; iPhones do not use Firebase. The app
// registers its device token as "apns:<hex>" in push_tokens like any other.

const apnsTokenPrefix = "apns:"

// voipTokenPrefix: the iPhone's PushKit token, used for incoming calls only.
// A VoIP push makes iOS show its own full-screen incoming call (CallKit) even
// when the app is closed; Apple requires the app to report a call for every
// one, so nothing else is ever sent to it.
const voipTokenPrefix = "voip:"

type apnsSender struct {
	key    *ecdsa.PrivateKey
	keyID  string
	teamID string
	topic  string // the app's bundle ID
	host   string
	http   *http.Client

	mu     sync.Mutex
	bearer string
	signed time.Time
}

func (s *Server) initAPNs() {
	c := s.Cfg
	if c.APNSKeyFile == "" {
		return
	}
	raw, err := os.ReadFile(c.APNSKeyFile)
	if err != nil {
		s.Log.Error("APNs key unavailable")
		return
	}
	key, err := parseAPNsKey(raw)
	if err != nil {
		s.Log.Error("APNs key invalid", "err", err)
		return
	}
	s.apns = &apnsSender{key: key, keyID: c.APNSKeyID, teamID: c.APNSTeamID, topic: c.APNSTopic, host: strings.TrimRight(c.APNSHost, "/"), http: &http.Client{Timeout: 15 * time.Second}}
}

func parseAPNsKey(raw []byte) (*ecdsa.PrivateKey, error) {
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, errors.New("not a PEM key")
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	ec, ok := k.(*ecdsa.PrivateKey)
	if !ok {
		return nil, errors.New("not an EC key")
	}
	return ec, nil
}

// token signs the provider token Apple asks for (ES256), reused for 40 minutes
// (Apple refuses one older than an hour and too many new ones).
func (a *apnsSender) token() (string, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.bearer != "" && time.Since(a.signed) < 40*time.Minute {
		return a.bearer, nil
	}
	enc := base64.RawURLEncoding
	head, _ := json.Marshal(map[string]string{"alg": "ES256", "kid": a.keyID})
	now := time.Now()
	claims, _ := json.Marshal(map[string]any{"iss": a.teamID, "iat": now.Unix()})
	unsigned := enc.EncodeToString(head) + "." + enc.EncodeToString(claims)
	sum := sha256.Sum256([]byte(unsigned))
	r, sv, err := ecdsa.Sign(rand.Reader, a.key, sum[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	sv.FillBytes(sig[32:])
	a.bearer, a.signed = unsigned+"."+enc.EncodeToString(sig), now
	return a.bearer, nil
}

// apnsPayload: the same neutral text as Android (never names or message
// content), plus the fields the app needs to open the right screen. A call
// that ended has nothing to show; nil means send nothing.
func apnsPayload(title, body string, fields map[string]string) []byte {
	if fields["type"] == "call.end" {
		return nil
	}
	if title == "" {
		title = "SCP Talk"
	}
	aps := map[string]any{"alert": map[string]string{"title": title, "body": body}, "sound": "default"}
	if c := fields["conversationId"]; c != "" {
		aps["thread-id"] = c
	}
	out := map[string]any{"aps": aps}
	for k, v := range fields {
		if k != "aps" {
			out[k] = v
		}
	}
	payload, _ := json.Marshal(out)
	return payload
}

// voipPayload: what the app needs to ring with CallKit and to decline
// without opening: the call, its kind and a token good for declining only
// that call. No names: the phone shows "SCP Talk".
func voipPayload(fields map[string]string) []byte {
	out := map[string]any{"aps": map[string]any{}}
	for k, v := range fields {
		out[k] = v
	}
	payload, _ := json.Marshal(out)
	return payload
}

// send delivers one notification. retry: Apple or the network failed for now;
// gone: the device token is no longer valid and should be forgotten. voip:
// a call to ring with CallKit (fields only, sent to the PushKit token).
func (a *apnsSender) send(ctx context.Context, device, title, body string, fields map[string]string, voip bool) (retry, gone bool) {
	payload := apnsPayload(title, body, fields)
	if voip {
		payload = voipPayload(fields)
	}
	if payload == nil {
		return false, false
	}
	bearer, err := a.token()
	if err != nil {
		return true, false
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", a.host+"/3/device/"+device, bytes.NewReader(payload))
	req.Header.Set("authorization", "bearer "+bearer)
	req.Header.Set("apns-topic", a.topic)
	req.Header.Set("apns-push-type", "alert")
	if voip {
		req.Header.Set("apns-topic", a.topic+".voip")
		req.Header.Set("apns-push-type", "voip")
	}
	req.Header.Set("apns-priority", "10")
	if t := fields["type"]; t == "call" || t == "call.end" {
		req.Header.Set("apns-expiration", fmt.Sprint(time.Now().Add(30*time.Second).Unix())) // a ring is useless later
	}
	resp, err := a.http.Do(req)
	if err != nil {
		return true, false
	}
	defer resp.Body.Close()
	var reply struct {
		Reason string `json:"reason"`
	}
	_ = json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&reply)
	switch {
	case resp.StatusCode == 200:
		return false, false
	case resp.StatusCode == 410, reply.Reason == "BadDeviceToken", reply.Reason == "DeviceTokenNotForTopic":
		return false, true
	case resp.StatusCode == 403 && reply.Reason == "ExpiredProviderToken":
		a.mu.Lock()
		a.bearer = ""
		a.mu.Unlock()
		return true, false
	case resp.StatusCode == 429, resp.StatusCode >= 500:
		return true, false
	}
	return false, false // other refusals (bad payload, wrong topic): retrying would not help
}
