package api

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	joinEarly      = 15 * time.Minute // room opens this long before the start
	joinLate       = 30 * time.Minute // and stays joinable this long after the end
	mediaTokenTTL  = 10 * time.Minute // only needed to connect; the session outlives it
	roomNamePrefix = "scp-"
)

type liveKitGrant struct {
	Room              string   `json:"room"`
	RoomJoin          bool     `json:"roomJoin"`
	CanPublish        bool     `json:"canPublish"`
	CanSubscribe      bool     `json:"canSubscribe"`
	CanPublishData    bool     `json:"canPublishData"`
	CanPublishSources []string `json:"canPublishSources"`
}

type liveKitClaims struct {
	jwt.RegisteredClaims
	Name     string       `json:"name"`
	Metadata string       `json:"metadata,omitempty"`
	Video    liveKitGrant `json:"video"`
}

func (s *Server) mediaConfigured() bool { return s.Cfg.LiveKitURL != "" && s.Cfg.LiveKitKey != "" }

// mediaToken signs a LiveKit access token for one participant in one room.
// sources lists what the participant may publish; sid ties the media session
// to the SCP session so revoking that session also ends its media session.
func (s *Server) mediaToken(uid, name, room, orgID, sid string, sources []string) (string, time.Time, error) {
	t := time.Now()
	exp := t.Add(mediaTokenTTL)
	meta, _ := json.Marshal(map[string]string{"orgId": orgID, "sid": sid})
	claims := liveKitClaims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer: s.Cfg.LiveKitKey, Subject: uid, ID: newID(),
			NotBefore: jwt.NewNumericDate(t.Add(-5 * time.Second)), ExpiresAt: jwt.NewNumericDate(exp),
		},
		Name: name, Metadata: string(meta),
		Video: liveKitGrant{
			Room: room, RoomJoin: true, CanPublish: true, CanSubscribe: true, CanPublishData: true,
			CanPublishSources: sources,
		},
	}
	tok, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(s.Cfg.LiveKitSecret))
	return tok, exp, err
}

// joinMeeting authorizes the caller for the meeting's media room.
func (s *Server) joinMeeting(w http.ResponseWriter, r *http.Request) error {
	if !s.mediaConfigured() {
		return errf(503, "media_unconfigured", "ยังไม่ได้ตั้งค่าเซิร์ฟเวอร์ประชุม (LiveKit)")
	}
	if !s.limiter.allow("join:"+userID(r), 30) {
		return errf(429, "rate_limited", "ส่งคำขอบ่อยเกินไป")
	}
	ctx := r.Context()
	id := r.PathValue("id")
	m, err := s.loadMeeting(ctx, s.DB, id, userID(r))
	if err != nil {
		return err
	}
	// Leaving or being removed from the organization ends access to its meetings.
	if _, err := s.requireOrg(r, m.OrgID, "member"); err != nil {
		return errNotFound
	}
	if m.Status == "cancelled" {
		return errf(409, "meeting_cancelled", "การประชุมนี้ถูกยกเลิกแล้ว")
	}
	if m.RoomClosed {
		return errf(409, "meeting_ended", "ผู้จัดจบการประชุมนี้แล้ว")
	}
	t := time.Now()
	if t.Before(time.UnixMilli(m.StartAt).Add(-joinEarly)) {
		return errf(409, "meeting_not_open", "ห้องประชุมจะเปิดก่อนเวลาเริ่ม 15 นาที ("+fmtTime(m.StartAt)+")")
	}
	if t.After(time.UnixMilli(m.EndAt).Add(joinLate)) {
		return errf(409, "meeting_ended", "การประชุมนี้สิ้นสุดแล้ว")
	}
	me := userID(r)
	name := ""
	for _, p := range m.Participants {
		if p.UserID == me {
			name = p.DisplayName
		}
	}
	if !m.isHost(me) {
		if m.Locked {
			return errf(409, "meeting_locked", "ผู้จัดล็อกห้องประชุมไว้ ขอให้ผู้จัดปลดล็อกก่อน")
		}
		if m.LobbyEnabled {
			status, err := s.requestAdmission(ctx, m, me)
			if err != nil {
				return err
			}
			switch status {
			case "denied":
				return errf(403, "admission_denied", "ผู้จัดไม่อนุญาตให้เข้าห้องประชุมนี้")
			case "waiting":
				writeJSON(w, 202, map[string]string{"status": "waiting"})
				return nil
			}
		}
	}
	room := roomNamePrefix + m.ID
	tok, exp, err := s.mediaToken(me, name, room, m.OrgID, sessionID(r), m.allowedSources(me))
	if err != nil {
		return err
	}
	s.audit(ctx, s.DB, r, m.OrgID, "meeting.join", m.ID, "")
	writeJSON(w, 200, map[string]any{
		"serverUrl": s.Cfg.LiveKitURL, "token": tok, "room": room,
		"identity": userID(r), "expiresAt": exp.UnixMilli(),
	})
	return nil
}
