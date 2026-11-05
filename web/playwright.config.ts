import { defineConfig } from '@playwright/test';

// Runs against a live dev stack (tools/web_dev_env.py + scptalk-server + LiveKit).
// Chrome's fake devices stand in for microphone/camera and auto-accept prompts,
// so this verifies the media path, not real hardware quality.
export default defineConfig({
  testDir: 'e2e',
  timeout: Number(process.env.SOAK_MINUTES ?? 0) * 60_000 + 180_000,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.SCP_WEB_URL ?? 'http://localhost:8088',
    channel: 'chrome',
    headless: !process.env.HEADED,
    permissions: ['camera', 'microphone'],
    launchOptions: {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--auto-select-desktop-capture-source=Entire screen',
      ],
    },
  },
});
