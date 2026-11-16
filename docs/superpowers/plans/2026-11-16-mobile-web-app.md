# Mobile Web App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On phones the website looks like the Android app (bottom tabs, workbench, Me page, role-based tiles) and can be added to the iPhone home screen.

**Architecture:** `Layout` switches to a mobile shell by a media query; new pages `/work` and `/me`; a pure `workbench.ts` mirrors the Android item list; static manifest + icons in `web/public`.

**Tech Stack:** React 18 + React Router, Vite, Playwright, Vitest, Go (MIME).

**Spec:** docs/superpowers/specs/2026-11-16-mobile-web-app-design.md

## Global Constraints

- Breakpoint `(max-width: 760px)`; tabs in order แชต `/chats` · เอกสาร `/docs` · พื้นที่ทำงาน `/work` · รายชื่อ `/contacts` · ฉัน `/me`.
- Admin = `myRole` is `admin` or `owner`.
- Embedded mode (`?embed=1`) shows neither top bar nor bottom tabs.
- No horizontal scroll at 393 px.

## Review Focus

- Embedded pages inside the Android app must not grow a bottom bar.
- Desktop (1280 px) keeps the existing top bar and gets no bottom bar.
- Content must not hide behind the fixed bottom bar (last item reachable), including iPhone safe-area.
- Member vs admin: องค์กร tile only for admin/owner.
- `/manifest.webmanifest` served as `application/manifest+json`; icons load.

---

### Task 1: Workbench model
`web/src/lib/workbench.ts` — `isAdmin(role: string): boolean`, `workbenchItems(admin: boolean): WorkbenchItem[]` (`{label, path, section, color, icon}`), same order/sections/colors as Android. Test `workbench.test.ts`.

### Task 2: Mobile shell, /work, /me, docs segments
`Layout.tsx` (mobile header + `.tabbar`), `WorkbenchPage.tsx`, `MePage.tsx`, `DocsSegments` in docs/drive/wiki on mobile, routes in `App.tsx`, CSS. E2E `web/e2e/mobile.spec.ts`: tabs order, no topbar, member/admin tiles, segments switch, Me + logout, phone width on every tab, desktop unchanged; `embed.spec.ts` also asserts no `.tabbar`.

### Task 3: Home-screen install
`web/public/manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png`; `index.html` meta; Go `web.go` MIME for `.webmanifest` + test. E2E: manifest JSON name/start_url/icons reachable.

### Task 4: Deploy to dev server, docs, commit
Rebuild web, check on the phone's browser, work log.
