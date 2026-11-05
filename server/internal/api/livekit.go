package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Minimal LiveKit RoomService client (Twirp over HTTP/JSON). Host actions run
// on the server with a short-lived admin token; clients never get room admin.

var errMediaNotFound = errors.New("media: not found")

type adminGrant struct {
	Room       string `json:"room,omitempty"`
	RoomAdmin  bool   `json:"roomAdmin"`
	RoomCreate bool   `json:"roomCreate"`
	RoomList   bool   `json:"roomList"`
}

type adminClaims struct {
	jwt.RegisteredClaims
	Video adminGrant `json:"video"`
}

func (s *Server) mediaHTTPBase() string {
	u := s.Cfg.LiveKitURL
	switch {
	case strings.HasPrefix(u, "wss://"):
		return "https://" + strings.TrimPrefix(u, "wss://")
	case strings.HasPrefix(u, "ws://"):
		return "http://" + strings.TrimPrefix(u, "ws://")
	}
	return u
}

func (s *Server) roomService(ctx context.Context, method, room string, body, out any) error {
	if !s.mediaConfigured() {
		return nil
	}
	t := time.Now()
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, adminClaims{
		RegisteredClaims: jwt.RegisteredClaims{Issuer: s.Cfg.LiveKitKey, NotBefore: jwt.NewNumericDate(t.Add(-5 * time.Second)), ExpiresAt: jwt.NewNumericDate(t.Add(time.Minute))},
		Video:            adminGrant{Room: room, RoomAdmin: true, RoomCreate: true, RoomList: true},
	}).SignedString([]byte(s.Cfg.LiveKitSecret))
	if err != nil {
		return err
	}
	data, _ := json.Marshal(body)
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", s.mediaHTTPBase()+"/twirp/livekit.RoomService/"+method, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode == 404 || strings.Contains(string(payload), `"not_found"`) {
		return errMediaNotFound
	}
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("media %s: HTTP %d: %.200s", method, resp.StatusCode, payload)
	}
	if out != nil {
		return json.Unmarshal(payload, out)
	}
	return nil
}

type mediaTrack struct {
	Sid    string          `json:"sid"`
	Source json.RawMessage `json:"source"` // enum as name or number; omitted when zero
	Muted  bool            `json:"muted"`
}

type mediaParticipant struct {
	Identity string       `json:"identity"`
	Tracks   []mediaTrack `json:"tracks"`
}

func isMicrophone(src json.RawMessage) bool {
	v := strings.Trim(string(src), `"`)
	return v == "MICROPHONE" || v == "2"
}

func (s *Server) removeFromRoom(ctx context.Context, meetingID, uid string) error {
	err := s.roomService(ctx, "RemoveParticipant", roomNamePrefix+meetingID, map[string]string{"room": roomNamePrefix + meetingID, "identity": uid}, nil)
	if errors.Is(err, errMediaNotFound) {
		return nil // not in the room
	}
	return err
}

// muteMicrophone mutes every published microphone track of uid.
func (s *Server) muteMicrophone(ctx context.Context, meetingID, uid string) (bool, error) {
	room := roomNamePrefix + meetingID
	var p mediaParticipant
	if err := s.roomService(ctx, "GetParticipant", room, map[string]string{"room": room, "identity": uid}, &p); err != nil {
		if errors.Is(err, errMediaNotFound) {
			return false, nil
		}
		return false, err
	}
	muted := false
	for _, t := range p.Tracks {
		if isMicrophone(t.Source) && !t.Muted {
			if err := s.roomService(ctx, "MutePublishedTrack", room, map[string]any{"room": room, "identity": uid, "track_sid": t.Sid, "muted": true}, nil); err != nil {
				return muted, err
			}
			muted = true
		}
	}
	return muted, nil
}

func (s *Server) closeRoom(ctx context.Context, meetingID string) error {
	err := s.roomService(ctx, "DeleteRoom", roomNamePrefix+meetingID, map[string]string{"room": roomNamePrefix + meetingID}, nil)
	if errors.Is(err, errMediaNotFound) {
		return nil
	}
	return err
}

// evictAsync removes users from live meeting rooms after their access was
// revoked. Joining is already refused; this ends sessions already inside.
func (s *Server) evictAsync(pairs map[string][]string) {
	if !s.mediaConfigured() || len(pairs) == 0 {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		for mid, uids := range pairs {
			for _, uid := range uids {
				if err := s.removeFromRoom(ctx, mid, uid); err != nil {
					s.Log.Warn("evict from meeting room", "meeting", mid, "err", err)
				}
			}
		}
	}()
}

func (s *Server) closeRoomAsync(meetingID string) {
	if !s.mediaConfigured() {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		if err := s.closeRoom(ctx, meetingID); err != nil {
			s.Log.Warn("close meeting room", "meeting", meetingID, "err", err)
		}
	}()
}

// evictFromOrgMeetings removes a user from live rooms of an organization they left.
func (s *Server) evictFromOrgMeetings(ctx context.Context, orgID, uid string) {
	if !s.mediaConfigured() {
		return
	}
	ids, err := queryStrings(ctx, s.DB, `SELECT m.id FROM meetings m JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = ?
		WHERE m.org_id = ? AND m.end_at > ?`, uid, orgID, time.Now().Add(-joinLate).UnixMilli())
	if err != nil {
		s.Log.Warn("evict lookup", "err", err)
		return
	}
	pairs := map[string][]string{}
	for _, id := range ids {
		pairs[id] = []string{uid}
	}
	s.evictAsync(pairs)
}

// verifyWebhook checks LiveKit's signed Authorization header against the body.
func (s *Server) verifyWebhook(r *http.Request, body []byte) error {
	auth := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	var claims struct {
		jwt.RegisteredClaims
		Sha256 string `json:"sha256"`
	}
	tok, err := jwt.ParseWithClaims(auth, &claims, func(*jwt.Token) (any, error) { return []byte(s.Cfg.LiveKitSecret), nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer(s.Cfg.LiveKitKey), jwt.WithLeeway(30*time.Second))
	if err != nil || !tok.Valid {
		return errUnauthorized
	}
	sum := sha256.Sum256(body)
	if subtle.ConstantTimeCompare([]byte(base64.StdEncoding.EncodeToString(sum[:])), []byte(claims.Sha256)) != 1 {
		return errUnauthorized
	}
	return nil
}
