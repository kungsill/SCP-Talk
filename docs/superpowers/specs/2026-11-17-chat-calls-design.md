# Voice and video calls from chat — design

Date: 2026-11-17 · Status: approved by the user ("ทำครบตามที่เสนอ")

## Why

Staff want to call each other from a chat the way they do in LINE, not book a
meeting. Some are on hospital LAN, some on 4G; the system will be served from
the user's own domain, so calls must work across networks (TURN).

## What the user approved

1. Chat header has **โทรเสียง** and **วิดีโอคอล** buttons, for direct and group
   chats, on web (computer + iPhone) and the Android app.
2. People being called see an **incoming call screen**: caller name and
   picture, ringing sound, รับสาย / ปฏิเสธ. Unanswered calls stop after 30 s.
3. Android rings even when the app is closed (push).
4. The chat records each call: "โทรเสียง 5:32", "สายที่ไม่ได้รับ", "ปฏิเสธสาย".

## Approaches considered

- **A. Calls as LiveKit rooms run by the Go server (chosen).** Same media server,
  token signing and TURN as meetings; the server owns call state (ringing,
  answered, ended) and writes the chat record. One media path to deploy.
- B. Peer-to-peer WebRTC with our own signalling. No media server load for 1:1,
  but needs a separate path for groups and its own TURN handling; two systems.
- C. Reuse the meeting feature as is (create a meeting, post a link). Already
  exists; no ringing, no accept/decline, no call record. Not what was asked.

## Design

### Server
- Tables `calls` (conversation, org, caller, kind audio|video, status
  ringing|active|ended, outcome, timestamps) and `call_members` (per invited
  person: ringing|joined|declined|missed|left).
- `POST /api/v1/conversations/{id}/calls {kind}` starts a call (members only;
  not in secret chats). If the conversation already has a live call, returns it
  so the caller joins instead of starting a second one. Returns call + media
  grant for the caller.
- `GET /api/v1/calls/active` — calls currently ringing me (for page load / app
  start). `GET /api/v1/calls/{id}`.
- `POST /api/v1/calls/{id}/accept` → media grant; `/decline`; `/leave`
  (caller leaving before anyone answers = cancel).
- Room name `scp-call-{id}`; tokens from the existing `mediaToken` (microphone
  and camera, so an audio call can turn video on).
- Ends when: everyone declines/misses (direct: the one callee), 30 s ring
  timeout with nobody answering, or fewer than two people remain joined.
  Ending deletes the LiveKit room.
- Realtime: `call.ringing` to invited members, `call.updated` to all members
  on every state change.
- Push (FCM, data-only, high priority): `{type: call, callId, kind}` with a
  neutral text ("มีสายเรียกเข้า"), never names — same rule as messages.
  `{type: call.end}` lets the phone stop ringing.
- Chat record: one message of type `call`, sent by the caller, body is the
  readable Thai summary (older clients show it as text).

### Web
- Chat header: phone and video buttons (meeting button stays).
- Global incoming-call card (any page): avatar, name, kind, ring tone made
  with Web Audio (no audio file), รับสาย / ปฏิเสธ.
- `/call/:id` page, dark full screen: outgoing "กำลังโทร…" with ring-back,
  then timer; mute, camera, hang up; remote video large + self preview; group
  grid. Works embedded (`?embed=1`) for the Android app.
- Call messages render as a small call card (icon + summary) in chat.

### Android app
- Chat app bar: call buttons open the web call page inside the app's web view
  (no native media SDK); the web view grants microphone/camera only on
  `/call/` and `/meet/` pages after the Android permission prompt.
- `call.ringing` while the app is open → full-screen incoming call page with
  the phone's ringtone. App closed → FCM call notification (calls channel,
  ringtone, full-screen intent) that opens the incoming call page.

## Left to the builder (my calls)
- Ring timeout 30 s (config `SCP_CALL_RING_SECONDS` for tests).
- Group call stays open while ≥2 people are in it; late joiners can tap the
  "กำลังโทรอยู่ — เข้าร่วม" bar in the chat.
- A person in another call still gets rung (no busy detection yet).
- iPhone (web) only rings while the page is open; needs HTTPS for mic/camera.

## Deployment (separate doc)
VPS with one public IP: Caddy on 443 for `talk.` and `meet.`, LiveKit TURN on
UDP 3478 and TLS 5349 (`turn.`), media on 7881/TCP and 7882/UDP.
