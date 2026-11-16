# Android Online Update Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Android app finds a newer APK on the SCP server, downloads it, checks SHA-256 and opens the installer.

**Architecture:** Go serves a manifest + APK from `SCP_APP_DIR`; client_core gets `androidRelease()`; the app has an `app_update.dart` service and a dialog; a PowerShell script publishes builds.

**Tech Stack:** Go net/http, Dart/Flutter (http, cryptography, open_filex, package_info_plus), PowerShell.

**Spec:** docs/superpowers/specs/2026-11-16-android-online-update-design.md

## Global Constraints

- Manifest file name `android.json`; fields `versionCode` (int), `versionName`, `file`, `sha256` (lowercase hex), `notes`.
- Endpoints `GET /api/v1/app/android` and `GET /api/v1/app/android/apk`, public; 404 code `no_release`.
- Copy: "มีรุ่นใหม่", "ภายหลัง", "อัปเดต", "ตรวจสอบอัปเดต", "ใช้รุ่นล่าสุดแล้ว", "ไฟล์ไม่ถูกต้อง ลองใหม่อีกครั้ง".
- Build number = `git rev-list --count HEAD`.

## Review Focus

- `file` with `../` or a path separator → server must 404, never serve outside the dir.
- Manifest present but APK missing → 404, not 500.
- Downloaded bytes that don't match `sha256` → file deleted, installer not opened.
- Server unreachable during the startup check → no dialog, no error noise.
- Same or older `versionCode` → no prompt.

---

### Task 1: Server release endpoints

**Files:** Modify `server/internal/config/config.go` (AppDir, `SCP_APP_DIR`, default `./data/app`); Create `server/internal/api/app_release.go`; Modify `server/internal/api/server.go` (routes); Test `server/internal/app/app_release_test.go`

- [ ] Test `TestAndroidRelease`: no manifest → 404 `no_release`; manifest + file → 200 with versionCode, versionName, sha256, size, url `/api/v1/app/android/apk`; apk GET returns the exact bytes with type `application/vnd.android.package-archive`; `file: "../x.apk"` → 404; manifest with missing file → 404.
- [ ] Run, watch fail; implement; run `go test ./...` green; commit.

### Task 2: Client + update service

**Files:** Modify `client_core/lib/src/api.dart` (`Future<Map<String, dynamic>?> androidRelease()` → null on 404); Create `app/lib/services/app_update.dart`; Test `app/test/app_update_test.dart`

**Interfaces — Produces:**
- `class AppRelease { int versionCode; String versionName; String sha256; int size; String notes; String url; static AppRelease? fromJson(Map<String,dynamic>?); bool newerThan(int build); }`
- `Future<File> downloadVerified(http.Client c, Uri u, String sha256, File dest, {void Function(int got, int total)? onProgress})` — throws `UpdateCheckFailed` and deletes `dest` on mismatch.

- [ ] Tests: fromJson null/valid; newerThan(> / = / <); downloadVerified ok (MockClient), mismatch throws and file is gone.
- [ ] Watch fail; implement; `flutter test` green; commit.

### Task 3: Update dialog in the app

**Files:** Create `app/lib/ui/update_prompt.dart` (`Future<void> checkForUpdate(BuildContext, AppState, {bool manual = false})`); Modify `home_page.dart` (once per launch, Android only), `me_page.dart` (tile "ตรวจสอบอัปเดต"), `AndroidManifest.xml` (`REQUEST_INSTALL_PACKAGES`); Test in `app/test/app_update_test.dart` (widget: newer release shows "มีรุ่นใหม่"; same build + manual shows "ใช้รุ่นล่าสุดแล้ว")

- [ ] Widget tests fail; implement with an injectable release fetcher + current build; tests + `flutter analyze` green; commit.

### Task 4: Publish script, install on the phone, prove the update path

**Files:** Create `tools/publish-android.ps1`; Modify `docs/03-setup-and-services.md`, `docs/02-work-log.md`

- [ ] Script: build `--release`? no — debug-signed release APK as today (`flutter build apk --release --build-number N --dart-define=SCP_BUILD_REV=...`), check kernel/so freshness, copy to `<AppDir>/scp-talk.apk` + `dist/SCP-Talk-Android.apk`, write `android.json`, update `dist/SHA256SUMS.txt`.
- [ ] Publish to `.local/webdev/data/app`; `curl /api/v1/app/android` shows N.
- [ ] Install build N on the phone by adb; publish N+1 (empty commit not needed: `-BuildNumber` override) and confirm the phone shows "มีรุ่นใหม่" and installs it.
- [ ] Docs + commit.
