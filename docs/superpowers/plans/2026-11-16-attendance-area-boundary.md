# ขอบเขตพื้นที่ลงเวลา Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** HRD เลือกพื้นที่ลงเวลาเป็นวงกลมหรือขอบเขตที่วาดบนแผนที่ และปุ่มลงเวลาบนมือถือกดได้เมื่ออยู่ในเขตเท่านั้น โดยเซิร์ฟเวอร์ตรวจซ้ำ

**Architecture:** แพ็กเกจ Go `internal/geo` (point-in-polygon, ระยะถึงขอบ, เส้นตัดกัน) ใช้ใน `attendance.go`; migration 0014 เพิ่ม 3 คอลัมน์; เว็บมี `lib/geo.ts` (สูตรเดียวกันเพื่อเปิด/ปิดปุ่ม) และ `AreaMap.tsx` (Leaflet) ใช้ทั้งหน้าตั้งค่าและหน้าลงเวลา

**Tech Stack:** Go, SQLite/PostgreSQL migrations, React + TS, `leaflet` 1.9.4 + `@types/leaflet` 1.9.x (pin ตรง), Vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-11-16-attendance-area-boundary-design.md`

## Global Constraints

- โหมด: `none` | `circle` | `polygon`; ค่าว่างในฐานข้อมูล = `circle` ถ้ามี office_lat/lng และรัศมี > 0 ไม่งั้น `none`
- polygon: 3–50 จุด `[lat, lng]`, lat ≤ 90, lng ≤ 180, ไม่ตัดกันเอง; ระยะเผื่อ 0–200 ม. ค่าเริ่มต้น 20
- polygon ผ่านเมื่อ อยู่ข้างใน หรือ ระยะถึงขอบ ≤ ระยะเผื่อ (ไม่ใช้ accuracy จาก client); วงกลมคงกฎเดิม
- ข้อความ: นอกเขต `อยู่นอกพื้นที่ลงเวลา (ห่างจากขอบประมาณ %d เมตร)`; ปุ่ม `ยังไม่ถึงพื้นที่ลงเวลา อีกประมาณ X ม.` / `อยู่ในพื้นที่ลงเวลา`
- ภาพแผนที่: `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}` (+ attribution "Esri, Maxar, Earthstar Geographics"); CSP `img-src` เพิ่ม `https://server.arcgisonline.com`
- สำรอง `.local/webdev` ก่อน migration ตามแบบ `.local/backups/web-before-<feature>-<timestamp>`

## Review Focus

- องค์กรเดิมที่ตั้งวงกลมไว้แล้ว ต้องยังบังคับรัศมีหลังอัปเกรด (Task 2 test `legacy circle still enforced`)
- จุดบนเส้นขอบพอดี / ระยะเผื่อ 0 (Task 1 test)
- เปลี่ยนจากขอบเขตกลับเป็นไม่จำกัด แล้วลงเวลาได้โดยไม่ส่งตำแหน่ง (Task 2)
- GPS ยังไม่ได้ค่าหรือถูกปฏิเสธบนมือถือ → ปุ่มเทาพร้อมเหตุผล ไม่ค้างหมุน (Task 4 Vitest `areaStatus` no position)
- แผนที่โหลดภาพไม่ได้ (ไม่มีเน็ต) → ยังวาด/บันทึกได้ (Task 3 Playwright ทำงานโดยไม่พึ่งภาพ)

---

### Task 1: เรขาคณิตฝั่งเซิร์ฟเวอร์

**Files:** Create `server/internal/geo/geo.go`, `server/internal/geo/geo_test.go`

**Interfaces — Produces:**
- `type Point struct{ Lat, Lng float64 }`
- `func Contains(poly []Point, p Point) bool`
- `func DistanceToEdgeM(poly []Point, p Point) float64` (ฉายแบบ equirectangular รอบ p)
- `func SelfIntersects(poly []Point) bool`
- `func Valid(poly []Point) error` (จำนวน 3–50, ช่วงพิกัด, ไม่ตัดกัน)

- [ ] เขียน `geo_test.go`: สี่เหลี่ยม ~100×100 ม. รอบ (16.7970, 102.1872): จุดกลาง Contains=true; จุดห่างขอบ 50 ม. ด้านนอก Contains=false และ DistanceToEdgeM ∈ [45, 55]; จุดบนขอบ DistanceToEdgeM < 1; รูปโบว์ (1,2 สลับ) SelfIntersects=true; 2 จุด → Valid error; 51 จุด → error; lat 91 → error
- [ ] `cd server && go test ./internal/geo/` → FAIL (package ไม่มี)
- [ ] เขียน `geo.go` → PASS
- [ ] Commit `Add geometry helpers for attendance areas`

### Task 2: กฎพื้นที่ใน API ลงเวลา + migration

**Files:** Create `server/internal/db/migrations/0014_attendance_area.sql`, `server/internal/app/attendance_area_test.go`; Modify `server/internal/api/attendance.go`, `server/internal/api/web.go` (CSP)

**Interfaces:**
- Consumes: `geo.Contains`, `geo.DistanceToEdgeM`, `geo.Valid`
- Produces (JSON ของ settings): `areaMode string`, `areaPolygon [][2]float64` (`[lat,lng]`), `areaMarginM int` เพิ่มจาก field เดิม
- migration: `area_mode TEXT NOT NULL DEFAULT ''`, `area_polygon TEXT NOT NULL DEFAULT ''` (JSON), `area_margin_m INTEGER NOT NULL DEFAULT 20`

