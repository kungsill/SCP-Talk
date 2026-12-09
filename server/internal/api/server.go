// Package api implements the SCP Talk REST API.
package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"
	"scptalk/server/internal/ai"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/config"
	"scptalk/server/internal/db"
	"scptalk/server/internal/realtime"
)

const Version = "1.0.0"

type Server struct {
	DB         *db.DB
	Cfg        *config.Config
	Signer     *auth.Signer
	Pub        *realtime.Publisher
	Hub        *realtime.Hub // nil when this process is API-only
	started    time.Time     // set by RunHealth
	alertMu    sync.Mutex
	alertSent  map[string]time.Time // health alert kind -> last sent
	Log        *slog.Logger
	limiter    *rateLimiter
	msgLimiter *rateLimiter
	fcmHTTP    *http.Client
	apns       *apnsSender // iPhones (nil until an Apple key is configured)
	vapid      *vapidKeys      // Web Push key pair (browser notifications)
	gifs       giphyCache      // GIPHY search results and their media URLs
	editing    editingRegistry // who has a Drive file open in SCP Office online
	aiSem      chan struct{}   // น้องชมพู: answers worked on at the same time
	aiCall     ai.Caller       // tests replace the AI call; nil: ai.Call
	evalMu     sync.Mutex      // one evaluation worker at a time
	// EvalClock: the evaluation room's clock (tests set it); nil: time.Now.
	EvalClock func() time.Time
}

func New(d *db.DB, cfg *config.Config, pub *realtime.Publisher, hub *realtime.Hub, log *slog.Logger) *Server {
	s := &Server{
		DB: d, Cfg: cfg, Pub: pub, Hub: hub, Log: log,
		Signer:     auth.NewSigner(cfg.JWTSecret, cfg.AccessTTL),
		limiter:    newRateLimiter(time.Minute),
		msgLimiter: newRateLimiter(time.Minute),
		aiSem:      make(chan struct{}, 2),
	}
	s.initPush()
	s.initAPNs()
	s.initWebPush()
	return s
}

type ctxKey int

const (
	ctxUser ctxKey = iota
	ctxSession
)

func userID(r *http.Request) string    { v, _ := r.Context().Value(ctxUser).(string); return v }
func sessionID(r *http.Request) string { v, _ := r.Context().Value(ctxSession).(string); return v }

func now() int64    { return time.Now().UnixMilli() }
func newID() string { return uuid.NewString() }

// ---------- responses ----------

type apiError struct {
	Status  int
	Code    string
	Message string
}

func (e *apiError) Error() string { return e.Message }

func errf(status int, code, msg string) *apiError { return &apiError{status, code, msg} }

var (
	errNotFound     = errf(404, "not_found", "ไม่พบข้อมูล")
	errForbidden    = errf(403, "forbidden", "ไม่มีสิทธิ์ดำเนินการ")
	errUnauthorized = errf(401, "unauthorized", "กรุณาเข้าสู่ระบบ")
)

func badRequest(msg string) *apiError { return errf(400, "bad_request", msg) }

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) fail(w http.ResponseWriter, r *http.Request, err error) {
	var ae *apiError
	if errors.As(err, &ae) {
		writeJSON(w, ae.Status, map[string]any{"error": map[string]string{"code": ae.Code, "message": ae.Message}})
		return
	}
	if errors.Is(err, sql.ErrNoRows) {
		s.fail(w, r, errNotFound)
		return
	}
	s.Log.Error("request failed", "method", r.Method, "path", r.URL.Path, "err", err)
	writeJSON(w, 500, map[string]any{"error": map[string]string{"code": "internal", "message": "เกิดข้อผิดพลาดภายในระบบ"}})
}

func decode(r *http.Request, v any) error {
	dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return badRequest("รูปแบบข้อมูลไม่ถูกต้อง: " + err.Error())
	}
	return nil
}

// handler adapts func(w,r) error to http.HandlerFunc.
type handler func(w http.ResponseWriter, r *http.Request) error

func (s *Server) h(fn handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := fn(w, r); err != nil {
			s.fail(w, r, err)
		}
	}
}

// ---------- middleware ----------

