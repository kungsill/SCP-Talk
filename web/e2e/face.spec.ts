import { expect, test } from '@playwright/test';

// Face scan in a real browser: MediaPipe loads under the attendance page's
// content policy, follows a face from the camera and takes the front picture.
// Needs a running server with the face service and a camera video with a face:
//   FACE_Y4M=<path to .y4m> SCP_WEB_URL=http://127.0.0.1:18088 npx playwright test e2e/face.spec.ts
// (a still picture cannot turn its head, so the scan stops at the first turn).
const y4m = process.env.FACE_Y4M;
test.skip(!y4m, 'set FACE_Y4M to a camera video with a face');
test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${y4m}`] },
});

const PASSWORD = 'Passw0rd!web';

test('face registration: browser scan follows the face and takes the front picture', async ({ browser, request }) => {
  const email = `face-${Date.now().toString(36)}@e2e.local`;
  const reg = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: 'Face Tester', platform: 'e2e' } })).json();
  const auth = { Authorization: 'Bearer ' + reg.accessToken };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'สแกนหน้า' } })).json();
  const st = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth })).json();
  expect((await request.put(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth, data: { ...st, faceRequired: true } })).ok()).toBe(true);

  const ctx = await browser.newContext({ permissions: ['camera'] });
  const page = await ctx.newPage();
  const problems: string[] = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(e.message));
  await page.goto('/login?next=' + encodeURIComponent('/attendance'));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/attendance*');

  await expect(page.getByText('ใบหน้าสำหรับลงเวลา')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'ลงทะเบียนใบหน้า' }).click();
  await page.getByLabel(/ข้าพเจ้ายินยอม/).check();
  await page.getByRole('button', { name: 'เริ่มสแกน' }).click();

  const steps = page.locator('.face-scan-steps li');
  await expect(steps.nth(0)).toHaveClass(/done/, { timeout: 60_000 });
  await expect(steps.nth(1)).toHaveClass(/now/);
  await expect(page.locator('.face-scan-say')).toContainText('หันซ้าย');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/face-scan.png` });
  expect(problems.filter((p) => /Content Security Policy|WebAssembly|CompileError/i.test(p))).toEqual([]);
});