- [ ] เขียน `TestAttendanceArea` (ใช้ `settings`/`clockAt` จาก attendance_test.go):
  - `legacy circle still enforced`: PUT แบบเดิมไม่มี areaMode + office/radius 100 → GET settings `areaMode == "circle"`; ลงเวลาไกล → 403
  - polygon 2 จุด → 400; โบว์ → 400; margin 201 → 400; `areaMode:"circle"` ไม่มี office → 400
  - polygon สี่เหลี่ยมเดียวกับ Task 1, margin 20: ไม่ส่งตำแหน่ง → 400 `location_required`; จุดกลาง → 200; ห่าง 50 ม. → 403 และข้อความมี "ห่างจากขอบประมาณ"; ห่าง 10 ม. (ในระยะเผื่อ) → 200 (ผู้ใช้อื่น/clock out)
  - ส่ง `accuracy: 5000` นอกเขต → ยัง 403
  - `areaMode:"none"` → ลงเวลาไม่ส่งตำแหน่ง → 200
  - CSP ของ `/` มี `https://server.arcgisonline.com` ใน img-src
- [ ] `go test ./internal/app/ -run TestAttendanceArea` → FAIL
- [ ] เขียน migration, load/save/validate, ตรวจใน `clock`, CSP → PASS; `go test ./... && go vet ./...` ผ่านทั้งหมด
- [ ] Commit `Let HRD restrict clock-in to a drawn boundary or a circle`

### Task 3: แผนที่วาดขอบเขตในหน้าตั้งค่า

**Files:** Create `web/src/lib/geo.ts`, `web/src/lib/geo.test.ts`, `web/src/pages/AreaMap.tsx`, `web/e2e/attendance-area.spec.ts`; Modify `web/src/lib/api.ts` (type `AttendanceSettings` + 3 field), `web/src/pages/AttendancePage.tsx` (Settings), `web/package.json` (leaflet 1.9.4, @types/leaflet ตรงรุ่น)

**Interfaces — Produces:**
- `type LatLng = [number, number]`
- `contains(poly: LatLng[], p: LatLng): boolean`, `distanceToEdgeM(poly, p): number`, `distanceM(a, b): number`, `areaM2(poly): number`, `perimeterM(poly): number`, `selfIntersects(poly): boolean`
- `areaStatus(s: AttendanceSettings, pos: {lat:number,lng:number,accuracy:number} | null): { kind: 'free' | 'inside' | 'outside' | 'waiting'; distanceM?: number }`
- `<AreaMap mode: 'circle'|'polygon' polygon: LatLng[] center: LatLng|null radiusM: number me?: LatLng|null editable: boolean onChange?(poly: LatLng[]): void onCenter?(c: LatLng): void />`

- [ ] Vitest `geo.test.ts`: ค่าเดียวกับ Task 1 (สี่เหลี่ยมรอบ 16.7970,102.1872) + `areaM2` ของสี่เหลี่ยม 100×100 ม. ∈ [9800,10200]; `areaStatus` none→free, polygon ไม่มีตำแหน่ง→waiting, ข้างใน→inside, ห่าง 50 ม. margin 20 →outside distance≈50, ห่าง 10 ม. →inside; circle legacy ตามรัศมี + min(accuracy,100)
- [ ] รัน → FAIL; เขียน `geo.ts` → PASS
- [ ] Playwright `attendance-area.spec.ts` (ผู้ดูแล): เปิด `/attendance` แท็บ ตั้งค่า เลือก `ขอบเขต` คลิกแผนที่ 4 จุด → เห็น "พื้นที่" > 0 ตร.ม.; บันทึก → reload แล้วยังเป็นขอบเขต 4 จุด (ผ่าน API GET); ช่องวงกลมมี label `ละติจูด` `ลองจิจูด` `รัศมี (ม.)` มองเห็น
- [ ] รัน → FAIL; เขียน AreaMap + Settings UI → PASS
- [ ] Commit `Draw the clock-in boundary on a satellite map`

### Task 4: ปุ่มลงเวลากดได้เมื่อถึงเขต

**Files:** Modify `web/src/pages/AttendancePage.tsx` (Mine), `web/e2e/attendance-area.spec.ts`

- [ ] Playwright: ผู้ดูแลตั้งเขตสี่เหลี่ยมผ่าน API; พนักงานเปิด `/attendance` ด้วย `geolocation` นอกเขต 300 ม. + `permissions:['geolocation']` → ปุ่ม `ลงเวลาเข้า` disabled และเห็น "ยังไม่ถึงพื้นที่ลงเวลา"; `context.setGeolocation` จุดกลาง → เห็น "อยู่ในพื้นที่ลงเวลา" ปุ่มกดได้ → กด → สถานะวันนี้มีเวลาเข้า
- [ ] รัน → FAIL; เขียน `watchPosition` (เคลียร์เมื่อออกจากหน้า), แถบสถานะ, แผนที่เล็ก (ไม่แก้ไขได้), ใช้ตำแหน่งล่าสุดตอนกด → PASS; `npx vitest run`, `npm run build`, e2e attendance เดิมยังผ่าน
- [ ] Commit `Enable clock-in only inside the attendance area`

### Task 5: ใช้จริงและบันทึก

- [ ] สำรอง `.local/webdev` → restart `tools/start-web-dev.ps1` (migration 0014) ตรวจ log ไม่มี error
- [ ] ผู้ใช้วาดเขตรอบตำแหน่งปัจจุบันบนคอม แล้วบนโทรศัพท์ (แอป → พื้นที่ทำงาน → ลงเวลา) เห็นสถานะ/ปุ่มถูกต้อง; ลองตั้งเขตไกลออกไป → ปุ่มเทา
- [ ] work log + แถว O2 ใน `docs/08-core-priorities.md`; code review ทั้ง branch; commit
