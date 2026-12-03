import { statSync } from 'node:fs';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// Recording a meeting on the host's computer (the file lands in Downloads,
// everyone sees "กำลังบันทึก"), and guests coming straight in when no host
// stays to let them in. Needs the media server (LiveKit).
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

interface Account {
  email: string;
  token: string;
  id: string;
}

async function register(request: APIRequestContext, name: string): Promise<Account> {
  const email = `${name.toLowerCase()}-${tag}@e2e.local`;
  const r = await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } });
  expect(r.status(), await r.text()).toBe(201);
  const b = await r.json();
  return { email, token: b.accessToken, id: b.user.id };
}
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function signIn(browser: Browser, a: Account, next: string, firstVisit = false): Promise<Page> {
  const page = await (await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 800 } })).newPage();
  if (firstVisit) {
    // A first visit: the browser has not been allowed yet ("prompt"); asking is answered "allow".
    await page.addInitScript(() => {
      const query = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = async (d) => (['microphone', 'camera'].includes(d.name) ? ({ state: 'prompt' } as PermissionStatus) : query(d));
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => {
        (window as unknown as { asked: unknown[] }).asked = [...((window as unknown as { asked?: unknown[] }).asked ?? []), c];
        return gum(c);
      };
    });
  }
  await page.goto('/login?next=' + encodeURIComponent(next));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + next);
  return page;
}

async function join(page: Page) {
  const pre = page.locator('.lk-prejoin');
  await expect(pre).toBeVisible();
  await pre.locator('.lk-join-button').click();
  await expect(page.locator('.lk-control-bar')).toBeVisible({ timeout: 30_000 });
}

