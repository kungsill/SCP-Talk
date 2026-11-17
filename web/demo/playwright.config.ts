import { defineConfig } from '@playwright/test';

// Fills the demo instance (tools/start-demo.ps1) with made-up hospital data.
// Not a test suite: it runs once against an empty demo database.
export default defineConfig({
  testDir: '.',
  testMatch: 'seed.demo.ts',
  timeout: 300_000,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: process.env.DEMO_URL ?? 'http://127.0.0.1:8095',
    channel: 'chrome',
    headless: true,
  },
});
