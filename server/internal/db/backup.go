package db

import (
	"context"
	"errors"
	"fmt"
	"os"
)

// BackupTo writes a consistent copy of a SQLite database to dest while the server
// keeps running (VACUUM INTO). dest must not exist yet. PostgreSQL is backed up
// with its own tools (pg_dump).
func (d *DB) BackupTo(ctx context.Context, dest string) error {
	if d.Driver != "sqlite" {
		return errors.New("backup: use pg_dump for PostgreSQL")
	}
	if _, err := os.Stat(dest); err == nil {
		return fmt.Errorf("backup: %s already exists", dest)
	}
	_, err := d.SQL.ExecContext(ctx, `VACUUM INTO ?`, dest)
	return err
}