test('host records the meeting to Downloads; everyone sees the notice; guests come straight in', async ({ browser, request }) => {
  test.setTimeout(180_000);
  const info = await (await request.get('/api/v1/server-info')).json();
  test.skip(!info.meetingConfigured, 'no media server');
  const alice = await register(request, 'Alice');
  const bob = await register(request, 'Bob');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(alice), data: { name: 'บันทึกประชุม ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(bob), data: { inviteCode: org.inviteCode } });
  const start = Date.now();
  const title = 'ประชุมกรรมการบริหาร ' + tag;
  const m = await (await request.post('/api/v1/meetings', { headers: auth(alice), data: { orgId: org.id, title, startAt: start, endAt: start + 3_600_000, participantIds: [bob.id] } })).json();

  // Guests: with the switch on, a guest comes in without anyone letting them in.
  const link = await (await request.post(`/api/v1/meetings/${m.id}/guest-link`, { headers: auth(alice) })).json();
  const on = await (await request.patch(`/api/v1/meetings/${m.id}/guest-link`, { headers: auth(alice), data: { autoAdmit: true } })).json();
  expect(on.autoAdmit).toBe(true);

  const host = await signIn(browser, alice, `/meet/${m.id}`);
  await join(host);
  const member = await signIn(browser, bob, `/meet/${m.id}`);
  await join(member);

  // The switch shows on the host's guest-link card.
  await host.getByRole('button', { name: /ผู้เข้าร่วม/ }).click();
  await expect(host.getByLabel('แขกเข้าห้องได้ทันที ไม่ต้องรออนุญาต')).toBeChecked();

  // Only hosts have the record button.
  await expect(member.getByRole('button', { name: 'บันทึก', exact: true })).toHaveCount(0);
  host.on('dialog', (d) => void d.accept());
  await host.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(host.getByRole('button', { name: 'หยุดบันทึกและบันทึกไฟล์' })).toBeVisible({ timeout: 15_000 });
  await expect(host.getByTestId('recording-banner')).toContainText('คุณเป็นผู้บันทึก');
  await expect(member.getByTestId('recording-banner')).toContainText('กำลังบันทึกการประชุม โดย Alice', { timeout: 15_000 });

  // A guest opens the link and lands in the room without waiting, and sees the notice too.
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(`/g/${link.token}`);
  const pre = guest.locator('.lk-prejoin');
  await expect(pre).toBeVisible();
  await pre.locator('input#username, input[name="username"], .lk-form-control').first().fill('วิทยากรภายนอก');
  await pre.locator('.lk-join-button').click();
  await expect(guest.locator('.lk-control-bar')).toBeVisible({ timeout: 30_000 });
  await expect(guest.getByTestId('recording-banner')).toBeVisible({ timeout: 15_000 });

  await host.waitForTimeout(3000);
  const download = host.waitForEvent('download');
  await host.getByRole('button', { name: 'หยุดบันทึกและบันทึกไฟล์' }).click();
  const file = await download;
  const d = new Date(start + 7 * 3600_000);
  const date = `${d.getUTCFullYear() + 543}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  expect(file.suggestedFilename()).toMatch(new RegExp(`^${title} ${date}\\.(mp4|webm)$`));
  const path = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(path);
  expect(statSync(path).size).toBeGreaterThan(10_000);
  await expect(member.getByTestId('recording-banner')).toHaveCount(0, { timeout: 15_000 });
});

test('the page before joining asks for mic and camera permission at once, but both stay off', async ({ browser, request }) => {
  const alice = await register(request, 'Perm');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(alice), data: { name: 'สิทธิ์ไมค์ ' + tag } })).json();
  const start = Date.now();
  const m = await (await request.post('/api/v1/meetings', { headers: auth(alice), data: { orgId: org.id, title: 'ทดสอบสิทธิ์ ' + tag, startAt: start, endAt: start + 3_600_000, participantIds: [] } })).json();
  const page = await signIn(browser, alice, `/meet/${m.id}`, true);
  // Nothing clicked: the browser has been asked (and here allowed) already.
  await expect.poll(() => page.evaluate(() => localStorage.getItem('scp.mediaAllowed')), { timeout: 15_000 }).toBe('1');
  expect(await page.evaluate(() => (window as unknown as { asked: unknown[] }).asked)).toEqual([{ audio: true, video: true }]);
  const pre = page.locator('.lk-prejoin');
  await expect(pre.getByRole('button', { name: 'ไมโครโฟน' })).toHaveAttribute('aria-pressed', 'false');
  await expect(pre.getByRole('button', { name: 'กล้อง' })).toHaveAttribute('aria-pressed', 'false');
  await expect(pre.locator('video')).toHaveCount(0);
});

test('refused mic and camera: a popup points at the lock icon, and closes once allowed', async ({ browser, request }) => {
  const alice = await register(request, 'Deny');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(alice), data: { name: 'ไม่อนุญาต ' + tag } })).json();
  const start = Date.now();
  const m = await (await request.post('/api/v1/meetings', { headers: auth(alice), data: { orgId: org.id, title: 'ทดสอบไม่อนุญาต ' + tag, startAt: start, endAt: start + 3_600_000, participantIds: [] } })).json();
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  // The browser was told "Block" earlier: it no longer asks.
  await page.addInitScript(() => {
    const w = window as unknown as { permState: string };
    w.permState = 'denied';
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = async (d) =>
      ['microphone', 'camera'].includes(d.name) ? ({ state: w.permState, addEventListener() {}, removeEventListener() {} } as unknown as PermissionStatus) : query(d);
  });
  await page.goto('/login?next=' + encodeURIComponent(`/meet/${m.id}`));
  await page.getByLabel('อีเมล').fill(alice.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();

  const pop = page.getByRole('dialog', { name: 'กรุณาเปิดอนุญาตไมโครโฟนและกล้อง' });
  await expect(pop).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('กดไอคอน 🔒 ตรงนี้')).toBeVisible();
  // Not allowed yet: says so and stays.
  await pop.getByRole('button', { name: 'ลองอีกครั้ง' }).click();
  await expect(pop.getByText('ยังไม่ได้อนุญาต ทำตามข้อ 1-2')).toBeVisible();
  // Closed without allowing: a note with "วิธีเปิด" reopens it.
  await pop.getByRole('button', { name: 'เข้าประชุมโดยไม่ใช้ไมค์และกล้อง' }).click();
  await expect(pop).toHaveCount(0);
  await page.getByRole('button', { name: 'วิธีเปิด' }).click();
  await expect(pop).toBeVisible();
  // Switched on in the browser: "ลองอีกครั้ง" closes it, and the note goes.
  await page.evaluate(() => ((window as unknown as { permState: string }).permState = 'granted'));
  await pop.getByRole('button', { name: 'ลองอีกครั้ง' }).click();
  await expect(pop).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'วิธีเปิด' })).toHaveCount(0);
});

test('a guest link opened inside LINE asks LINE to open Chrome / Safari, and explains how', async ({ browser, request }) => {
  const alice = await register(request, 'Line');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(alice), data: { name: 'เปิดจากไลน์ ' + tag } })).json();
  const start = Date.now();
  const m = await (await request.post('/api/v1/meetings', { headers: auth(alice), data: { orgId: org.id, title: 'ทดสอบไลน์ ' + tag, startAt: start, endAt: start + 3_600_000, participantIds: [] } })).json();
  const link = await (await request.post(`/api/v1/meetings/${m.id}/guest-link`, { headers: auth(alice) })).json();
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 780 },
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 Line/14.19.1/IAB',
  });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    const md = navigator.mediaDevices;
    md.getUserMedia = async () => {
      (window as unknown as { asked: boolean }).asked = true;
      throw new DOMException('no', 'NotAllowedError');
    };
  });
  await page.goto(`/g/${link.token}`);
  // Asked LINE to open it outside (here nothing intercepts, so the page reloads marked).
  await expect(page).toHaveURL(/openExternalBrowser=1/);
  const pop = page.getByRole('dialog', { name: 'กรุณาเปิดใน Chrome หรือ Safari' });
  await expect(pop).toBeVisible({ timeout: 15_000 });
  await expect(pop.getByRole('link', { name: 'เปิดใน Chrome / Safari' })).toHaveAttribute('href', /\/g\/[\w-]+\?openExternalBrowser=1$/);
  await expect(page.getByText('กด ⋯ ตรงนี้')).toBeVisible();
  // No browser permission prompt inside LINE.
  expect(await page.evaluate(() => (window as unknown as { asked?: boolean }).asked ?? false)).toBe(false);
  // Staying in LINE: can still join to watch and listen; the note brings the help back.
  await pop.getByRole('button', { name: 'อยู่ใน LINE ต่อ (ดูและฟังอย่างเดียว)' }).click();
  await expect(pop).toHaveCount(0);
  await expect(page.locator('.lk-prejoin')).toBeVisible();
  await page.getByRole('button', { name: 'เปิดใน Chrome / Safari' }).click();
  await expect(pop).toBeVisible();
});
