// Developer check: requires project's Playwright + installed Chrome. No Google/network calls.
import { chromium } from '../../../web/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    function runner(success, failure) {
      return {
        withSuccessHandler(fn) { return runner(fn, failure); },
        withFailureHandler(fn) { return runner(success, fn); },
        scpPortalInfo() { queueMicrotask(() => success({ email: 'a@example.test', connected: false })); },
        scpPortalBegin() { queueMicrotask(() => success({ connectUrl: 'https://example.test/notify/connect/mock' })); },
        scpPortalConfirm() { queueMicrotask(() => success({ connected: true })); },
      };
    }
    window.google = { script: { run: runner() } };
  });
  await page.goto(new URL('./gas/Connect.html', import.meta.url).href);
  await page.getByRole('button', { name: '1. สร้างลิงก์เชื่อมบัญชีของฉัน' }).click();
  const link = page.getByRole('link', { name: '2. เปิด SCP Talk และกดยืนยันรับแจ้งเตือน' });
  await link.waitFor(); assert.equal(await link.getAttribute('href'), 'https://example.test/notify/connect/mock');
  await page.getByRole('button', { name: '3. ตรวจการเชื่อมต่อหลังยืนยัน' }).click();
  await page.getByRole('status').filter({ hasText: 'เชื่อมสำเร็จแล้ว' }).waitFor();
  await page.goto(new URL('../../../docs/manual/scp-notify-workshop.html', import.meta.url).href);
  await page.locator('#name').fill('สมใจ');
  await page.locator('#detail').fill('เวรเช้า\nหอผู้ป่วยใน');
  const text = await page.locator('#sample').textContent();
  assert.equal(text, 'สวัสดีครับ คุณสมใจ\nจองเวรสำเร็จ\n\nเวรเช้า\nหอผู้ป่วยใน\nขอบคุณครับ');
  assert.deepEqual(errors, []);
  console.log('Portal UI and multiline preview passed (mock Google; no external sends).');
} finally { await browser.close(); }
