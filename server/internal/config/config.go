// Package config loads server configuration from environment variables and an optional .env file.
package config

import (
	"bufio"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Addr             string
	DBDriver         string // postgres | sqlite
	DatabaseURL      string
	JWTSecret        []byte
	IDKey            []byte // SCP_ID_KEY: keys national-ID logins; falls back to the JWT secret
	AccessTTL        time.Duration
	RefreshTTL       time.Duration
	StorageDir       string
	AppDir           string // Android release manifest + APK for in-app updates
	MaxUploadBytes   int64
	BlockedExts      map[string]bool
	RegistrationMode string // open | invite | closed
	Role             string // all | api | realtime
	Broker           string // local | postgres
	TrustProxy       bool
	LogLevel         string
	TLSCert          string
	TLSKey           string
	RecallWindow     time.Duration
	ReminderLead     time.Duration
	// EvalTick (SCP_EVAL_TICK, default 30s): how often the evaluation room's
	// worker looks for work; 0 (as in tests) leaves the worker off.
	EvalTick       time.Duration
	CallRing       time.Duration // how long a call rings before it counts as missed
	SMSURL         string
	SMSToken       string
	FCMProject     string
	FCMCredentials string
	// iPhones: Apple's push service with a token key (.p8) from the Apple Developer account.
	APNSKeyFile string
	APNSKeyID   string
	APNSTeamID  string
	APNSTopic   string // the iOS app's bundle ID
	APNSHost    string
	VideoURL       string
	// Web-first meetings.
	PublicURL     string // e.g. https://talk.example.org; used for links handed to apps
	MeetingURL    string // e.g. https://meeting.example.org: the meetings-only site (same server); its /mcp lets people's own AI read their meetings
	WebDir        string // built web client (web/dist); empty disables serving
	OfficeDir     string // SCP Office web apps (word/, grid/, deck/, pdf/); empty disables /office/
	LiveKitURL    string // wss://media.example.org (ws:// only for loopback)
	LiveKitKey    string
	LiveKitSecret string
	// Face checks at clock-in: the local face service (tools/face_service) on
	// this machine. Empty URL: face scanning is "not ready" and records go to
	// HRD for review.
	// ApprovalsOff (SCP_APPROVALS=off) switches the approvals feature off: its
	// API answers "not found" and the web hides it (data is kept).
	ApprovalsOff bool
	// TermsOff (SCP_TERMS=off) skips asking people to accept the terms and
	// privacy notice (test setups); the hospital server keeps it on.
	TermsOff  bool
	FaceURL   string // http://127.0.0.1:8092 (loopback only)
	FaceToken string
	// BACKoffice time attendance API: SCP Talk clock-ins are sent there as one
	// more device. All three set: sending is on.
	BackofficeURL      string // https://host (the API is under /api/v1/time_attendance/)
	BackofficeToken    string
	BackofficeDeviceSN string
	// GIF search through GIPHY (empty key: off). Searches go from this server
	// to GIPHY, never from users' devices.
	GiphyKey string
	GiphyAPI string // default https://api.giphy.com
	// Online training (Google Apps Script web apps): send course evidence and
	// follow progress inside the knowledge base, without a second login. The
	// server calls the scripts with the member's national ID.
	TrainingURL          string // SCP_TRAINING_URL: evidence script (login/upload/getDashboard)
	TrainingDashboardURL string // SCP_TRAINING_DASHBOARD_URL: organization overview script
	TrainingPasscode     string // SCP_TRAINING_PASSCODE: the scripts' shared passcode
	TrainingAcademyURL   string // SCP_TRAINING_ACADEMY_URL: SCB Academy sign-up page
	// ThaID (DOPA digital ID) sign-in on the web: people confirm in the ThaID
	// app and are matched to their account by national ID. Client ID and
	// secret set: the login page shows the ThaID button.
	ThaIDClientID     string // SCP_THAID_CLIENT_ID
	ThaIDClientSecret string // SCP_THAID_CLIENT_SECRET
	ThaIDBase         string // SCP_THAID_BASE: default https://imauth.bora.dopa.go.th (sandbox: https://imauthsbx.bora.dopa.go.th)
	ThaIDRedirect     string // SCP_THAID_REDIRECT_URI: default SCP_PUBLIC_URL + /api/v1/auth/thaid/callback
	ThaIDScope        string // SCP_THAID_SCOPE: default "openid pid"
}

// LoadDotEnv reads KEY=VALUE lines from path into the process environment.
// Existing environment variables take precedence.
func LoadDotEnv(path string) error {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		v = strings.Trim(v, `"'`)
		if _, exists := os.LookupEnv(k); !exists {
			os.Setenv(k, v)
		}
	}
	return sc.Err()
}

