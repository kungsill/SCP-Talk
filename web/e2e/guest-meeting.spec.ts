import { expect, test, type APIRequestContext } from '@playwright/test';

// Someone from outside the hospital joins a meeting through the guest link:
// no account, waits, the host lets them in, video flows both ways, and turning
// the link off removes them.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string) {
  const email = `${name.toLowerCase()}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  const info = await (await request.get('/api/v1/server-info')).json();
  if (info.termsVersion) await request.post('/api/v1/me/terms', { headers: { Authorization: 'Bearer ' + b.accessToken }, data: { version: info.termsVersion } });
  return { email, token: b.accessToken as string, id: b.user.id as string };
}

const remoteFrames = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    let n = 0;
    document.querySelectorAll('.lk-participant-tile[data-lk-local-participant="false"][data-lk-source="camera"] video').forEach((v) => {
      n += (v as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames;
    });
    return n;
  });

test('a guest from outside joins through the link', async ({ browser, request }) => {
  const alice = await register(request, 'Alice');
  const auth = { Authorization: 'Bearer ' + alice.token };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  const start = Date.now();
  const m = await (await request.post('/api/v1/meetings', { headers: auth, data: { orgId: org.id, title: 'ประชุมร่วมเครือข่าย ' + tag, startAt: start, endAt: start + 3_600_000, participantIds: [] } })).json();

  // The organizer turns the guest link on from the meeting page.
  const hctx = await browser.newContext();
  const host = await hctx.newPage();
  await host.goto('/login?next=' + encodeURIComponent('/meetings/' + m.id));
  await host.getByLabel('อีเมล').fill(alice.email);
  await host.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await host.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await host.waitForURL((u) => u.pathname === '/meetings/' + m.id);
  await host.getByRole('button', { name: 'เปิดลิงก์สำหรับแขก' }).click();
  const url = await host.getByLabel('ลิงก์สำหรับแขก').inputValue();
  expect(url).toMatch(/\/g\/[\w-]{16,}\?openExternalBrowser=1$/);
  if (process.env.SHOTS) await host.screenshot({ path: `${process.env.SHOTS}/guest-link-card.png` });

  // The host goes into the room.
  await host.goto('/meet/' + m.id);
  await host.locator('.lk-prejoin .lk-join-button').click();
  await expect(host.locator('.lk-control-bar')).toBeVisible({ timeout: 30_000 });

  // A guest on another computer, not signed in.
  const gctx = await browser.newContext();
  const guest = await gctx.newPage();
  await guest.goto(new URL(url).pathname);
  await expect(guest.getByRole('heading', { name: /ประชุมร่วมเครือข่าย/ })).toBeVisible();
  await expect(guest.locator('.prejoin-head')).toContainText('โรงพยาบาลสีชมพู');
  const pre = guest.locator('.lk-prejoin');
  await pre.locator('input#username, input[name="username"], .lk-form-control').first().fill('นพ.สมชาย รพ.เพื่อนบ้าน');
  await pre.getByRole('button', { name: 'กล้อง' }).click();
  await pre.locator('.lk-join-button').click();
  await expect(guest.getByText('รอผู้จัดอนุญาตให้เข้าห้อง')).toBeVisible();
  if (process.env.SHOTS) await guest.screenshot({ path: `${process.env.SHOTS}/guest-waiting.png` });

  // The host sees the guest waiting, marked as a guest, and lets them in.
  await expect(host.locator('.lobby-alert')).toContainText('มีคนรอเข้าห้อง 1 คน', { timeout: 10_000 });
  await host.locator('.lobby-alert').click();
  const row = host.locator('li[data-lobby^="guest:"]');
  await expect(row).toContainText('นพ.สมชาย');
  await expect(row.locator('.tag.guest')).toHaveText('แขก');
  await row.getByRole('button', { name: 'อนุญาต' }).click();

  // The guest is in the room with video.
  await expect(guest.locator('.lk-control-bar')).toBeVisible({ timeout: 30_000 });
  await expect(guest.locator('.meet-bar .sbadge')).toHaveText('แขก');
  await expect(host.locator('li[data-identity^="guest-"] .tag.guest')).toHaveText('แขก', { timeout: 15_000 });
  await expect.poll(() => remoteFrames(host), { timeout: 30_000 }).toBeGreaterThan(0); // host sees the guest's camera
  if (process.env.SHOTS) await guest.screenshot({ path: `${process.env.SHOTS}/guest-room.png` });

  // Turning the link off removes the guest.
  host.once('dialog', (d) => void d.accept());
  await host.getByRole('button', { name: 'ปิดลิงก์' }).click();
  await expect(guest.getByText('ผู้จัดเชิญคุณออกจากห้องแล้ว')).toBeVisible({ timeout: 20_000 });
});
