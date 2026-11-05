# SCP Talk Web

Web client for SCP Talk, starting with meetings. Served by the Go server from
`web/dist` on the same origin as the API. See
[docs/07-web-first-architecture.md](../docs/07-web-first-architecture.md).

## Run locally

1. Start LiveKit from the Meeting Lab, sending room events to SCP Talk for attendance:
   `python tools/meeting_lab.py --reuse-key --webhook http://127.0.0.1:8088/api/v1/media/webhook`
2. `powershell -File tools/start-web-dev.ps1` builds the page and server,
   writes `.local/webdev/.env` (separate test database), and serves
   <http://localhost:8088/>. Registration is open in this dev database: use
   "สมัครสมาชิก" on the sign-in page, then create or join an organization.

For page development with hot reload, keep the server running and use
`npm run dev` (port 5173 proxies `/api` and `/ws` to `SCP_API`, default 8080;
set `SCP_API=http://127.0.0.1:8088`).

Browsers allow camera, microphone and screen sharing only on `localhost` or
HTTPS. Testing from another device needs an HTTPS deployment.

## Checks

```
npm run typecheck
npm test                         # unit tests (Vitest)
npx playwright test              # end-to-end against the running dev stack
SOAK_MINUTES=15 npx playwright test -g "two accounts"   # long meeting run
SHOTS=<dir> npx playwright test  # also save screenshots
```

End-to-end tests use Chrome's fake camera/microphone and auto-accept permission
prompts. They prove the signaling, authorization and media path, not real
device quality or echo handling; test those manually with real hardware.

Dependencies are pinned exactly. `.npmrc` sets `legacy-peer-deps` because npm
10.9's resolver crashes on Vitest 4's optional peer set.
