// Command scptalk-server runs the SCP Talk backend (REST API + realtime WebSocket).
//
//	scptalk-server [serve]                      run the server (default)
//	scptalk-server migrate                      apply database migrations and exit
//	scptalk-server reset-password EMAIL PASS    set a user's password, revoke sessions
//	scptalk-server disable-user EMAIL           disable an account and revoke sessions
//	scptalk-server enable-user EMAIL            re-enable an account
//	scptalk-server version
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"scptalk/server/internal/api"
	"scptalk/server/internal/app"
	"scptalk/server/internal/auth"
	"scptalk/server/internal/config"
	"scptalk/server/internal/db"
)

func main() {
	envFile := flag.String("env", ".env", "path to .env file")
	flag.Parse()
	if err := config.LoadDotEnv(*envFile); err != nil {
		fatal("read env file", err)
	}
	cmd := "serve"
	args := flag.Args()
	if len(args) > 0 {
		cmd, args = args[0], args[1:]
	}
	if cmd == "version" {
		fmt.Println("scptalk-server", api.Version)
		return
	}
	cfg, err := config.Load()
	if err != nil {
		fatal("config", err)
	}
	level := slog.LevelInfo
	if cfg.LogLevel == "debug" {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: level}))

	d, err := db.Open(cfg.DBDriver, cfg.DatabaseURL)
	if err != nil {
		fatal("database", err)
	}
	defer d.Close()
	ctx := context.Background()
	applied, err := d.Migrate(ctx)
	if err != nil {
		fatal("migrate", err)
	}
	for _, m := range applied {
		log.Info("migration applied", "version", m)
	}

	switch cmd {
	case "serve":
		serve(cfg, d, log)
	case "migrate":
		fmt.Println("migrations up to date")
	case "reset-password":
		if len(args) != 2 {
			fatal("usage", errors.New("reset-password EMAIL NEW_PASSWORD"))
		}
		h, err := auth.HashPassword(args[1])
		if err != nil {
			fatal("hash", err)
		}
		email := strings.ToLower(strings.TrimSpace(args[0]))
		res, err := d.Exec(ctx, `UPDATE users SET password_hash = ?, updated_at = ? WHERE email = ?`, h, time.Now().UnixMilli(), email)
		mustOne(res, err, email)
		_, _ = d.Exec(ctx, `UPDATE sessions SET revoked_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?) AND revoked_at IS NULL`, time.Now().UnixMilli(), email)
		fmt.Println("password reset; all sessions revoked for", email)
	case "disable-user", "enable-user":
		if len(args) != 1 {
			fatal("usage", errors.New(cmd+" EMAIL"))
		}
		email := strings.ToLower(strings.TrimSpace(args[0]))
		res, err := d.Exec(ctx, `UPDATE users SET disabled = ?, updated_at = ? WHERE email = ?`, cmd == "disable-user", time.Now().UnixMilli(), email)
		mustOne(res, err, email)
		if cmd == "disable-user" {
			_, _ = d.Exec(ctx, `UPDATE sessions SET revoked_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?) AND revoked_at IS NULL`, time.Now().UnixMilli(), email)
		}
		fmt.Println(cmd, "done for", email)
	default:
		fatal("usage", fmt.Errorf("unknown command %q", cmd))
	}
}

func mustOne(res interface{ RowsAffected() (int64, error) }, err error, email string) {
	if err != nil {
		fatal("update", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		fatal("update", fmt.Errorf("no user with email %s", email))
	}
}

func serve(cfg *config.Config, d *db.DB, log *slog.Logger) {
	if err := os.MkdirAll(cfg.StorageDir, 0o750); err != nil {
		fatal("storage dir", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	a := app.Build(ctx, cfg, d, log)

	httpSrv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           a.Handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(sctx)
	}()
	log.Info("SCP Talk server starting", "addr", cfg.Addr, "role", cfg.Role, "db", cfg.DBDriver, "broker", cfg.Broker, "version", api.Version)
	var err error
	if cfg.TLSCert != "" && cfg.TLSKey != "" {
		err = httpSrv.ListenAndServeTLS(cfg.TLSCert, cfg.TLSKey)
	} else {
		err = httpSrv.ListenAndServe()
	}
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		fatal("http", err)
	}
	log.Info("server stopped")
}

func fatal(what string, err error) {
	fmt.Fprintf(os.Stderr, "scptalk-server: %s: %v\n", what, err)
	os.Exit(1)
}
