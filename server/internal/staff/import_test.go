package staff

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"scptalk/server/internal/auth"
	"scptalk/server/internal/db"
)

var key = []byte("test-id-key")

// nid builds a valid national ID from 12 digits.
func nid(d12 string) string {
	sum := 0
	for i := 0; i < 12; i++ {
		sum += int(d12[i]-'0') * (13 - i)
	}
	return d12 + string(rune('0'+(11-sum%11)%10))
}

func setup(t *testing.T) (*db.DB, string) {
	t.Helper()
	d, err := db.Open("sqlite", filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	ctx := context.Background()
	if _, err := d.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	h, _ := auth.HashPassword("Owner123x")
	must(t, d, `INSERT INTO users (id,email,password_hash,display_name,created_at,updated_at) VALUES ('owner','owner@scp.local',?,'Owner',0,0)`, h)
	must(t, d, `INSERT INTO organizations (id,name,invite_code,created_by,created_at) VALUES ('org','รพ.','INV1','owner',0)`)
	must(t, d, `INSERT INTO org_members (org_id,user_id,role,joined_at) VALUES ('org','owner','owner',0)`)
	return d, "org"
}

func must(t *testing.T, d *db.DB, q string, args ...any) {
	t.Helper()
	if _, err := d.Exec(context.Background(), q, args...); err != nil {
		t.Fatal(err)
	}
}

func count(t *testing.T, d *db.DB, q string, args ...any) int {
	t.Helper()
	var n int
	if err := d.QueryRow(context.Background(), q, args...).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

var now = time.Date(2026, 11, 16, 9, 0, 0, 0, time.UTC)

func rows() []Row {
	return []Row{
		{NationalID: nid("110170023070"), Prefix: "นาง", FirstName: "สมศรี", LastName: "ใจดี", Position: "พยาบาลวิชาชีพ", Mission: "กลุ่มภารกิจด้านการพยาบาล", Division: "กลุ่มงานการพยาบาล", Unit: "งานผู้ป่วยนอก", Phone: "081-000-0001", Email: "somsri@hos.local"},
		{NationalID: nid("310050012345"), Prefix: "นาย", FirstName: "สมชาย", LastName: "รักงาน", Position: "นักวิชาการคอมพิวเตอร์", Mission: "กลุ่มภารกิจอำนวยการ", Division: "กลุ่มงานบริหารทั่วไป", Unit: "กลุ่มงานบริหารทั่วไป"},
		{NationalID: "1234567890123", FirstName: "ผิด", LastName: "เลข"},
	}
}

func TestImportCreatesAccountsDepartmentsAndMembership(t *testing.T) {
	d, org := setup(t)
	ctx := context.Background()
	rep, err := Import(ctx, d, key, org, "Temp1234x", rows(), Options{Days: 14, Now: now})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Created != 2 || rep.Skipped != 1 || len(rep.SkippedRows) != 1 || rep.SkippedRows[0] != 3 {
		t.Fatalf("report %+v", rep)
	}
	// Mission > division > unit, and a unit named like its division is not repeated.
	if rep.Departments != 5 || count(t, d, `SELECT COUNT(*) FROM departments WHERE org_id = ?`, org) != 5 {
		t.Fatalf("departments %+v", rep)
	}
	var name, title, phone, email, dep, hash string
	var mustChange bool
	var expires int64
	err = d.QueryRow(ctx, `SELECT u.display_name, u.title, u.phone, u.email, d.name, u.password_hash, u.must_change_password, u.initial_password_expires_at
		FROM users u JOIN org_members m ON m.user_id = u.id JOIN departments d ON d.id = m.department_id
		WHERE u.login_key = ? AND m.org_id = ? AND m.role = 'member' AND u.managed_org_id = ?`, auth.LoginKey(key, nid("110170023070")), org, org).
		Scan(&name, &title, &phone, &email, &dep, &hash, &mustChange, &expires)
	if err != nil {
		t.Fatal(err)
	}
	if name != "นางสมศรี ใจดี" || title != "พยาบาลวิชาชีพ" || phone != "081-000-0001" || email != "somsri@hos.local" || dep != "งานผู้ป่วยนอก" {
		t.Fatalf("got %q %q %q %q %q", name, title, phone, email, dep)
	}
	if !mustChange || expires != now.Add(14*24*time.Hour).UnixMilli() || !auth.CheckPassword(hash, "Temp1234x") {
		t.Fatalf("temp password: must=%v expires=%d", mustChange, expires)
	}
	// No national ID anywhere in clear.
	id := nid("110170023070")
	if count(t, d, `SELECT COUNT(*) FROM users WHERE email LIKE ? OR display_name LIKE ? OR login_key = ?`, "%"+id+"%", "%"+id+"%", id) != 0 {
		t.Fatal("national ID stored in clear")
	}
	// Someone without an email gets an internal one.
	if count(t, d, `SELECT COUNT(*) FROM users WHERE email LIKE 'staff-%@scp.local' AND login_key = ?`, auth.LoginKey(key, nid("310050012345"))) != 1 {
		t.Fatal("no internal email")
	}
	// The org keeps the temporary hash for HRD resets.
	var orgHash string
	if err := d.QueryRow(ctx, `SELECT staff_password_hash FROM organizations WHERE id = ?`, org).Scan(&orgHash); err != nil || !auth.CheckPassword(orgHash, "Temp1234x") {
		t.Fatalf("org hash: %v", err)
	}
}

func TestImportRerunUpdatesWithoutResettingPasswords(t *testing.T) {
	d, org := setup(t)
	ctx := context.Background()
	if _, err := Import(ctx, d, key, org, "Temp1234x", rows(), Options{Days: 14, Now: now}); err != nil {
		t.Fatal(err)
	}
	k := auth.LoginKey(key, nid("110170023070"))
	changed, _ := auth.HashPassword("Mine5678y")
	must(t, d, `UPDATE users SET password_hash = ?, must_change_password = FALSE, initial_password_expires_at = NULL WHERE login_key = ?`, changed, k)

	r := rows()
	r[0].Position = "พยาบาลวิชาชีพชำนาญการ"
	r[0].Unit = "งานผู้ป่วยใน"
	rep, err := Import(ctx, d, key, org, "Temp1234x", r, Options{Days: 14, Now: now.Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Created != 0 || rep.Updated != 2 || rep.Departments != 1 {
		t.Fatalf("report %+v", rep)
	}
	var title, dep, hash string
	var mustChange bool
	if err := d.QueryRow(ctx, `SELECT u.title, d.name, u.password_hash, u.must_change_password FROM users u JOIN org_members m ON m.user_id = u.id JOIN departments d ON d.id = m.department_id WHERE u.login_key = ?`, k).
		Scan(&title, &dep, &hash, &mustChange); err != nil {
		t.Fatal(err)
	}
	if title != "พยาบาลวิชาชีพชำนาญการ" || dep != "งานผู้ป่วยใน" || mustChange || !auth.CheckPassword(hash, "Mine5678y") {
		t.Fatalf("got %q %q must=%v", title, dep, mustChange)
	}
	if n := count(t, d, `SELECT COUNT(*) FROM users`); n != 3 {
		t.Fatalf("users %d", n)
	}
	if n := count(t, d, `SELECT COUNT(*) FROM departments WHERE org_id = ?`, org); n != 6 {
		t.Fatalf("departments %d", n)
	}
}

func TestImportLinksExistingAccountByEmail(t *testing.T) {
	d, org := setup(t)
	ctx := context.Background()
	own, _ := auth.HashPassword("Self1234z")
	must(t, d, `INSERT INTO users (id,email,password_hash,display_name,created_at,updated_at) VALUES ('self','somsri@hos.local',?,'Somsri',0,0)`, own)
	r := rows()[:1]
	r = append(r, Row{NationalID: nid("410050012345"), FirstName: "ซ้ำ", LastName: "อีเมล", Email: "SOMSRI@hos.local"})
	rep, err := Import(ctx, d, key, org, "Temp1234x", r, Options{Days: 14, Now: now})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Linked != 1 || rep.Created != 1 {
		t.Fatalf("report %+v", rep)
	}
	var hash, lk string
	var mustChange bool
	var managed *string
	if err := d.QueryRow(ctx, `SELECT password_hash, login_key, must_change_password, managed_org_id FROM users WHERE id = 'self'`).Scan(&hash, &lk, &mustChange, &managed); err != nil {
		t.Fatal(err)
	}
	if !auth.CheckPassword(hash, "Self1234z") || lk != auth.LoginKey(key, nid("110170023070")) || mustChange || managed != nil {
		t.Fatalf("linked account changed: must=%v managed=%v", mustChange, managed)
	}
	// A second person with the same email does not take over that account.
	if count(t, d, `SELECT COUNT(*) FROM users WHERE login_key = ? AND id <> 'self' AND email LIKE 'staff-%'`, auth.LoginKey(key, nid("410050012345"))) != 1 {
		t.Fatal("duplicate email not given its own account")
	}
	if count(t, d, `SELECT COUNT(*) FROM org_members WHERE org_id = ? AND user_id = 'self'`, org) != 1 {
		t.Fatal("linked account not added to the org")
	}
}

func TestImportDryRunWritesNothing(t *testing.T) {
	d, org := setup(t)
	rep, err := Import(context.Background(), d, key, org, "Temp1234x", rows(), Options{Days: 14, Now: now, DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Created != 2 || rep.Departments != 5 {
		t.Fatalf("report %+v", rep)
	}
	if n := count(t, d, `SELECT COUNT(*) FROM users`); n != 1 {
		t.Fatalf("dry run wrote %d users", n)
	}
}

func TestImportRejectsUnknownOrgAndWeakPassword(t *testing.T) {
	d, org := setup(t)
	if _, err := Import(context.Background(), d, key, "nope", "Temp1234x", rows(), Options{Days: 14, Now: now}); err == nil {
		t.Fatal("unknown org accepted")
	}
	if _, err := Import(context.Background(), d, key, org, "short", rows(), Options{Days: 14, Now: now}); err == nil {
		t.Fatal("weak password accepted")
	}
}
