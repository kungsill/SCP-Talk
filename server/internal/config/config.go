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
	AccessTTL        time.Duration
	RefreshTTL       time.Duration
	StorageDir       string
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
	SMSURL           string
	SMSToken         string
	FCMProject       string
	FCMCredentials   string
	VideoURL         string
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
		RegistrationMode: strings.ToLower(env("SCP_REGISTRATION_MODE", "open")),
		Role:             strings.ToLower(env("SCP_ROLE", "all")),
		Broker:           strings.ToLower(env("SCP_BROKER", "auto")),
		LogLevel:         strings.ToLower(env("SCP_LOG_LEVEL", "info")),
		TLSCert:          env("SCP_TLS_CERT", ""),
		TLSKey:           env("SCP_TLS_KEY", ""),
		SMSURL:           env("SCP_SMS_URL", ""), SMSToken: env("SCP_SMS_TOKEN", ""),
		FCMProject: env("SCP_FCM_PROJECT", ""), FCMCredentials: env("SCP_FCM_CREDENTIALS", ""),
		VideoURL: strings.TrimRight(env("SCP_VIDEO_URL", ""), "/"),
	}
	secret := env("SCP_JWT_SECRET", "")
	if len(secret) < 32 || strings.HasPrefix(secret, "CHANGE_TO_") {
		return nil, fmt.Errorf("SCP_JWT_SECRET must be set and at least 32 characters")
	}
	c.JWTSecret = []byte(secret)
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
	return c, nil
}
