package db

import (
	"context"
	"path/filepath"
	"testing"
)

// A running server's database is copied whole and consistent (VACUUM INTO), and
// an existing backup is never overwritten.
func TestBackupTo(t *testing.T) {
	dir := t.TempDir()
	d, err := Open("sqlite", filepath.Join(dir, "live.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	ctx := context.Background()
	if _, err := d.SQL.ExecContext(ctx, `CREATE TABLE notes (body TEXT)`); err != nil {
		t.Fatal(err)
	}
	if _, err := d.SQL.ExecContext(ctx, `INSERT INTO notes VALUES ('บันทึกข้อความ')`); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "backup.db")
	if err := d.BackupTo(ctx, dest); err != nil {
		t.Fatal(err)
	}
	b, err := Open("sqlite", dest)
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	var body string
	if err := b.SQL.QueryRowContext(ctx, `SELECT body FROM notes`).Scan(&body); err != nil || body != "บันทึกข้อความ" {
		t.Fatalf("backup content: %q %v", body, err)
	}
	if err := d.BackupTo(ctx, dest); err == nil {
		t.Fatal("overwrote an existing backup")
	}
}
