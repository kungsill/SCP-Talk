# SCP Meeting Lab

Isolated phase 0 SDK experiment. This is not the SCP Talk meeting feature.
Package `th.scp.scp_meeting_spike` installs alongside `th.scp.talk`.
Only synthetic identities `windows` and `android` enter `phase0-lab`.
Microphone/camera start disabled; use their buttons manually to test devices.

## Reproduce

Prerequisites: the existing Flutter 3.32.5 toolchain, Android SDK, VS2019 C++/ATL,
Python, official LiveKit server and optional CLI in `.local/media`.
Server v1.13.11 and CLI v2.19.3 were downloaded from official GitHub releases
and verified against their respective release SHA256 manifests.
To download them again, run `tools/setup-meeting-lab.ps1 -WithDemo` from PowerShell.

1. From repository root run `python tools/meeting_lab.py` and keep it running.
2. Reverse emulator TCP ports 17880, 17881 and 18781 with `adb reverse`.
3. Build/run this Flutter app on Windows and Android. The app autojoins with
   microphone and camera off, then sends a data-channel ping every 3 seconds.
4. Optional: `python tools/meeting_demo.py` publishes the official CLI's bundled
   synthetic video. It never captures the desktop, microphone or camera.
5. Inspect `.local/media/telemetry.jsonl` for connected/data_received/video_stats.
   Increasing decoded frame counts verify video reception, not hardware quality.
   Run `python tools/verify-meeting-lab.py` for the evidence summary and
   `python tools/verify-meeting-broker.py` for token/HTTP smoke checks.
6. `List share sources` on Windows lists available screens/windows. It does not
   publish a screen. Actual source selection/publication remains a separate test.

Lab HTTP/WS is intentionally loopback only. RTC uses local interfaces and the
Android emulator host alias 10.0.2.2; no firewall rules are added. It does not prove TLS/TURN, external
network access, or security of a production token service. Broker credentials
are regenerated on restart and must never be added to version control.
Do not use this broker outside the local experiment: production must validate
SCP Talk account, organization, meeting membership, role and revocation.

SDK pinned to livekit_client 2.5.4 / flutter_webrtc 1.2.1 for this toolchain.
This compatibility result does not select these versions for production;
review the upgrade path and security updates before integration.

Test builds remain under this experiment's `build/`, separate from `dist/`.
