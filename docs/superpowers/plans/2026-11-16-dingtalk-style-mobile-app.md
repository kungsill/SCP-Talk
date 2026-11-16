# แอปมือถือแบบ DingTalk (แอปผสม) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** แอป Android `th.scp.talk` มีแถบล่าง แชต · เอกสาร · พื้นที่ทำงาน · รายชื่อ · ฉัน และเปิดหน้าเว็บงานสำนักงาน/เอกสารภายในแอปโดยไม่ล็อกอินซ้ำ ทดสอบผ่านบนโทรศัพท์จริง

**Architecture:** เว็บได้ "โหมดฝัง" (`?embed=1`) ที่ซ่อนแถบเมนูเว็บ แอป Flutter เพิ่ม `WebBridge` (handoff ครั้งแรก, จำ origin, ออกจากระบบเว็บ) + `WebModulePage` (InAppWebView + นโยบายนำทางที่ทดสอบได้แยก) + `WorkbenchPage`/`DocsTabPage` แล้วจัดแท็บใหม่ใน `HomePage`

**Tech Stack:** Flutter 3.32.5 / Dart 3.8.1, AGP 8.7.3, Kotlin 2.1.0, minSdk 23, compileSdk 36; `flutter_inappwebview` 6.1.5 (pin ตรง); React + Vite + Vitest + Playwright; Go server (ไม่คาดว่าต้องแก้)

**Spec:** `docs/superpowers/specs/2026-11-16-dingtalk-style-mobile-app-design.md`

## Global Constraints

