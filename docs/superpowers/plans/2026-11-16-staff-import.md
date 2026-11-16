# Staff Import and National-ID Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Pre-create the 273 working staff from the HR file. They log in with a national ID and a temporary password, which they must change; the temporary password expires after 14 days and HRD can reset it.

**Architecture:** One migration. An `auth` helper for national IDs. Changes to login, `requireAuth`, `changePassword` and the WebSocket check. A `staff` package with an `Import` function, driven by a CLI command fed JSON from a Python xlsx reader. Then the web and Android UIs.

**Tech Stack:** Go (net/http, modernc sqlite), React + Vite + Playwright, Flutter + client_core, Python openpyxl.

**Spec:** docs/superpowers/specs/2026-11-16-staff-import-design.md

## Global Constraints

- National IDs are never stored, logged, audited or printed. Only `HMAC-SHA256(key, digits)` is stored, as hex.
- Temporary password: only from `SCP_STAFF_INITIAL_PASSWORD` or a prompt. Never in argv, code, docs or git.
- Expiry is 14 days (`--days` can override it). Error code `initial_password_expired`: "รหัสผ่านเริ่มต้นหมดอายุแล้ว กรุณาติดต่อ HRD".
- Error code `password_change_required`: "กรุณาเปลี่ยนรหัสผ่านก่อนใช้งาน". Allowed while it is pending: `GET /api/v1/me`, `POST /api/v1/me/password`, `POST /api/v1/auth/logout`.
- Only these fields are imported: national ID, คำนำหน้า, ชื่อ, นามสกุล, ตำแหน่ง, หน่วยงาน, ฝ่าย/แผนก, กลุ่มภารกิจ, เบอร์โทรศัพท์, อีเมล. Rows must have สถานะปัจจุบัน = ทำงานปกติ.

## Review Focus

- A temporary-password user hitting any other API, or the WebSocket, must be refused.
- Changing the password to the same temporary password must be refused.
- Re-running the import must not reset a password someone already changed, and must not duplicate departments.
- An admin of a different org must not be able to reset an imported user's password.
- A national ID typed with spaces or dashes must still log in, and an ID with a wrong checksum is rejected at import.

---

### Task 1: Server: national-ID login, forced change, expiry, reset

**Files:**
- Create: `server/internal/db/migrations/0015_staff_login.sql`, `server/internal/auth/nationalid.go`, `server/internal/auth/nationalid_test.go`, `server/internal/app/staff_login_test.go`
- Modify: `config.go` (`IDKey`), `auth_handlers.go`, `server.go` (`requireAuth`/`authenticate`, route), `orgs.go` (member `managed` flag and reset handler)

**Interfaces:**
- `auth.NormalizeNationalID(s string) (string, bool)` removes spaces and dashes, and reports whether the result is 13 digits.
- `auth.ValidNationalID(d string) bool` checks the checksum.
- `auth.LoginKey(key []byte, digits string) string`
- `userDTO.MustChangePassword bool` with JSON `mustChangePassword,omitempty`. It is set only for self (login responses and `/me`).
- `memberDTO.Managed bool` with JSON `managed,omitempty`.
- `POST /api/v1/orgs/{id}/members/{uid}/reset-password` returns 204.

Tests, in `TestStaffLogin` and its subtests, seed an imported user directly in the database:
- ID login works, including with dashes.
- The response says `mustChangePassword`.
- Other routes return 403 `password_change_required`; `/me` returns 200.
- The WebSocket is refused.
- Changing to the same password returns 400.
- A change clears the flag.
- An expired temporary password returns 403 `initial_password_expired`.
- The reset works for an admin of the managing org. It returns 404 for another org's admin, and 403 for a member.

### Task 2: Import command

**Files:**
- Create: `server/internal/staff/import.go`, `server/internal/staff/import_test.go`, `tools/staff_from_xlsx.py`, `tools/import-staff.ps1`
- Modify: `server/cmd/scptalk-server/main.go` (`import-staff`)

**Interfaces:**
- `staff.Row{NationalID, Prefix, FirstName, LastName, Position, Unit, Division, Mission, Phone, Email string}` in JSON camelCase.
- `staff.Import(ctx, d *db.DB, key []byte, orgID, password string, rows []Row, opt Options) (Report, error)`
- `Options{Days int; DryRun bool; Now time.Time}`
- `Report{Created, Updated, Linked, Skipped int; SkippedRows []int; Departments int}`

Tests:
- Creates users, departments and memberships.
- A re-run updates and does not reset a changed password.
- Departments are not duplicated.
- An existing email gets linked, with its password kept.
- A bad checksum is skipped.
- A dry run writes nothing.

### Task 3: Web

- The login field becomes "เลขบัตรประชาชนหรืออีเมล", as a text field.
- `ForcedPasswordPage`, gated in `Layout` when `user.mustChangePassword`.
- The OrgPage member row gets a "รีเซ็ตรหัสผ่าน" button for managed members.
- Tests: e2e `web/e2e/staff-login.spec.ts` (seeded with the import CLI against the dev server database is not possible from Playwright, so it seeds through a test-only path). See the ruling in the ledger.

### Task 4: Android

- `User.mustChangePassword` in client_core.
- `AppStatus.mustChangePassword` with a forced page.
- The login field accepts a national ID.
- Widget test, then publish a new build.

### Task 5: Run the import on the dev server, and update the work log
