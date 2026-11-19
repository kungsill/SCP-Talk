// Command scptalk-server runs the SCP Talk backend (REST API + realtime WebSocket).
//
//	scptalk-server [serve]                      run the server (default)
//	scptalk-server migrate                      apply database migrations and exit
//	scptalk-server reset-password EMAIL PASS    set a user's password, revoke sessions
//	scptalk-server disable-user EMAIL           disable an account and revoke sessions
//	scptalk-server enable-user EMAIL            re-enable an account
//	scptalk-server make-superadmin EMAIL        let an account manage every account on the web
//	scptalk-server revoke-superadmin EMAIL      take that away again
//	scptalk-server import-staff ORG [-days 14] [-dry-run] < staff.json
//	                                            create/update staff from HR (JSON on stdin,
//	                                            temporary password in SCP_STAFF_INITIAL_PASSWORD)
//	scptalk-server link-national-ids [-dry-run] < staff.json
//	                                            keep each account's national ID sealed (for the
//	                                            online-training records); nothing else changes
//	scptalk-server backup FILE                  copy the SQLite database to FILE while it runs
//	scptalk-server version
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"scptalk/server/internal/logfile"
	"strconv"
	"strings"
	"syscall"
	"time"

	"scptalk/server/internal/api"
	"scptalk/server/internal/app"
	"scptalk/server/internal/auth"
	"scptalk/server/internal/config"
	"scptalk/server/internal/db"
	"scptalk/server/internal/staff"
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
	// SCP_LOG_DIR: the server log as one file per day, kept SCP_LOG_KEEP_DAYS
	// days (default 365); without it the log goes to the console.
	var logOut io.Writer = os.Stdout
	if dir := os.Getenv("SCP_LOG_DIR"); dir != "" && cmd == "serve" {
		keep, _ := strconv.Atoi(os.Getenv("SCP_LOG_KEEP_DAYS"))
		lf, err := logfile.Open(dir, keep)
		if err != nil {
			fatal("log dir", err)
		}
		defer lf.Close()
		logOut = lf
	}
	log := slog.New(slog.NewJSONHandler(logOut, &slog.HandlerOptions{Level: level}))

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
	case "make-superadmin", "revoke-superadmin":
		if len(args) != 1 {
			fatal("usage", errors.New(cmd+" EMAIL"))
		}
		email := strings.ToLower(strings.TrimSpace(args[0]))
		res, err := d.Exec(ctx, `UPDATE users SET is_superadmin = ?, updated_at = ? WHERE email = ?`, cmd == "make-superadmin", time.Now().UnixMilli(), email)
		mustOne(res, err, email)
		fmt.Println(cmd, "done for", email)
	case "backup":
		if len(args) != 1 {
			fatal("usage", errors.New("backup FILE"))
		}
		if err := d.BackupTo(ctx, args[0]); err != nil {
			fatal("backup", err)
		}
		fmt.Println("backup written to", args[0])
	case "import-staff":
		importStaff(ctx, cfg, d, args)
	case "link-national-ids":
		fs := flag.NewFlagSet("link-national-ids", flag.ExitOnError)
		dry := fs.Bool("dry-run", false, "count matches, write nothing")
		if err := fs.Parse(args); err != nil {
			fatal("usage", err)
		}
		var in []staff.Row
		if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
			fatal("read staff json", err)
		}
		rep, err := staff.LinkNationalIDs(ctx, d, cfg.NationalIDKey(), in, *dry)
		if err != nil {
			fatal("link", err)
		}
		out, _ := json.Marshal(map[string]any{"rows": len(in), "dryRun": *dry, "report": rep})
		fmt.Println(string(out))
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

// importStaff reads staff rows (JSON array) from stdin. Only counts are
// printed: national IDs and names never reach the console or the log.
func importStaff(ctx context.Context, cfg *config.Config, d *db.DB, args []string) {
	fs := flag.NewFlagSet("import-staff", flag.ExitOnError)
	days := fs.Int("days", 14, "days the temporary password works")
	dry := fs.Bool("dry-run", false, "check everything, write nothing")
	if len(args) == 0 {
		fatal("usage", errors.New("import-staff ORG_ID_OR_NAME [-days 14] [-dry-run] < staff.json"))
	}
	org := args[0]
	if err := fs.Parse(args[1:]); err != nil {
		fatal("usage", err)
	}
	pw := os.Getenv("SCP_STAFF_INITIAL_PASSWORD")
	if pw == "" {
		fatal("usage", errors.New("set SCP_STAFF_INITIAL_PASSWORD to the temporary password"))
	}
	var in []staff.Row
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
		fatal("read staff json", err)
	}
	var orgID string
	rows, err := d.Query(ctx, `SELECT id FROM organizations WHERE id = ? OR name = ?`, org, org)
	if err != nil {
		fatal("organization", err)
	}
	n := 0
	for rows.Next() {
		n++
		_ = rows.Scan(&orgID)
	}
	rows.Close()
	if n != 1 {
		fatal("organization", fmt.Errorf("%d organizations match %q; use the organization id", n, org))
	}
	rep, err := staff.Import(ctx, d, cfg.NationalIDKey(), orgID, pw, in, staff.Options{Days: *days, DryRun: *dry})
	if err != nil {
		fatal("import", err)
	}
	out, _ := json.Marshal(map[string]any{"org": orgID, "rows": len(in), "dryRun": *dry, "report": rep})
	fmt.Println(string(out))
}
