# Photo Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A full-screen picture editor (pen, box, arrow, text, mosaic blur, rotate, crop, undo/redo). It opens from "ตรวจก่อนส่ง" and from the chat photo viewer.

**Architecture:** The edit is an ordered list of ops replayed onto a canvas. Rotate and crop replace the canvas, and later ops use the new coordinates. Pure geometry and history live in `lib/photoedit.ts` with tests. Drawing lives in `lib/photoedit-render.ts`, and the UI in `pages/PhotoEditor.tsx`.

**Tech Stack:** React 18, TypeScript, Canvas 2D, vitest, Playwright (Chrome) check script.

**Spec:** `docs/superpowers/specs/2026-12-03-photo-editor-design.md`

## Global Constraints

- No new dependencies. Nothing leaves the device while editing.
- Work at most 2560 px on the long side. Output is `image/jpeg` at quality 0.9, named `<base>-แก้ไข.jpg`.
- Mosaic block = max(8, round(longSide / 60)) px of the current canvas.
- Six colours: `#ef4444 #facc15 #22c55e #3b82f6 #ffffff #111827`. Stroke width = size(1..5) × longSide / 400.
- Thai labels. Keys: Ctrl+Z undo, Ctrl+Y and Ctrl+Shift+Z redo, Esc cancel (confirm if edited).
- Rendered with createPortal on document.body, like PhotoViewer.

## Review Focus

- A picture that cannot be decoded (HEIC on Chrome) must show "เปิดรูปนี้แก้ไม่ได้" and not crash. Pinned in Task 2's check.
- Undo after a rotate or crop must restore the earlier orientation and size. Pinned in the Task 1 test `replay size`.
- Crop dragged outside the picture or to zero size must be clamped, with a minimum of 16 px. Pinned in the Task 1 test `clampCrop`.
- Mosaic must really hide the pixels: a blurred area's pixels must differ from the original. Pinned in the Task 2 check.
- Sending from the viewer must leave the original message untouched and only stage a new file. Pinned in the Task 3 check.

---

### Task 1: Ops, history and geometry (`web/src/lib/photoedit.ts`)

**Interfaces — Produces:**
- `type Pt = {x:number;y:number}`, `type Rect = {x:number;y:number;w:number;h:number}`
- `type Op = {k:'pen';pts:Pt[];color:string;width:number} | {k:'rect'|'arrow';a:Pt;b:Pt;color:string;width:number} | {k:'text';at:Pt;text:string;color:string;size:number} | {k:'blur';pts:Pt[];width:number} | {k:'blurRect';a:Pt;b:Pt} | {k:'rotate'} | {k:'crop';rect:Rect}`
- `sizeAfter(w:number,h:number,ops:Op[]):{w:number;h:number}`
- `type History = {ops:Op[];redo:Op[]}`; `push(h,op)`, `undo(h)`, `redo(h)`, `replaceAt(h,i,op)`
- `normRect(a:Pt,b:Pt):Rect`; `clampCrop(r:Rect,w:number,h:number,min=16):Rect`
- `dragCrop(r:Rect,handle:'nw'|'ne'|'sw'|'se'|'move',dx:number,dy:number,w:number,h:number):Rect`
- `arrowHead(a:Pt,b:Pt,width:number):[Pt,Pt,Pt]`; `workSize(w,h,max=2560)`; `editedName(name:string):string`
- `strokeWidth(size:number,w:number,h:number)`; `mosaicBlock(w,h)`
- `textBox(op,measure:(s:string,px:number)=>number):Rect` (for hit-testing text to drag)

- [ ] Write `photoedit.test.ts`: `replay size` (1000×500 + rotate → 500×1000; + crop {0,0,200,300} → 200×300), `history` (push clears redo; undo/redo round-trip), `clampCrop` (negative x → 0; w>w-x trimmed; w<16 → 16), `dragCrop` ('se' +50 grows; 'move' stays inside), `editedName('a.png')==='a-แก้ไข.jpg'`, `workSize(5120,2560)` → 2560×1280, `mosaicBlock(600,400)===10`, `mosaicBlock(100,100)===8`.
- [ ] Run `npx vitest run src/lib/photoedit.test.ts` and expect FAIL.
- [ ] Implement, run again, expect PASS. Commit.

### Task 2: Render and editor UI (`web/src/lib/photoedit-render.ts`, `web/src/pages/PhotoEditor.tsx`, CSS)

**Interfaces:**
- Consumes Task 1.
- Produces `render(src: HTMLCanvasElement, ops: Op[]): HTMLCanvasElement` and `loadSource(blob: Blob): Promise<HTMLCanvasElement>` (downscaled with workSize, throws if it cannot decode).
- Produces `PhotoEditor({ source, name, actions, onCancel })`, where `source: Blob` and `actions: { label: string; icon: ReactNode; primary?: boolean; run: (file: File) => void | Promise<void> }[]`.

- [ ] Draw each op in order. Rotate and crop make a new canvas. Blur draws a pixelated copy of the current canvas, clipped to the stroke (lineWidth `width`, round caps) or to the rect.
- [ ] Build the UI: top bar with ✕, ↶, ↷ and the action buttons; the canvas fitted in the stage; the tool bar with pen, box, arrow, text, blur (sub: brush or box), rotate and crop; colours and a size slider (1–5, default 3).
- [ ] Wire the pointer events. Text opens an input at the tap point, and Enter or a tap elsewhere commits it. With the text tool, dragging an existing text in the current segment moves it (`replaceAt`). Crop mode shows a rect with four handles and "ตัด" / "ยกเลิก".
- [ ] Add a scratchpad Chrome check: open the editor from the staged preview, draw a pen line, add a box, add text, blur a box, rotate, crop, undo once, export. Check that the pixels in the blurred area differ from the original, and that a HEIC-like broken blob shows the error. Commit.

### Task 3: Entry points

- [ ] `UploadPreview`: add a ✏️ "แก้ไขรูป" button on image items (not while sending), via the prop `onEdit(key)`. In `Conversation` Composer, `onEdit` opens PhotoEditor with the staged file. Its action "เสร็จ" replaces the item (revoke the old URL, keep the key order).
- [ ] `PhotoViewer`: add a ✏️ "แก้ไขรูป" button for pictures, and the new prop `onSendEdited?: (f: File) => void`. Its actions are "บันทึก" (saveBlob) and, when `onSendEdited` is set, "ส่ง", which closes the editor and the viewer. `Conversation` passes `onSendEdited` only when the chat is neither secret nor a bot, and stages the file through the new Composer prop `incoming: File[] | null` plus `onIncomingTaken()`.
- [ ] Extend the Chrome check: viewer, then edit, then send. "ตรวจก่อนส่ง" shows `*-แก้ไข.jpg`, and the original message is still there. Check the phone layout at 393×780.
- [ ] Run tsc, vitest and the build. Commit, update the bundle, VERSION and the Thai work log, then commit again.