- แท็บตามลำดับ: `แชต`, `เอกสาร`, `พื้นที่ทำงาน`, `รายชื่อ`, `ฉัน`
- path ของไอคอน: อนุมัติ `/approvals`, ลงเวลา `/attendance`, งาน `/tasks`, ฟอร์ม `/forms`, ไฟล์ `/drive`, เอกสาร `/docs`, คลังความรู้ `/wiki`, องค์กร `/org` (เฉพาะ `Org.isAdmin`), ประชุม = `MeetingsPage` native
- handoff: `api.webHandoff(next)` → `next` ต้องผ่าน `validNextPath` (≤200 ตัว ขึ้นต้น `/` ไม่มี `#` ช่องว่าง `\`) URL ที่ได้มี origin ของเว็บ (`SCP_PUBLIC_URL`) ซึ่งอาจต่างจาก server URL ของแอป → origin ของเว็บเอาจาก URL handoff เสมอ
- web logout: `POST /api/v1/auth/web/logout` ต้องมี header `X-SCP-Web: 1` และ cookie `scp_refresh`
- ข้อความ UI ภาษาไทย ไม่โชว์ฟอร์มล็อกอินเว็บในแอป
- ไม่กดกล่องขอสิทธิ์บนโทรศัพท์แทนผู้ใช้; ใช้ DB ทดสอบ `.local/webdev` พอร์ต 8088
- โทรศัพท์ทดสอบ serial `35aae42e0506`, ใช้ `adb reverse tcp:8088 tcp:8088`, server URL ในแอป `http://localhost:8088`
- Flutter: `C:\src\flutter\bin\flutter.bat`; adb: `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`

## Review Focus

- handoff หมดอายุ/ใช้แล้ว หรือ session เว็บหมด → เว็บพาไป `/login` → แอปต้อง handoff ใหม่เองครั้งเดียว ไม่วนลูป ถ้ายังล้มให้ข้อความ + ปุ่มลองใหม่ (Task 2 test `login_redirect_relogin_once`)
- เปลี่ยนองค์กรในแอป → หน้าเว็บต้องแสดงองค์กรเดียวกัน (`org=<id>` ใน URL ฝัง; Task 1 test + Task 3)
- ออกจากระบบแอปแล้วกดไอคอนอีกครั้ง ต้องไม่เห็นข้อมูลบัญชีเดิม (Task 4 acceptance บนเครื่อง)
- ลิงก์ในเว็บไป `/chats/<id>` หรือ `/meet/<id>` หรือเว็บภายนอก ต้องไม่เปิดในกรอบ WebView (Task 2 tests)
- หน้าเว็บโหมดฝังที่ 393px ต้องไม่เลื่อนแนวนอนทุก path (Task 1 Playwright)

---

### Task 1: เว็บโหมดฝังในแอป

**Files:**
- Create: `web/src/lib/embed.ts`, `web/src/lib/embed.test.ts`, `web/e2e/embed.spec.ts`
- Modify: `web/src/main.tsx` (เรียก `initEmbed` ก่อน render), `web/src/pages/Layout.tsx` (ซ่อน header เมื่อฝัง), `web/src/styles.css` (`.shell.embedded .content` ไม่มี padding บนของ topbar)

**Interfaces:**
- Produces: `initEmbed(search: string, store: Pick<Storage,'getItem'|'setItem'> | null, setOrg: (id: string) => void): boolean` และ `isEmbedded(): boolean` (อ่าน `sessionStorage['scp.embed'] === '1'`, storage พังคืน false)

- [ ] **Step 1: เขียน Vitest ที่ล้ม** `embed.test.ts`:
  - `initEmbed('?embed=1', mem, setOrg)` → true และ `mem.getItem('scp.embed') === '1'`
  - `initEmbed('?embed=1&org=o1', mem, setOrg)` → `setOrg` ถูกเรียกด้วย `'o1'`
  - `initEmbed('', mem, setOrg)` เมื่อ `mem` มี `scp.embed=1` อยู่แล้ว → true (โหลดหน้าถัดไปยังฝังอยู่)
  - `initEmbed('?embed=1', null, setOrg)` → true ไม่ throw
  - `initEmbed('?org=o1', mem, setOrg)` (ไม่มี embed) → false และไม่เรียก `setOrg`
- [ ] **Step 2:** `cd web && npx vitest run src/lib/embed.test.ts` → FAIL (module not found)
- [ ] **Step 3:** เขียน `embed.ts` ให้ผ่าน (`setOrg` ใน main คือ `prefs.set('org', id)`) แล้วต่อเข้ากับ `main.tsx` และ `Layout` (`<div className={'shell' + (isEmbedded() ? ' embedded' : '')}>`, ไม่ render `<header>` เมื่อฝัง; Onboarding/error ยังแสดง)
- [ ] **Step 4:** `npx vitest run` → ทั้งหมด PASS
- [ ] **Step 5: Playwright** `embed.spec.ts` ตาม pattern ของ `web/e2e/tasks.spec.ts` (สร้างผู้ใช้/องค์กรผ่าน API): viewport 393×851, สำหรับแต่ละ path ใน `/approvals /attendance /tasks /forms /drive /docs /wiki /org` เปิด `path?embed=1` แล้ว assert `page.locator('header.topbar')` count 0 และ `scrollWidth <= innerWidth`; อีกกรณี `/tasks` ไม่มี embed ในแท็บใหม่ → header มองเห็น
- [ ] **Step 6:** `npm run build && npx playwright test e2e/embed.spec.ts` → PASS (stack ต้องรันอยู่ตามที่ e2e อื่นใช้)
- [ ] **Step 7:** Commit `Add embedded web mode for the app's workbench`

### Task 2: นโยบายนำทางและรายการพื้นที่ทำงาน (Dart ล้วน)

**Files:**
- Create: `app/lib/ui/web_nav_policy.dart`, `app/lib/ui/workbench_items.dart`, `app/test/workbench_test.dart`

**Interfaces:**
- Produces:
  - `enum WebNavAction { allow, openChat, openMeeting, relogin, external }`
  - `class WebNavDecision { final WebNavAction action; final String? id; }`
  - `WebNavDecision decideWebNav(Uri target, Uri webOrigin)` — origin ต่าง (scheme/host/port) → `external`; path `/login` → `relogin`; `/chats/<id>` → `openChat(id)`; `/meet/<id>` → `openMeeting(id)`; scheme `about`/`blob`/`data` → `allow`; อื่น → `allow`
  - `class WorkbenchItem { final String label; final IconData icon; final String? path; final String section; }` (`path == null` = ประชุม native)
  - `List<WorkbenchItem> workbenchItems({required bool isAdmin})` — section `งานสำนักงาน`: อนุมัติ ลงเวลา งาน ฟอร์ม ประชุม; `เอกสารและความรู้`: ไฟล์ เอกสาร คลังความรู้; `จัดการ`: องค์กร (เมื่อ isAdmin)
  - `String embedPath(String path, String? orgId)` → `'$path?embed=1'` + `'&org=$orgId'` เมื่อมี (encode)
  - `class ReloginGuard { bool tryRelogin(); void reset(); }` — อนุญาต relogin ครั้งเดียวจนกว่าจะโหลดหน้าสำเร็จ (`reset`)

- [ ] **Step 1: เขียน test ที่ล้ม** `workbench_test.dart`:
  - `decideWebNav(Uri.parse('http://localhost:8088/tasks?embed=1'), origin)` → allow
  - `.../login?next=%2Ftasks` → relogin; `.../chats/c1` → openChat id `c1`; `.../meet/m9` → openMeeting id `m9`
  - `http://localhost:9999/tasks` และ `https://example.com/` → external
  - `workbenchItems(isAdmin: false)` ไม่มี path `/org`, มี 8 รายการ; `isAdmin: true` มี 9 รายการและ path ตามลำดับ `['/approvals','/attendance','/tasks','/forms',null,'/drive','/docs','/wiki','/org']`
  - `embedPath('/drive', 'o 1')` == `'/drive?embed=1&org=o%201'`; `embedPath('/drive', null)` == `'/drive?embed=1'`; ผลทุกตัวผ่านกฎ `validNextPath` (ไม่มี `#`/ช่องว่าง/`\`, ≤200)
  - `login_redirect_relogin_once`: `ReloginGuard` → `tryRelogin()` true ครั้งแรก false ครั้งที่สอง, หลัง `reset()` true อีกครั้ง
- [ ] **Step 2:** `cd app && C:\src\flutter\bin\flutter.bat test test/workbench_test.dart` → FAIL (import ไม่พบ)
- [ ] **Step 3:** เขียนสองไฟล์ให้ผ่าน
- [ ] **Step 4:** รันซ้ำ → PASS
- [ ] **Step 5:** Commit `Add workbench catalog and in-app web navigation policy`

### Task 3: WebBridge และหน้า WebView

**Files:**
- Create: `app/lib/services/web_bridge.dart`, `app/lib/ui/web_module_page.dart`, `app/lib/ui/docs_tab_page.dart`
- Modify: `app/pubspec.yaml` (`flutter_inappwebview: 6.1.5`), `app/android/app/src/main/AndroidManifest.xml` (`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `CAMERA`), `app/lib/state/app_state.dart` (ถือ `WebBridge`, เรียก `webBridge.signOut()` ใน `logout()` และ reset เมื่อสลับองค์กร/บัญชี)

**Interfaces:**
- Consumes: `decideWebNav`, `embedPath`, `ReloginGuard` (Task 2); `ScpApi.webHandoff(String next) → Future<Uri>`
- Produces:
  - `class WebBridge { WebBridge(Future<Uri> Function(String next) handoff); Uri? get origin; Future<Uri> entryUrl(String next, {bool forceHandoff = false}); Future<void> signOut(); void reset(); }` — `entryUrl`: ยังไม่เคย handoff หรือ `forceHandoff` → `api.webHandoff(next)` แล้วจำ `origin`; ไม่งั้น `origin.resolve(next)`. `signOut`: อ่าน cookie `scp_refresh` ของ origin ผ่าน `CookieManager`, POST `/api/v1/auth/web/logout` ด้วย `Cookie` + `X-SCP-Web: 1` (ไม่สนผลลัพธ์ผิดพลาดเครือข่าย), แล้ว `deleteAllCookies()` + ล้าง web storage, `reset()`
  - `WebModulePage({required String title, required String path})` — AppBar ชื่อ + ปุ่มรีเฟรช; บน Windows/ไม่ใช่ Android ใช้ `launchUrl(await api.webHandoff(path))` แทน (ไม่ฝัง)
  - `DocsTabPage()` — `SegmentedButton` เอกสาร/ไฟล์/คลังความรู้ → `/docs` `/drive` `/wiki` ใน WebView ตัวเดียว (`loadUrl` เมื่อสลับ)
- ตัวจัดการใน WebView (ใช้ร่วมกันผ่าน widget ภายใน `web_module_page.dart` ชื่อ `ScpWebView({required String path, Key? key})`):
  - `shouldOverrideUrlLoading` → `decideWebNav`: `relogin` → ถ้า `guard.tryRelogin()` โหลด `entryUrl(path, forceHandoff: true)` ไม่งั้นแสดง "เปิดหน้าไม่สำเร็จ" + ปุ่ม "ลองใหม่"; `openChat` → `Navigator.push(ChatPage(conversationId: id))`; `openMeeting` → `launchUrl(await api.webHandoff('/meet/$id'))` external; `external` → `launchUrl` external; `onLoadStop` ที่ไม่ใช่ `/login`/`/handoff` → `guard.reset()`
  - `onGeolocationPermissionsShowPrompt` → ขอ `ACCESS_FINE_LOCATION` จาก Android ตอนนั้น (ไม่ขอล่วงหน้า) แล้วตอบตามผล
  - `onDownloadStartRequest` → ดาวน์โหลดด้วย `http` แนบ cookie ของ origin ลง `getTemporaryDirectory()` แล้ว `OpenFilex.open`; ชื่อไฟล์จาก `suggestedFilename` (ตัด `/` `\`)
  - file input ใช้ตัวเลือกไฟล์ของระบบ (ค่าเริ่มต้นของ InAppWebView บน Android) ตรวจว่าเลือกกล้องได้
  - `PopScope`: back → `canGoBack()` ? `goBack()` : pop
  - `InAppWebViewSettings(useHybridComposition: true, geolocationEnabled: true, mediaPlaybackRequiresUserGesture: true, supportMultipleWindows: false)`

- [ ] **Step 1: ลองความเสี่ยงก่อน** เพิ่ม dependency แล้ว `flutter pub get` และ `flutter build apk --debug` → สำเร็จ ถ้าไม่สำเร็จเพราะความเข้ากัน เปลี่ยนเป็น `webview_flutter` + `webview_flutter_android` ตามที่ spec ระบุ แล้วจดเหตุผล
- [ ] **Step 2: test ที่ล้มสำหรับ WebBridge** เพิ่มใน `workbench_test.dart` โดยส่งฟังก์ชัน handoff ปลอมที่นับจำนวนครั้ง (AppState ส่ง `api.webHandoff` จริง):
  - `entryUrl('/tasks?embed=1')` ครั้งแรกเรียก handoff 1 ครั้ง ได้ URL handoff และ `origin` = `http://localhost:8088`
  - ครั้งที่สอง `entryUrl('/drive?embed=1')` ไม่เรียก handoff ได้ `http://localhost:8088/drive?embed=1`
  - `forceHandoff: true` เรียก handoff อีกครั้ง; หลัง `reset()` `origin` เป็น null
- [ ] **Step 3:** รัน → FAIL; เขียน `WebBridge` (แยก cookie/http ของ `signOut` ไว้ในเมธอดที่ test ไม่เรียก) → PASS
- [ ] **Step 4:** เขียน `WebModulePage`/`ScpWebView`/`DocsTabPage` และแก้ manifest/AppState; `flutter analyze` → No issues
- [ ] **Step 5:** Commit `Open web modules inside the Android app with single sign-on`

### Task 4: แถบล่างแบบ DingTalk และหน้าพื้นที่ทำงาน

**Files:**
- Create: `app/lib/ui/workbench_page.dart`
- Modify: `app/lib/ui/home_page.dart` (5 แท็บ), `app/lib/ui/chat_list_page.dart` (ปุ่มกระดิ่งพร้อม `Badge` จำนวน `engine.unreadNotifications` เปิด `NotificationsPage(onOpenConversation: ...)`), `app/test/messaging_widget_test.dart` หรือ `app/test/workbench_test.dart`

**Interfaces:**
- Consumes: `workbenchItems`, `WebModulePage`, `DocsTabPage`, `MeetingsPage`, `NotificationsPage`
- Produces: `WorkbenchPage({required bool isAdmin})` — หัวข้อ section + `GridView` 4 คอลัมน์ ไอคอนในกล่องมุมโค้ง + ชื่อใต้ไอคอน; tap: `path == null` → push `MeetingsPage`; อื่น → push `WebModulePage(title: label, path: embedPath(path, org.id))`

- [ ] **Step 1: widget test ที่ล้ม**:
  - `WorkbenchPage(isAdmin: false)` มีข้อความ `อนุมัติ`, `ลงเวลา`, `งาน`, `ฟอร์ม`, `ประชุม`, `ไฟล์`, `เอกสาร`, `คลังความรู้` และไม่มี `องค์กร`; `isAdmin: true` มี `องค์กร`
  - `HomePage` แบบจอแคบ (ใช้ AppState ปลอมตาม pattern ใน `messaging_widget_test.dart`): `NavigationBar` มีป้ายตามลำดับ `แชต`, `เอกสาร`, `พื้นที่ทำงาน`, `รายชื่อ`, `ฉัน`
  - หน้าแชตมีปุ่ม tooltip `แจ้งเตือน`
- [ ] **Step 2:** `flutter test` → FAIL
- [ ] **Step 3:** เขียน `WorkbenchPage`, จัด `destinations`/`switch (tab)` ใหม่ใน `home_page.dart` (`openConversation` ยังตั้ง `tab = 0`), เพิ่มกระดิ่งใน `chat_list_page.dart`; NavigationRail บนจอกว้างใช้ 5 รายการเดียวกัน
- [ ] **Step 4:** `flutter test` และ `flutter analyze` → PASS / No issues; `cd ../client_core && dart test` ยังผ่าน
- [ ] **Step 5:** Commit `Rearrange the app into DingTalk-style tabs with a workbench`

### Task 5: ทดสอบบนโทรศัพท์จริงและส่งมอบ

**Files:**
- Modify: `docs/02-work-log.md`, `docs/08-core-priorities.md` (แถวใหม่ M1), `dist/` (APK ใหม่ + `SHA256SUMS.txt`)

- [ ] **Step 1:** เปิด `tools/start-web-dev.ps1` (background), `adb -s 35aae42e0506 reverse tcp:8088 tcp:8088`, `flutter build apk --debug`, `adb install -r build/app/outputs/flutter-apk/app-debug.apk`
- [ ] **Step 2:** ผู้ใช้ตั้ง server `http://localhost:8088` และล็อกอินบนโทรศัพท์ (บัญชีทดสอบ); Claude ถ่ายภาพหน้าจอผ่าน `adb exec-out screencap -p` ตรวจทีละข้อ:
  1. แถบล่าง 5 แท็บ ภาษาไทย
  2. เปิดครบ 8 ไอคอน (9 ถ้าเป็นผู้ดูแล) ไม่เจอหน้าล็อกอินเว็บ ไม่เห็นเมนูเว็บ
  3. ส่งใบลาจากมือถือ → อนุมัติจากเว็บบน PC → สถานะในมือถืออัปเดต
  4. ลงเวลา: ผู้ใช้กดอนุญาตตำแหน่ง → ลงเวลาสำเร็จ; ครั้งต่อไปปฏิเสธ → ข้อความไทยอธิบาย
  5. Drive: อัปโหลดรูปถ่ายจากกล้อง → เห็นตัวอย่างบน PC
  6. ฟอร์ม/ลงเวลา: ส่งออก CSV → เปิดได้บนโทรศัพท์
  7. ปุ่มย้อนกลับของ Android ย้อนในเว็บก่อนแล้วปิดหน้า
  8. ลิงก์จากงานที่สร้างจากแชต → เปิดแชต native
  9. ออกจากระบบ → ล็อกอินบัญชีอื่น → เปิดไอคอนเห็นข้อมูลบัญชีใหม่เท่านั้น
  10. แชตปกติ + แชตเข้ารหัสยังส่ง/รับได้
- [ ] **Step 3:** ข้อใดล้ม → systematic-debugging แล้วแก้แบบ TDD (test ก่อน) ใน task ที่เป็นเจ้าของโค้ด แล้วทดสอบซ้ำบนเครื่อง
- [ ] **Step 4:** ขอ code review ของทั้ง branch (superpowers:requesting-code-review) แก้เฉพาะที่ยืนยันแล้ว
- [ ] **Step 5:** build APK ลง `dist/SCP-Talk-Android-debug.apk` อัปเดต `SHA256SUMS.txt`, บันทึก work log + แถว M1 ใน docs/08 พร้อมผลจริงแต่ละข้อ แล้ว commit `Record DingTalk-style mobile app acceptance on a real phone`