func (s *Server) clientIP(r *http.Request) string {
	if s.Cfg.TrustProxy {
		if xf := r.Header.Get("X-Forwarded-For"); xf != "" {
			return strings.TrimSpace(strings.Split(xf, ",")[0])
		}
		if xr := r.Header.Get("X-Real-IP"); xr != "" {
			return xr
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// authenticate validates the bearer token and that the session is still live.
func (s *Server) authenticate(ctx context.Context, tok string) (string, string, error) {
	if tok == "" {
		return "", "", errUnauthorized
	}
	c, err := s.Signer.Parse(tok)
	if err != nil {
		return "", "", errUnauthorized
	}
	var revoked sql.NullInt64
	var expires int64
	var disabled, mustChange bool
	err = s.DB.QueryRow(ctx, `SELECT s.revoked_at, s.expires_at, u.disabled, u.must_change_password FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.user_id = ?`, c.SessionID, c.Subject).Scan(&revoked, &expires, &disabled, &mustChange)
	if err != nil || revoked.Valid || expires < now() || disabled {
		return "", "", errUnauthorized
	}
	if mustChange {
		// A valid session that may only change its temporary password.
		return c.Subject, c.SessionID, errPasswordChange
	}
	return c.Subject, c.SessionID, nil
}

var errPasswordChange = errf(403, "password_change_required", "กรุณาเปลี่ยนรหัสผ่านก่อนใช้งาน")

// allowedBeforePasswordChange is all a temporary-password session may do.
var allowedBeforePasswordChange = map[string]bool{
	"GET /api/v1/me":           true,
	"POST /api/v1/me/password": true,
	"POST /api/v1/auth/logout": true,
}

// Authenticate is used by the WebSocket server.
func (s *Server) Authenticate(ctx context.Context, tok string) (string, string, error) {
	return s.authenticate(ctx, tok)
}

// ConversationMembers returns active members if uid is one of them.
func (s *Server) ConversationMembers(ctx context.Context, convID, uid string) ([]string, error) {
	if _, _, err := convMembership(ctx, s.DB, convID, uid); err != nil {
		return nil, err
	}
	return activeMembers(ctx, s.DB, convID)
}

func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		uid, sid, err := s.authenticate(r.Context(), tok)
		if err == errPasswordChange && !allowedBeforePasswordChange[r.Method+" "+r.URL.Path] {
			s.fail(w, r, errPasswordChange)
			return
		}
		if err != nil && err != errPasswordChange {
			s.fail(w, r, errUnauthorized)
			return
		}
		ctx := context.WithValue(r.Context(), ctxUser, uid)
		ctx = context.WithValue(ctx, ctxSession, sid)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(c int) { s.status = c; s.ResponseWriter.WriteHeader(c) }

// Unwrap lets http.ResponseController / websocket hijack the underlying writer.
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func (s *Server) logging(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: 200}
		defer func() {
			if p := recover(); p != nil {
				s.Log.Error("panic", "err", p, "stack", string(debug.Stack()))
				http.Error(rec, `{"error":{"code":"internal","message":"internal error"}}`, 500)
			}
			if r.URL.Path != "/healthz" {
				s.Log.Info("http", "method", r.Method, "path", r.URL.Path, "status", rec.status, "ms", time.Since(start).Milliseconds(), "ip", s.clientIP(r))
			}
		}()
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(rec, r)
	})
}

// ---------- rate limiting (per key, fixed window) ----------

// Per-IP limits are deliberately generous: hospital networks often put many
// users behind one NAT address. Per-account limits do the real protection.
const (
	limitPerIP      = 300
	limitPerAccount = 10
	limitMessages   = 120
)

type rateLimiter struct {
	mu     sync.Mutex
	window time.Duration
	hits   map[string]*rlEntry
}

type rlEntry struct {
	count int
	reset time.Time
}

func newRateLimiter(window time.Duration) *rateLimiter {
	return &rateLimiter{window: window, hits: map[string]*rlEntry{}}
}

func (l *rateLimiter) allow(key string, limit int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	t := time.Now()
	if len(l.hits) > 10000 {
		for k, e := range l.hits {
			if t.After(e.reset) {
				delete(l.hits, k)
			}
		}
	}
	e, ok := l.hits[key]
	if !ok || t.After(e.reset) {
		l.hits[key] = &rlEntry{count: 1, reset: t.Add(l.window)}
		return true
	}
	e.count++
	return e.count <= limit
}

// ---------- audit ----------

