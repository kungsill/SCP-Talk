# Superadmin: account control and audit log on the web — design

Approved by the user on 16 พ.ย. 2569 ("ทำที่เสนอเลย ทั้งหมด").

## Intent

The system's owner (นานา) wants to handle accounts from the web instead of
server commands. Four things:

- reset anyone's password with a button;
- the person must change it right after logging in;
- see the audit log;
- suspend an account and enable it again, with its status visible.

## Design

### The superadmin flag

- `users.is_superadmin` is a system-wide flag, not an organization role.
  Anyone can create an organization, so an org role must not grant power over
  other people's accounts.
- It is set only from the server command line:
  `scptalk-server make-superadmin EMAIL` and `revoke-superadmin EMAIL`.
- `/me` and login responses carry `superadmin: true` for the user themselves.
- Every `/api/v1/admin/*` route returns 403 for anyone else.

### Accounts

`GET /api/v1/admin/users?q=` returns up to 500 accounts. It searches name and
email. Each row has:

- id, displayName, email (internal staff emails blank), title
- disabled, superadmin, managed, mustChangePassword, createdAt

### Reset

`POST /api/v1/admin/users/{id}/reset-password`:

- **Imported staff** go back to their org's temporary password, and the
  response returns `{"temporaryPassword": ""}`.
- **Anyone else** gets a random temporary password. It is returned once, in
  `temporaryPassword`, and shown on screen once.
- **Both cases:** a password change is required at the next login. The
  temporary password expires in 14 days. All sessions are revoked. An audit
  entry `admin.password_reset` is written.
- A superadmin cannot reset themselves. That returns 400; they use the normal
  change-password screen instead.

### Suspend and enable

`POST /api/v1/admin/users/{id}/disable` and `/enable`:

- Suspending revokes and kicks all sessions. Login then gives the existing
  403 `account_disabled`.
- A superadmin cannot suspend themselves (400).
- Audit entries: `admin.user_disabled` and `admin.user_enabled`.

### Audit log

`GET /api/v1/admin/audit?user=&action=&before=&limit=` (limit 100 by default,
200 at most):

- Newest first.
- `user` matches the actor or the target.
- `action` is a prefix, e.g. `auth.`.
- `before` is a timestamp, for paging.
- Each row includes the actor's name, the target's name when the target is a
  user, and the org's name.

### Web

- **Page:** `/admin`, titled "ผู้ดูแลระบบ", with two tabs:
  - **บัญชี:** search, a status chip (ใช้งาน or ระงับ, plus รอเปลี่ยนรหัส),
    and the buttons รีเซ็ตรหัสผ่าน, ระงับ/เปิดใช้ and ดูบันทึก.
  - **บันทึกการใช้งาน:** a category filter and "โหลดเพิ่ม".
- **Where it appears:** only for superadmins, as a workbench tile and in the
  desktop top menu.

## Non-goals

- No Android screen; the web works on phones.
- No editing of org roles here; the org page already does that.
- No deleting accounts.

## Left to the builder

- Thai labels for audit actions. Unknown actions show raw.
- The temporary password format: 10 characters of letters and digits, with
  look-alike characters left out.