func env(key, def string) string {
	if v, ok := os.LookupEnv(key); ok && v != "" {
		return v
	}
	return def
}

func Load() (*Config, error) {
	c := &Config{
		Addr:             env("SCP_ADDR", ":8080"),
		DBDriver:         strings.ToLower(env("SCP_DB_DRIVER", "sqlite")),
		DatabaseURL:      env("SCP_DATABASE_URL", "./data/scptalk.db"),
		StorageDir:       env("SCP_STORAGE_DIR", "./data/files"),
		AppDir:           env("SCP_APP_DIR", "./data/app"),
		RegistrationMode: strings.ToLower(env("SCP_REGISTRATION_MODE", "open")),
		Role:             strings.ToLower(env("SCP_ROLE", "all")),
		Broker:           strings.ToLower(env("SCP_BROKER", "auto")),
		LogLevel:         strings.ToLower(env("SCP_LOG_LEVEL", "info")),
		TLSCert:          env("SCP_TLS_CERT", ""),
		TLSKey:           env("SCP_TLS_KEY", ""),
		SMSURL:           env("SCP_SMS_URL", ""), SMSToken: env("SCP_SMS_TOKEN", ""),
		FCMProject: env("SCP_FCM_PROJECT", ""), FCMCredentials: env("SCP_FCM_CREDENTIALS", ""),
		APNSKeyFile: env("SCP_APNS_KEY_FILE", ""), APNSKeyID: env("SCP_APNS_KEY_ID", ""), APNSTeamID: env("SCP_APNS_TEAM_ID", ""),
		APNSTopic: env("SCP_APNS_TOPIC", "th.scp.talk"), APNSHost: env("SCP_APNS_HOST", "https://api.push.apple.com"),
		VideoURL: strings.TrimRight(env("SCP_VIDEO_URL", ""), "/"),
	}
	secret := env("SCP_JWT_SECRET", "")
	if len(secret) < 32 || strings.HasPrefix(secret, "CHANGE_TO_") {
		return nil, fmt.Errorf("SCP_JWT_SECRET must be set and at least 32 characters")
	}
	c.JWTSecret = []byte(secret)
	if k := env("SCP_ID_KEY", ""); k != "" {
		c.IDKey = []byte(k)
	}
	for name, value := range map[string]string{"SCP_SMS_URL": c.SMSURL, "SCP_VIDEO_URL": c.VideoURL} {
		if value == "" {
			continue
		}
		u, e := url.Parse(value)
		if e != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "https" && !(name == "SCP_SMS_URL" && u.Scheme == "http" && (u.Hostname() == "127.0.0.1" || u.Hostname() == "localhost"))) {
			return nil, fmt.Errorf("%s must be an HTTPS URL without credentials, query or fragment", name)
		}
	}
	if (c.FCMProject == "") != (c.FCMCredentials == "") {
		return nil, fmt.Errorf("SCP_FCM_PROJECT and SCP_FCM_CREDENTIALS must be configured together")
	}
	if (c.APNSKeyFile == "") != (c.APNSKeyID == "") || (c.APNSKeyFile == "") != (c.APNSTeamID == "") {
		return nil, fmt.Errorf("SCP_APNS_KEY_FILE, SCP_APNS_KEY_ID and SCP_APNS_TEAM_ID must be configured together")
	}

	var err error
	if c.AccessTTL, err = time.ParseDuration(env("SCP_ACCESS_TTL", "15m")); err != nil {
		return nil, fmt.Errorf("SCP_ACCESS_TTL: %w", err)
	}
	if c.RefreshTTL, err = time.ParseDuration(env("SCP_REFRESH_TTL", "720h")); err != nil {
		return nil, fmt.Errorf("SCP_REFRESH_TTL: %w", err)
	}
	if c.RecallWindow, err = time.ParseDuration(env("SCP_RECALL_WINDOW", "24h")); err != nil {
		return nil, fmt.Errorf("SCP_RECALL_WINDOW: %w", err)
	}
	if c.ReminderLead, err = time.ParseDuration(env("SCP_MEETING_REMINDER", "10m")); err != nil {
		return nil, fmt.Errorf("SCP_MEETING_REMINDER: %w", err)
	}
	if c.CallRing, err = time.ParseDuration(env("SCP_CALL_RING", "30s")); err != nil {
		return nil, fmt.Errorf("SCP_CALL_RING: %w", err)
	}
	if c.EvalTick, err = time.ParseDuration(env("SCP_EVAL_TICK", "30s")); err != nil {
		return nil, fmt.Errorf("SCP_EVAL_TICK: %w", err)
	}
	mb, err := strconv.ParseInt(env("SCP_MAX_UPLOAD_MB", "100"), 10, 64)
	if err != nil || mb <= 0 {
		return nil, fmt.Errorf("SCP_MAX_UPLOAD_MB must be a positive integer")
	}
	c.MaxUploadBytes = mb << 20
	c.TrustProxy, _ = strconv.ParseBool(env("SCP_TRUST_PROXY", "false"))

	c.BlockedExts = map[string]bool{}
	for _, e := range strings.Split(env("SCP_BLOCKED_EXTENSIONS", ".exe,.bat,.cmd,.com,.msi,.ps1,.vbs,.js,.jse,.scr,.hta,.cpl,.jar"), ",") {
		e = strings.ToLower(strings.TrimSpace(e))
		if e == "" {
			continue
		}
		if !strings.HasPrefix(e, ".") {
			e = "." + e
		}
		c.BlockedExts[e] = true
	}

	switch c.DBDriver {
	case "postgres", "sqlite":
	default:
		return nil, fmt.Errorf("SCP_DB_DRIVER must be postgres or sqlite")
	}
	switch c.RegistrationMode {
	case "open", "invite", "closed":
	default:
		return nil, fmt.Errorf("SCP_REGISTRATION_MODE must be open, invite or closed")
	}
	switch c.Role {
	case "all", "api", "realtime":
	default:
		return nil, fmt.Errorf("SCP_ROLE must be all, api or realtime")
	}
	if c.Broker == "auto" {
		if c.DBDriver == "postgres" {
			c.Broker = "postgres"
		} else {
			c.Broker = "local"
		}
	}
	if c.Broker != "local" && c.Broker != "postgres" {
		return nil, fmt.Errorf("SCP_BROKER must be auto, local or postgres")
	}
	if c.Broker == "postgres" && c.DBDriver != "postgres" {
		return nil, fmt.Errorf("SCP_BROKER=postgres requires SCP_DB_DRIVER=postgres")
	}
	if c.Role != "all" && c.Broker != "postgres" {
		return nil, fmt.Errorf("SCP_ROLE=%s (split API/realtime) requires the postgres broker", c.Role)
	}
	c.PublicURL = strings.TrimRight(env("SCP_PUBLIC_URL", ""), "/")
	c.MeetingURL = strings.TrimRight(env("SCP_MEETING_URL", ""), "/")
	c.WebDir = env("SCP_WEB_DIR", "")
	c.OfficeDir = env("SCP_OFFICE_DIR", "")
	c.LiveKitURL = strings.TrimRight(env("SCP_LIVEKIT_URL", ""), "/")
	c.LiveKitKey = env("SCP_LIVEKIT_KEY", "")
	c.LiveKitSecret = env("SCP_LIVEKIT_SECRET", "")
	switch strings.ToLower(env("SCP_APPROVALS", "on")) {
	case "off", "false", "0", "no":
		c.ApprovalsOff = true
	}
	if strings.EqualFold(env("SCP_TERMS", "on"), "off") {
		c.TermsOff = true
	}
	c.FaceURL = strings.TrimRight(env("SCP_FACE_URL", ""), "/")
	c.FaceToken = env("SCP_FACE_TOKEN", "")
	if c.FaceURL != "" {
		u, e := url.Parse(c.FaceURL)
		if e != nil || u.Scheme != "http" || !isLoopback(u.Hostname()) {
			return nil, fmt.Errorf("SCP_FACE_URL must be http:// on this machine (127.0.0.1)")
		}
		if len(c.FaceToken) < 24 {
			return nil, fmt.Errorf("SCP_FACE_TOKEN (24+ characters) must be set with SCP_FACE_URL")
		}
	}
	c.BackofficeURL = strings.TrimRight(env("SCP_BACKOFFICE_URL", ""), "/")
	c.BackofficeToken = env("SCP_BACKOFFICE_TOKEN", "")
	c.BackofficeDeviceSN = env("SCP_BACKOFFICE_DEVICE_SN", "")
	if c.BackofficeURL != "" {
		u, e := url.Parse(c.BackofficeURL)
		if e != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
			return nil, fmt.Errorf("SCP_BACKOFFICE_URL must be http(s)://host")
		}
		if c.BackofficeToken == "" || c.BackofficeDeviceSN == "" {
			return nil, fmt.Errorf("SCP_BACKOFFICE_TOKEN and SCP_BACKOFFICE_DEVICE_SN must be set with SCP_BACKOFFICE_URL")
		}
	}
	c.TrainingURL = env("SCP_TRAINING_URL", "")
	c.TrainingDashboardURL = env("SCP_TRAINING_DASHBOARD_URL", "")
	c.TrainingPasscode = env("SCP_TRAINING_PASSCODE", "")
	c.TrainingAcademyURL = env("SCP_TRAINING_ACADEMY_URL", "https://learning.kaorag.com/register/MOPH")
	for name, v := range map[string]string{"SCP_TRAINING_URL": c.TrainingURL, "SCP_TRAINING_DASHBOARD_URL": c.TrainingDashboardURL, "SCP_TRAINING_ACADEMY_URL": c.TrainingAcademyURL} {
		if v == "" {
			continue
		}
		u, e := url.Parse(v)
		if e != nil || u.Host == "" || (u.Scheme != "https" && !(u.Scheme == "http" && isLoopback(u.Hostname()))) {
			return nil, fmt.Errorf("%s must be an https:// address", name)
		}
	}
	if c.TrainingURL != "" && c.TrainingPasscode == "" {
		return nil, fmt.Errorf("SCP_TRAINING_PASSCODE must be set with SCP_TRAINING_URL")
	}
	c.GiphyKey = env("SCP_GIPHY_KEY", "")
	c.GiphyAPI = strings.TrimRight(env("SCP_GIPHY_API", "https://api.giphy.com"), "/")
	if c.PublicURL != "" {
		u, e := url.Parse(c.PublicURL)
		if e != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || (u.Scheme != "https" && !(u.Scheme == "http" && isLoopback(u.Hostname()))) {
			return nil, fmt.Errorf("SCP_PUBLIC_URL must be https (http only for localhost)")
		}
	}
	if c.MeetingURL != "" {
		u, e := url.Parse(c.MeetingURL)
		if e != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || (u.Path != "" && u.Path != "/") || (u.Scheme != "https" && !(u.Scheme == "http" && isLoopback(u.Hostname()))) {
			return nil, fmt.Errorf("SCP_MEETING_URL must be an https site address without a path (http only for localhost)")
		}
	}
	c.ThaIDClientID = env("SCP_THAID_CLIENT_ID", "")
	c.ThaIDClientSecret = env("SCP_THAID_CLIENT_SECRET", "")
	c.ThaIDBase = strings.TrimRight(env("SCP_THAID_BASE", "https://imauth.bora.dopa.go.th"), "/")
	c.ThaIDRedirect = env("SCP_THAID_REDIRECT_URI", "")
	c.ThaIDScope = env("SCP_THAID_SCOPE", "openid pid")
	if c.ThaIDClientID != "" || c.ThaIDClientSecret != "" {
		if c.ThaIDClientID == "" || c.ThaIDClientSecret == "" {
			return nil, fmt.Errorf("SCP_THAID_CLIENT_ID and SCP_THAID_CLIENT_SECRET must be set together")
		}
		for name, v := range map[string]string{"SCP_THAID_BASE": c.ThaIDBase, "SCP_THAID_REDIRECT_URI": c.ThaIDRedirect} {
			if v == "" {
				continue
			}
			u, e := url.Parse(v)
			if e != nil || u.Host == "" || u.User != nil || (u.Scheme != "https" && !(u.Scheme == "http" && isLoopback(u.Hostname()))) {
				return nil, fmt.Errorf("%s must be an https:// address", name)
			}
		}
		if c.ThaIDRedirect == "" && c.PublicURL == "" {
			return nil, fmt.Errorf("ThaID needs SCP_PUBLIC_URL (or SCP_THAID_REDIRECT_URI) for the callback address")
		}
		if !strings.Contains(" "+c.ThaIDScope+" ", " pid ") {
			return nil, fmt.Errorf("SCP_THAID_SCOPE must include pid (accounts are matched by national ID)")
		}
	}
	if c.LiveKitURL != "" || c.LiveKitKey != "" || c.LiveKitSecret != "" {
		u, e := url.Parse(c.LiveKitURL)
		if e != nil || u.Host == "" || u.User != nil || (u.Scheme != "wss" && !(u.Scheme == "ws" && isLoopback(u.Hostname()))) {
			return nil, fmt.Errorf("SCP_LIVEKIT_URL must be wss:// (ws:// only for localhost)")
		}
		if c.LiveKitKey == "" || len(c.LiveKitSecret) < 32 {
			return nil, fmt.Errorf("SCP_LIVEKIT_KEY and SCP_LIVEKIT_SECRET (32+ characters) must be set with SCP_LIVEKIT_URL")
		}
	}
	return c, nil
}

func isLoopback(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// NationalIDKey is the HMAC key for national-ID logins. Changing it (or the
// JWT secret when SCP_ID_KEY is unset) breaks those logins until the staff
// import is run again.
func (c *Config) NationalIDKey() []byte {
	if len(c.IDKey) > 0 {
		return c.IDKey
	}
	return c.JWTSecret
}
