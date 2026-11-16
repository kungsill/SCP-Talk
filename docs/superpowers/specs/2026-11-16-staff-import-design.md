# Staff import and national-ID login — design

Approved by the user on 16 พ.ย. 2569 ("ทำเลยครับ" in reply to option ก).

## Intent

The hospital wants SCP Talk accounts ready for every working staff member, so
nobody has to self-register. The source is HR's staff file
(`INFOMATION_PERSON.xlsx`, 459 rows; 273 with สถานะปัจจุบัน = ทำงานปกติ).

- Username = the 13-digit national ID.
- First password = one shared temporary password chosen by the hospital,
  supplied only when the import runs.
- Department and position come from the file.

## Goals

- Import the active staff into one organization, in a three-level department
  tree กลุ่มภารกิจ → ฝ่าย/แผนก → หน่วยงาน, with name, position, phone and email.
- Log in with a national ID or an email, on the web and in the Android app.
- Force a new password on first login. Nothing else works until it is changed,
  and the new password must differ from the temporary one.
- **Option ก:** the temporary password expires 14 days after import. After that,
  an org admin (HRD) resets it to the temporary password again, which gives
  another 14 days.
- Re-running the import is safe:
  - it updates name, position, phone and department;
  - it never touches a password that someone has already changed.

## Non-goals

- Leavers, transfers and retirees are not imported. Disabling them later is
  left to the existing tools.
- No xlsx upload page. The import is an admin command run on the server
  machine.
- No new roles. HRD = the org's owner/admin.

## Anti-goals (PDPA)

- National IDs are never stored. The server stores `HMAC-SHA256(key, id)`,
  which is enough to log someone in but cannot be shown or listed. The key is
  `SCP_ID_KEY`, falling back to `SCP_JWT_SECRET`.
- National IDs never appear in logs, the audit trail, command output or git.
- No other columns of the file enter the system: no salary, bank, address,
  birthdate, blood type, religion or marital status.
- The temporary password is never in code, docs or git. It is read from
  `SCP_STAFF_INITIAL_PASSWORD` or prompted for. It is never passed as a
  command-line argument, because those show up in the process list.

## Approaches considered

- **ก (chosen):** one shared temporary password, forced change, expires after
  14 days, HRD can reset.
- **ข:** the same without expiry. Rejected: untouched accounts stay open
  forever to anyone who knows the ID.
- **ค:** a per-person password printed for each person. Rejected by the user
  as too much HRD work.

For the import mechanics:

- **Chosen:** a Python reader (`openpyxl` is already installed) picks the
  minimal fields from the active rows and pipes ASCII JSON to a Go CLI
  command, `scptalk-server import-staff`. No intermediate file holds the data.
- **Rejected:** a Go xlsx library, because it is a new dependency. Also
  rejected: a web upload, because the file would leave the machine through
  the browser.

## Design

### Database (migration 0015)

- `users` gets four columns, plus a unique index on `login_key`:
  - `login_key TEXT`
  - `must_change_password BOOLEAN DEFAULT FALSE`
  - `initial_password_expires_at BIGINT`
  - `managed_org_id TEXT`, the org that created the account
- `organizations` gets `staff_password_hash TEXT`: the bcrypt hash of the
  temporary password, kept so that a reset restores it.

### Login

1. If the identifier, after removing spaces and dashes, is 13 digits, the
   server looks the user up by login key. Otherwise it looks them up by email.
2. If a correct temporary password is past its expiry, the server returns
   403 `initial_password_expired` with the message
   "รหัสผ่านเริ่มต้นหมดอายุแล้ว กรุณาติดต่อ HRD".
3. Audit and rate-limit keys use a hash prefix, never the ID.

### Forced change

- While `must_change_password` is set, every authenticated route returns 403
  `password_change_required`. Only these stay open:
  - `GET /me`
  - `POST /me/password`
  - logout
- The WebSocket refuses the connection.
- `mustChangePassword` appears on `/me` and in login responses.
- Changing the password clears the flag and the expiry.

### HRD reset

- `POST /orgs/{id}/members/{uid}/reset-password`.
- Allowed for an owner or admin of that org, and only for accounts that the
  org's import created.
- It restores the stored temporary hash, sets 14 days, revokes sessions and
  writes an audit entry.
- The web member list shows a "รีเซ็ตรหัสผ่าน" button for those accounts.

### Import

- Validates the ID checksum and skips bad rows, reporting row numbers only.
- Display name = คำนำหน้า + ชื่อ + " " + นามสกุล. Title = ตำแหน่ง.
- When the email in the file already belongs to an account, the import links
  that account by login key and leaves its password alone.
- People without an email get an internal `staff-<random>@scp.local`.
- The command prints counts only.

### Clients

- **Web:** the login field becomes "เลขบัตรประชาชนหรืออีเมล" (a text field),
  and a forced change-password page appears before anything else.
- **Android:** the same field and the same forced page. Then a new build
  through `tools/publish-android.ps1`.

## Left to the builder

- Exact copy text.
- Placing the reset button.
- Wrapper script ergonomics.