func (s *Server) audit(ctx context.Context, q db.Querier, r *http.Request, orgID, action, target, detail string) {
	var org any
	if orgID != "" {
		org = orgID
	}
	actor := any(nil)
	if r != nil && userID(r) != "" {
		actor = userID(r)
	}
	ip := ""
	if r != nil {
		ip = s.clientIP(r)
	}
	if _, err := q.Exec(ctx, `INSERT INTO audit_logs (id, org_id, actor_id, action, target, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		newID(), org, actor, action, target, detail, ip, now()); err != nil {
		s.Log.Error("audit write failed", "err", err)
	}
}

// ---------- routes ----------

func (s *Server) Routes(ws http.Handler) http.Handler {
	mux := http.NewServeMux()
	public := func(p string, fn handler) { mux.Handle(p, s.h(fn)) }
	private := func(p string, fn handler) { mux.Handle(p, s.requireAuth(s.h(fn))) }

	public("GET /healthz", func(w http.ResponseWriter, r *http.Request) error {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := s.DB.SQL.PingContext(ctx); err != nil {
			writeJSON(w, 503, map[string]string{"status": "db_unavailable"})
			return nil
		}
		writeJSON(w, 200, map[string]any{"status": "ok", "version": Version, "role": s.Cfg.Role, "db": s.DB.Driver})
		return nil
	})
	public("GET /api/v1/server-info", func(w http.ResponseWriter, r *http.Request) error {
		writeJSON(w, 200, map[string]any{
			"name": "SCP Talk", "version": Version,
			"registrationMode": s.Cfg.RegistrationMode,
			"maxUploadBytes":   s.Cfg.MaxUploadBytes,
			"termsVersion":     s.termsVersion(),
			"realtime":         s.Cfg.Role != "api",
			"smsConfigured":    s.Cfg.SMSURL != "", "pushConfigured": s.fcmHTTP != nil || s.apns != nil, "videoConfigured": s.Cfg.VideoURL != "",
			"meetingConfigured": s.mediaConfigured(), "webUrl": s.Cfg.PublicURL,
			"meetingUrl": s.Cfg.MeetingURL, "site": s.siteOf(r),
			"officeApps": s.officeInstalled(),
			"gifSearch":  s.Cfg.GiphyKey != "",
			"approvals":  !s.Cfg.ApprovalsOff,
			"training":   s.Cfg.TrainingURL != "",
			"thaid":      s.thaidReady(),
		})
		return nil
	})

	if s.Cfg.Role != "realtime" {
		public("GET /api/v1/app/android", s.androidRelease)
		public("GET /api/v1/app/android/apk", s.androidAPK)
		public("POST /api/v1/auth/register", s.register)
		public("POST /api/v1/auth/login", s.login)
		public("POST /api/v1/auth/qr", s.createQRLogin)
		public("POST /api/v1/auth/qr/poll", s.pollQRLogin)
		private("POST /api/v1/auth/qr/inspect", s.inspectQRLogin)
		private("POST /api/v1/auth/qr/approve", s.approveQRLogin)
		public("POST /api/v1/auth/sms", s.startSMS)
		public("POST /api/v1/auth/sms/verify", s.verifySMS)
		private("POST /api/v1/me/phone", s.startSMS)
		private("POST /api/v1/me/phone/verify", s.verifySMS)
		private("GET /api/v1/me/security", s.securityState)
		private("POST /api/v1/me/terms", s.acceptTerms)
		private("GET /api/v1/link-preview", s.linkPreview)
		private("POST /api/v1/me/mfa/setup", s.setupMFA)
		private("POST /api/v1/me/mfa/enable", s.enableMFA)
		private("POST /api/v1/me/mfa/disable", s.disableMFA)
		private("POST /api/v1/me/push-token", s.registerPush)
		private("DELETE /api/v1/me/push-token", s.registerPush)
		public("POST /api/v1/auth/refresh", s.refresh)
		private("POST /api/v1/auth/logout", s.logout)

		private("GET /api/v1/me", s.getMe)
		private("PATCH /api/v1/me", s.updateMe)
		private("POST /api/v1/me/password", s.changePassword)
		private("GET /api/v1/me/sessions", s.listSessions)
		private("POST /api/v1/me/avatar", s.setAvatar)
		private("DELETE /api/v1/me/avatar", s.deleteAvatar)
		private("GET /api/v1/users/{id}/avatar", s.getAvatar)
		private("DELETE /api/v1/me/sessions/{id}", s.revokeSession)
		private("GET /api/v1/users/{id}", s.getUser)

		private("GET /api/v1/orgs", s.listOrgs)
		private("POST /api/v1/orgs", s.createOrg)
		private("POST /api/v1/orgs/join", s.joinOrg)
		private("GET /api/v1/orgs/{id}", s.getOrg)
		private("PATCH /api/v1/orgs/{id}", s.updateOrg)
		private("POST /api/v1/orgs/{id}/invite-code", s.rotateInvite)
		private("GET /api/v1/orgs/{id}/members", s.listMembers)
		private("GET /api/v1/orgs/{id}/stats", s.orgStats)
		private("PATCH /api/v1/orgs/{id}/members/{uid}", s.updateMember)
		private("DELETE /api/v1/orgs/{id}/members/{uid}", s.removeMember)
		private("POST /api/v1/orgs/{id}/members/{uid}/reset-password", s.resetStaffPassword)
		private("GET /api/v1/admin/users", s.adminUsers)
		private("GET /api/v1/admin/summary", s.adminSummary)
		private("GET /api/v1/admin/health", s.getHealth)
		private("POST /api/v1/admin/users/{id}/reset-password", s.adminResetPassword)
		private("POST /api/v1/admin/users/{id}/disable", s.adminSetDisabled(true))
		private("POST /api/v1/admin/users/{id}/enable", s.adminSetDisabled(false))
		private("GET /api/v1/admin/audit", s.adminAudit)
		private("POST /api/v1/orgs/{id}/leave", s.leaveOrg)
		private("GET /api/v1/orgs/{id}/announcements", s.listAnnouncements)
		private("POST /api/v1/orgs/{id}/announcements", s.createAnnouncement)
		private("POST /api/v1/announcements/{id}/read", s.markAnnouncement(false))
		private("POST /api/v1/announcements/{id}/ack", s.markAnnouncement(true))
		private("GET /api/v1/announcements/{id}/receipts", s.announcementReceipts)
		private("POST /api/v1/announcements/{id}/nudge", s.nudgeAnnouncement)
		private("PATCH /api/v1/announcements/{id}", s.updateAnnouncement)
		private("DELETE /api/v1/announcements/{id}", s.deleteAnnouncement)
		private("GET /api/v1/orgs/{id}/departments", s.listDepartments)
		private("POST /api/v1/orgs/{id}/departments", s.createDepartment)
		private("PATCH /api/v1/orgs/{id}/departments/{did}", s.updateDepartment)
		private("DELETE /api/v1/orgs/{id}/departments/{did}", s.deleteDepartment)
		private("GET /api/v1/orgs/{id}/audit", s.listAudit)
		private("GET /api/v1/orgs/{id}/files", s.listOrgFiles)
		private("PATCH /api/v1/files/{id}", s.updateDriveFile)
		private("DELETE /api/v1/files/{id}", s.updateDriveFile)
		private("GET /api/v1/calendar", s.listCalendar)
		private("POST /api/v1/calendar", s.saveCalendar)
		private("PUT /api/v1/calendar/{id}", s.saveCalendar)
		private("DELETE /api/v1/calendar/{id}", s.saveCalendar)

		private("GET /api/v1/conversations", s.listConversations)
		private("POST /api/v1/conversations/direct", s.openDirect)
		private("POST /api/v1/conversations/group", s.createGroup)
		private("GET /api/v1/orgs/{id}/auto-groups", s.listAutoGroups)
		private("POST /api/v1/orgs/{id}/auto-groups", s.createAutoGroups)
		private("POST /api/v1/orgs/{id}/auto-groups/{cid}/join", s.joinAutoGroup)
		private("GET /api/v1/conversations/{id}", s.getConversation)
		private("PATCH /api/v1/conversations/{id}", s.updateConversation)
		private("POST /api/v1/conversations/{id}/members", s.addConvMembers)
		private("DELETE /api/v1/conversations/{id}/members/{uid}", s.removeConvMember)
		private("PATCH /api/v1/conversations/{id}/members/{uid}", s.updateConvMember)
		private("POST /api/v1/conversations/{id}/read", s.markRead)
		private("POST /api/v1/conversations/{id}/mute", s.setMute)
		private("POST /api/v1/conversations/{id}/retention", s.setRetention)
		private("GET /api/v1/conversations/{id}/messages", s.listMessages)
		private("POST /api/v1/conversations/{id}/messages", s.sendMessage)
		private("POST /api/v1/messages/{id}/recall", s.recallMessage)
		private("PATCH /api/v1/messages/{id}", s.editMessage)
		private("GET /api/v1/messages/{id}/reads", s.messageReads)
		private("GET /api/v1/conversations/{id}/pins", s.listPins)
		private("GET /api/v1/presence", s.presence)
		private("GET /api/v1/me/status", s.getMyStatus)
		private("PUT /api/v1/me/status", s.putMyStatus)
		private("GET /api/v1/me/chat-prefs", s.getChatPrefs)
		private("PUT /api/v1/me/chat-prefs", s.putChatPrefs)
		private("POST /api/v1/me/chat-background", s.chatBackground)
		private("GET /api/v1/push/web/key", s.webPushKey)
		private("POST /api/v1/push/web", s.webPushSubscribe)
		private("DELETE /api/v1/push/web", s.webPushSubscribe)
		private("POST /api/v1/conversations/{id}/typing", s.typing)
		private("POST /api/v1/conversations/{id}/polls", s.createPoll)
		private("GET /api/v1/polls/{pid}", s.getPoll)
		private("POST /api/v1/polls/{pid}/vote", s.votePoll)
		private("POST /api/v1/polls/{pid}/close", s.closePoll)
		private("GET /api/v1/conversations/{id}/notes", s.listNotes)
		private("POST /api/v1/conversations/{id}/notes", s.createNote)
		private("PATCH /api/v1/conversations/{id}/notes/{nid}", s.updateNote)
		private("DELETE /api/v1/conversations/{id}/notes/{nid}", s.deleteNote)
		private("POST /api/v1/conversations/{id}/notes/{nid}/comments", s.addNoteComment)
		private("DELETE /api/v1/conversations/{id}/notes/{nid}/comments/{cid}", s.deleteNoteComment)
		private("GET /api/v1/conversations/{id}/albums", s.listAlbums)
		private("POST /api/v1/conversations/{id}/albums", s.createAlbum)
		private("GET /api/v1/conversations/{id}/albums/{aid}", s.getAlbum)
		private("PATCH /api/v1/conversations/{id}/albums/{aid}", s.updateAlbum)
		private("DELETE /api/v1/conversations/{id}/albums/{aid}", s.updateAlbum)
		private("POST /api/v1/conversations/{id}/albums/{aid}/photos", s.postAlbumPhotos)
		private("DELETE /api/v1/conversations/{id}/albums/{aid}/photos/{fid}", s.removeAlbumPhoto)
		private("GET /api/v1/conversations/{id}/media", s.convMedia)
		private("GET /api/v1/conversations/{id}/export", s.exportChat)
		private("PUT /api/v1/conversations/{id}/pins/{mid}", s.setPin)
		private("DELETE /api/v1/conversations/{id}/pins/{mid}", s.setPin)
		private("POST /api/v1/messages/{id}/forward", s.forwardMessage)
		private("PUT /api/v1/messages/{id}/reaction", s.setReaction)
		private("DELETE /api/v1/messages/{id}/reaction", s.setReaction)
		private("POST /api/v1/files/{id}/send", s.sendDriveFile)
		private("GET /api/v1/orgs/{id}/stickers", s.listOrgStickers)
		private("POST /api/v1/orgs/{id}/stickers", s.uploadOrgSticker)
		private("DELETE /api/v1/orgs/{id}/stickers/{sid}", s.deleteOrgSticker)
		private("GET /api/v1/stickers/{id}", s.orgStickerImage)
		private("GET /api/v1/gifs", s.searchGifs)
		private("GET /api/v1/gifs/{id}/preview", s.gifPreview)
		private("POST /api/v1/conversations/{id}/gif", s.sendGif)
		private("GET /api/v1/messages/search", s.searchMessages)
		private("GET /api/v1/messages/{id}/ding", s.dingState)
		private("POST /api/v1/messages/{id}/ding-ack", s.ackDing)
		private("GET /api/v1/conversations/{id}/pending-dings", s.pendingDings)

		private("POST /api/v1/files", s.uploadFile)
		private("POST /api/v1/files/{id}/editing", s.fileEditing)
		private("DELETE /api/v1/files/{id}/editing", s.leaveFileEditing)
		private("GET /api/v1/files/{id}", s.downloadFile)
		private("GET /api/v1/files/{id}/meta", s.fileMeta)
		private("PUT /api/v1/files/{id}/thumb", s.setFileThumb)

		private("GET /api/v1/notifications", s.listNotifications)
		private("POST /api/v1/notifications/{id}/read", s.readNotification)
		private("POST /api/v1/notifications/read-all", s.readAllNotifications)
		private("GET /api/v1/notify/apps", s.listNotifyApps)
		private("POST /api/v1/notify/apps", s.createNotifyApp)
		private("DELETE /api/v1/notify/apps/{id}", s.revokeNotifyApp)
		private("POST /api/v1/notify/apps/{id}/rotate-token", s.rotateNotifyAppToken)
		private("POST /api/v1/notify/apps/{id}/test", s.testNotifyApp)
		public("POST /api/v1/notify/connections", s.createNotifyConnection)
		public("GET /api/v1/notify/connections/{id}", s.notifyConnectionStatus)
		private("GET /api/v1/notify/consent/{code}", s.inspectNotifyConnection)
		private("POST /api/v1/notify/consent/{code}", s.approveNotifyConnection)
		private("GET /api/v1/notify/subscriptions", s.listNotifySubscriptions)
		private("DELETE /api/v1/notify/subscriptions/{id}", s.revokeNotifySubscription)
		public("POST /api/v1/notify/send", s.sendExternalNotification)
		private("GET /api/v1/bots", s.listBots)
		private("POST /api/v1/bots", s.saveBot)
		private("PUT /api/v1/bots/{id}", s.saveBot)
		private("DELETE /api/v1/bots/{id}", s.deleteBot)
		private("POST /api/v1/bots/{id}/avatar", s.botAvatar)
		private("POST /api/v1/bots/{id}/open", s.openBot)
		private("POST /api/v1/conversations/{id}/bot-actions/{index}", s.botActionClick)

		private("POST /api/v1/conversations/{id}/calls", s.startCall)
		private("GET /api/v1/calls/active", s.activeCalls)
		private("GET /api/v1/calls/{id}", s.getCall)
		private("POST /api/v1/calls/{id}/accept", s.acceptCall)
		private("POST /api/v1/calls/{id}/decline", s.declineCall)
		public("POST /api/v1/calls/{id}/push-decline", s.pushDeclineCall) // the iPhone's CallKit screen, signed by the VoIP push
		private("POST /api/v1/calls/{id}/leave", s.leaveCall)
		private("GET /api/v1/meetings", s.listMeetings)
		private("POST /api/v1/meetings", s.createMeeting)
		private("GET /api/v1/meetings/{id}", s.getMeeting)
		private("PATCH /api/v1/meetings/{id}", s.updateMeeting)
		private("POST /api/v1/meetings/{id}/respond", s.respondMeeting)
		private("POST /api/v1/meetings/{id}/cancel", s.cancelMeeting)
		private("POST /api/v1/meetings/{id}/video", s.createVideo)
		private("POST /api/v1/meetings/{id}/join", s.joinMeeting)
		private("POST /api/v1/meetings/{id}/participants/{uid}/mute", s.hostMute)
		private("POST /api/v1/meetings/{id}/participants/{uid}/remove", s.hostRemove)
		private("POST /api/v1/meetings/{id}/end", s.hostEnd)
		private("GET /api/v1/meetings/{id}/attendance", s.meetingAttendance)
		private("GET /api/v1/meetings/{id}/lobby", s.listLobby)
		private("GET /api/v1/meetings/{id}/guest-link", s.getGuestLink)
		private("POST /api/v1/meetings/{id}/guest-link", s.createGuestLink)
		private("PATCH /api/v1/meetings/{id}/guest-link", s.updateGuestLink)
		private("DELETE /api/v1/meetings/{id}/guest-link", s.deleteGuestLink)
		public("GET /api/v1/guest/meetings/{token}", s.guestMeeting)
		public("POST /api/v1/guest/meetings/{token}/join", s.guestJoin)
		private("POST /api/v1/meetings/{id}/lobby/{uid}", s.decideLobby)
		private("PATCH /api/v1/meetings/{id}/room", s.updateRoomSettings)
		private("POST /api/v1/meetings/{id}/participants/{uid}/role", s.setCohost)
		private("POST /api/v1/meetings/{id}/organizer", s.transferOrganizer)
		// What was said, and the summary (meeting_transcripts.go).
		private("GET /api/v1/meetings/{id}/transcript", s.getTranscript)
		private("POST /api/v1/meetings/{id}/transcript", s.postTranscript)
		private("DELETE /api/v1/meetings/{id}/transcript", s.deleteTranscript)
		private("PUT /api/v1/meetings/{id}/summary", s.putSummary)
		public("POST /api/v1/guest/meetings/{token}/transcript", s.guestTranscript)
		// People's own AI apps on the meeting site (oauth.go, mcp.go).
		public("GET /.well-known/oauth-protected-resource", s.protectedResourceMeta)
		public("GET /.well-known/oauth-protected-resource/mcp", s.protectedResourceMeta)
		public("GET /.well-known/oauth-authorization-server", s.authServerMeta)
		public("POST /oauth/register", s.oauthRegister)
		public("GET /oauth/authorize", s.oauthAuthorize)
		public("POST /oauth/token", s.oauthToken)
		public("OPTIONS /oauth/register", s.oauthPreflight)
		public("OPTIONS /oauth/token", s.oauthPreflight)
		public("OPTIONS /.well-known/oauth-protected-resource", s.oauthPreflight)
		public("OPTIONS /.well-known/oauth-authorization-server", s.oauthPreflight)
		public("POST /mcp", s.mcpPost)
		public("GET /mcp", s.mcpGet)
		public("OPTIONS /mcp", s.oauthPreflight)
		private("GET /api/v1/oauth/requests/{rid}", s.getOAuthRequest)
		private("POST /api/v1/oauth/requests/{rid}", s.decideOAuthRequest)
		private("GET /api/v1/mcp/connections", s.listMCPConnections)
		private("DELETE /api/v1/mcp/connections/{cid}", s.revokeMCPConnection)

		private("GET /api/v1/orgs/{id}/approval-templates", s.approvalsOn(s.listTemplates))
		private("POST /api/v1/orgs/{id}/approval-templates", s.approvalsOn(s.createTemplate))
		private("PUT /api/v1/approval-templates/{tid}", s.approvalsOn(s.updateTemplate))
		private("GET /api/v1/approvals", s.approvalsOn(s.listApprovals))
		private("POST /api/v1/approvals", s.approvalsOn(s.createApproval))
		private("GET /api/v1/approvals/{id}", s.approvalsOn(s.getApproval))
		private("POST /api/v1/approvals/{id}/decision", s.approvalsOn(s.decideApproval))
		private("POST /api/v1/approvals/{id}/withdraw", s.approvalsOn(s.withdrawApproval))
		private("POST /api/v1/approvals/{id}/resubmit", s.approvalsOn(s.resubmitApproval))
		private("POST /api/v1/approvals/{id}/comments", s.approvalsOn(s.commentApproval))

		private("GET /api/v1/orgs/{id}/attendance/settings", s.getAttendanceSettings)
		private("PUT /api/v1/orgs/{id}/attendance/settings", s.putAttendanceSettings)
		private("POST /api/v1/orgs/{id}/attendance/clock", s.clock)
		private("POST /api/v1/orgs/{id}/attendance/photo", s.uploadAttendancePhoto)
		private("GET /api/v1/orgs/{id}/attendance/log", s.attendanceLog)
		private("GET /api/v1/orgs/{id}/attendance/records/{rid}/photo", s.attendancePhoto)
		private("POST /api/v1/orgs/{id}/attendance/records/{rid}/review", s.reviewClock)
		private("GET /api/v1/orgs/{id}/attendance/face/me", s.getFaceMe)
		private("POST /api/v1/orgs/{id}/attendance/face/enroll", s.enrollFace)
		private("DELETE /api/v1/orgs/{id}/attendance/face/me", s.withdrawFace)
		private("GET /api/v1/orgs/{id}/attendance/face/enrollments", s.listFaceEnrollments)
		private("GET /api/v1/orgs/{id}/attendance/face/enrollments/{eid}/photo", s.faceEnrollmentPhoto)
		private("POST /api/v1/orgs/{id}/attendance/face/enrollments/{eid}/decision", s.decideFaceEnrollment)
		private("GET /api/v1/orgs/{id}/attendance/face/users/{uid}/photo", s.faceUserPhoto)
		private("DELETE /api/v1/orgs/{id}/attendance/face/users/{uid}", s.adminDeleteUserFace)
		private("GET /api/v1/orgs/{id}/attendance/users/{uid}", s.adminUserAttendance)
		private("POST /api/v1/orgs/{id}/attendance/users/{uid}/records", s.adminSetAttendanceRecord)
		private("POST /api/v1/orgs/{id}/attendance/face/challenge", s.faceChallenge)
		private("POST /api/v1/orgs/{id}/attendance/face/clock", s.faceClock)
		private("POST /api/v1/orgs/{id}/attendance/face/challenge/{cid}/abandon", s.abandonFaceScan)
		private("GET /api/v1/orgs/{id}/attendance/backoffice", s.backofficeInfo)
		private("POST /api/v1/orgs/{id}/attendance/backoffice/test", s.testBackoffice)
		private("POST /api/v1/orgs/{id}/attendance/backoffice/retry", s.retryBackoffice)
		private("GET /api/v1/orgs/{id}/attendance/today", s.attendanceToday)
		private("GET /api/v1/orgs/{id}/attendance/me", s.myAttendance)
		private("GET /api/v1/orgs/{id}/attendance/report", s.attendanceReport)
		private("POST /api/v1/orgs/{id}/attendance/corrections", s.approvalsOn(s.requestCorrection))

		private("GET /api/v1/tasks", s.listTasks)
		private("POST /api/v1/tasks", s.createTask)
		private("GET /api/v1/tasks/{id}", s.getTask)
		private("PATCH /api/v1/tasks/{id}", s.updateTask)
		private("POST /api/v1/tasks/{id}/comments", s.commentTask)

		private("GET /api/v1/orgs/{id}/drive", s.listDrive)
		private("POST /api/v1/orgs/{id}/drive/folders", s.createFolder)
		private("PATCH /api/v1/orgs/{id}/drive/folders/{fid}", s.updateFolder)
		private("DELETE /api/v1/orgs/{id}/drive/folders/{fid}", s.deleteFolder)
		private("GET /api/v1/orgs/{id}/drive/folders/{fid}/acl", s.getFolderACL)
		private("PUT /api/v1/orgs/{id}/drive/folders/{fid}/acl", s.putFolderACL)
		private("GET /api/v1/orgs/{id}/drive/trash", s.listTrash)
		private("POST /api/v1/orgs/{id}/drive/trash/{type}/{item}", s.trashAction)
		private("DELETE /api/v1/orgs/{id}/drive/trash/{type}/{item}", s.trashAction)
		private("GET /api/v1/files/{id}/versions", s.listVersions)
		private("POST /api/v1/files/{id}/versions/{vid}/restore", s.restoreVersion)
		private("GET /api/v1/files/{id}/links", s.listLinks)
		private("POST /api/v1/files/{id}/links", s.createLink)
		private("DELETE /api/v1/files/{id}/links/{lid}", s.revokeLink)
		public("GET /api/v1/drive-links/{token}", s.publicLink)

		private("GET /api/v1/docs", s.listDocs)
		private("GET /api/v1/forms", s.listForms)
		private("POST /api/v1/forms", s.createForm)
		private("GET /api/v1/forms/{id}", s.getForm)
		private("PUT /api/v1/forms/{id}", s.updateForm)
		private("POST /api/v1/forms/{id}/responses", s.submitForm)
		private("GET /api/v1/forms/{id}/responses", s.formResponses)
		private("POST /api/v1/docs", s.createDoc)
		private("GET /api/v1/docs/{id}", s.getDoc)
		private("PATCH /api/v1/docs/{id}", s.updateDoc)
		private("DELETE /api/v1/docs/{id}", s.deleteDoc)
		private("PUT /api/v1/docs/{id}/members", s.setDocMembers)
		private("GET /api/v1/docs/{id}/updates", s.docUpdates)
		private("POST /api/v1/docs/{id}/updates", s.postDocUpdate)
		private("POST /api/v1/docs/{id}/snapshot", s.postDocSnapshot)
		private("POST /api/v1/docs/{id}/search-index", s.indexDoc)
		private("POST /api/v1/docs/{id}/presence", s.docPresence)
		private("GET /api/v1/docs/{id}/versions", s.listDocVersions)
		private("POST /api/v1/docs/{id}/versions", s.createDocVersion)
		private("GET /api/v1/docs/{id}/versions/{vid}", s.getDocVersion)
		private("GET /api/v1/docs/{id}/comments", s.docComments)
		private("POST /api/v1/docs/{id}/comments", s.docComments)
		private("PATCH /api/v1/docs/{id}/comments/{cid}", s.resolveDocComment)

		private("GET /api/v1/wiki/spaces", s.listSpaces)
		private("POST /api/v1/wiki/spaces", s.createSpace)
		private("GET /api/v1/wiki/spaces/{sid}", s.getSpace)
		private("PATCH /api/v1/wiki/spaces/{sid}", s.updateSpace)
		private("DELETE /api/v1/wiki/spaces/{sid}", s.deleteSpace)
		private("POST /api/v1/wiki/spaces/{sid}/files", s.addSpaceFiles)
		private("GET /api/v1/assistant", s.getAssistant)
		private("GET /api/v1/assistant/access", s.getAssistantAccess)
		private("PUT /api/v1/assistant/access", s.setAssistantAccess)
		private("GET /api/v1/assistant/connectors", s.listAssistantConnectors)
		private("POST /api/v1/assistant/connectors", s.saveAssistantConnector)
		private("GET /api/v1/assistant/connectors/{cid}/accounts", s.assistantConnectorAccounts)
		private("PUT /api/v1/assistant/connectors/{cid}/accounts", s.assistantConnectorAccounts)
		private("POST /api/v1/assistant/roster", s.readAssistantRoster)
		private("POST /api/v1/assistant/drafts", s.prepareAssistantDraft)
		private("GET /api/v1/assistant/drafts", s.listAssistantDrafts)
		private("POST /api/v1/assistant/drafts/{did}/confirm", s.confirmAssistantDraft)
		private("DELETE /api/v1/assistant/drafts/{did}", s.confirmAssistantDraft)
		private("GET /api/v1/assistant/notify-routes", s.getAssistantNotifyRoutes)
		private("PUT /api/v1/assistant/notify-routes", s.setAssistantNotifyRoute)
		private("POST /api/v1/assistant/enable", s.enableAssistant)
		private("PUT /api/v1/assistant/settings", s.updateAssistant)
		private("POST /api/v1/assistant/open", s.openAssistant)
		private("PUT /api/v1/assistant/mode", s.setAssistantMode)
		private("GET /api/v1/assistant/providers", s.listProviders)
		private("POST /api/v1/assistant/providers", s.createProvider)
		// ห้องทดสอบน้องชมพู (organization admins).
		private("GET /api/v1/assistant/eval/settings", s.getEvalSettings)
		private("PUT /api/v1/assistant/eval/settings", s.putEvalSettings)
		private("GET /api/v1/assistant/eval/personas", s.listEvalPersonas)
		private("POST /api/v1/assistant/eval/personas", s.createEvalPersona)
		private("PUT /api/v1/assistant/eval/personas/{id}", s.updateEvalPersona)
		private("DELETE /api/v1/assistant/eval/personas/{id}", s.deleteEvalPersona)
		private("GET /api/v1/assistant/eval/cases", s.listEvalCases)
		private("POST /api/v1/assistant/eval/cases", s.createEvalCase)
		private("PUT /api/v1/assistant/eval/cases/{id}", s.updateEvalCase)
		private("POST /api/v1/assistant/eval/cases/approve", s.approveEvalCases)
		private("POST /api/v1/assistant/eval/seed", s.importEvalSeed)
		private("POST /api/v1/assistant/eval/import", s.importEvalSet)
		private("POST /api/v1/assistant/eval/canary", s.prepareEvalCanary)
		private("POST /api/v1/assistant/eval/manual", s.importEvalManual)
		private("GET /api/v1/assistant/eval/runs", s.listEvalRuns)
		private("POST /api/v1/assistant/eval/runs", s.startEvalRun)
		private("GET /api/v1/assistant/eval/runs/{id}", s.getEvalRun)
		private("GET /api/v1/assistant/eval/runs/{id}/results", s.listEvalResults)
		private("GET /api/v1/assistant/eval/runs/{id}/results.csv", s.evalResultsCSV)
		private("POST /api/v1/assistant/eval/runs/{id}/pause", s.evalRunAction("pause"))
		private("POST /api/v1/assistant/eval/runs/{id}/resume", s.evalRunAction("resume"))
		private("POST /api/v1/assistant/eval/runs/{id}/stop", s.evalRunAction("stop"))
		private("POST /api/v1/assistant/eval/emergency-stop", s.emergencyStopEval)
		private("PUT /api/v1/assistant/providers/{pid}", s.updateProvider)
		private("DELETE /api/v1/assistant/providers/{pid}", s.deleteProvider)
		private("POST /api/v1/assistant/providers/{pid}/test", s.testProvider)
		private("GET /api/v1/assistant/stats", s.assistantStats)
		private("GET /api/v1/assistant/kb", s.listKB)
		private("POST /api/v1/assistant/kb", s.createKB)
		private("POST /api/v1/assistant/kb/search", s.searchKBTest)
		private("PUT /api/v1/assistant/kb/{did}", s.updateKB)
		private("DELETE /api/v1/assistant/kb/{did}", s.archiveKB)
		private("GET /api/v1/training/me", s.trainingMe)
		private("POST /api/v1/training/national-id", s.trainingNationalID)
		private("POST /api/v1/training/upload", s.trainingUpload)
		private("GET /api/v1/training/summary", s.trainingSummary)
		private("GET /api/v1/training/overview", s.trainingOverview)
		private("DELETE /api/v1/wiki/spaces/{sid}/files/{fid}", s.removeSpaceFile)
		public("POST /api/v1/media/webhook", s.mediaWebhook)

		public("POST /api/v1/auth/web/login", s.webLogin)
		public("POST /api/v1/auth/web/register", s.webRegister)
		public("POST /api/v1/auth/web/refresh", s.webRefresh)
		public("POST /api/v1/auth/web/logout", s.webLogout)
		public("POST /api/v1/auth/web/handoff", s.exchangeHandoff)
		public("GET /api/v1/auth/thaid/start", s.thaidStart)
		public("GET /api/v1/auth/thaid/callback", s.thaidCallback)
		private("POST /api/v1/web-handoff", s.createHandoff)
	}
	if ws != nil {
		mux.Handle("GET /ws", ws)
	}
	if s.Cfg.WebDir != "" && s.Cfg.Role != "realtime" {
		mux.Handle("GET /", s.webHandler())
	}
	if s.Cfg.OfficeDir != "" && s.Cfg.Role != "realtime" {
		mux.Handle("GET /office/", s.officeHandler())
	}
	return s.logging(mux)
}
