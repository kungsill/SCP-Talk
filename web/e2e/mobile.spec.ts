import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// On a phone the website looks like the Android app: bottom tabs, a
// workbench of colored tiles, a Me page, and admin tiles only for admins.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);
const PHONE = { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true };

async function register(request: APIRequestContext, name: string) {
  const email = `${name.toLowerCase()}-${tag}-${Math.random().toString(36).slice(2, 6)}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, name, token: b.accessToken as string };
}
type Account = Awaited<ReturnType<typeof register>>;
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function open(browser: Browser, a: Account, size: object = PHONE): Promise<Page> {
  const page = await (await browser.newContext(size)).newPage();
  await page.goto('/login?next=' + encodeURIComponent('/chats'));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/chats*');
  return page;
}

async function fitsPhone(page: Page) {
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  expect(sw).toBeLessThanOrEqual(iw);
}

test('phone web: Android-style tabs, workbench by role, docs segments, Me page', async ({ browser, request }) => {
  const head = await register(request, 'Head');
  const nurse = await register(request, 'Nurse');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(head), data: { name: 'มือถือ ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(nurse), data: { inviteCode: org.inviteCode } });

  const n = await open(browser, nurse);
  const tabs = n.getByRole('navigation', { name: 'เมนูหลัก' });
  await expect(tabs.getByRole('link')).toHaveText(['แชต', 'เอกสาร', 'พื้นที่ทำงาน', 'รายชื่อ', 'ฉัน']);
  await expect(n.locator('header.topbar')).toHaveCount(0);
  await fitsPhone(n);

  // The hospital logo, as in the Android app (not a letter badge).
  await expect(n.locator('header.mtop img.brand-logo')).toHaveAttribute('src', '/icon-192.png');
  expect(await n.locator('header.mtop img.brand-logo').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);

  // New chat: rows keep their natural height instead of stretching to the screen.
  await n.getByRole('button', { name: 'แชตใหม่' }).click();
  const search = await n.getByLabel('ค้นหาเพื่อนร่วมงาน').boundingBox();
  expect(search!.height).toBeLessThan(60);
  const start = await n.getByRole('button', { name: 'เริ่มแชต' }).boundingBox();
  expect(start!.height).toBeLessThan(60);
  await n.getByRole('button', { name: 'ยกเลิก' }).click();

  await tabs.getByRole('link', { name: 'พื้นที่ทำงาน' }).click();
  await expect(n).toHaveURL(/\/work$/);
  for (const label of ['อนุมัติ', 'ลงเวลา', 'งาน', 'ฟอร์ม', 'ประชุม', 'ไฟล์', 'เอกสาร', 'คลังความรู้']) {
    await expect(n.locator('.tile', { hasText: label }).first()).toBeVisible();
  }
  await expect(n.locator('.tile', { hasText: 'องค์กร' })).toHaveCount(0);
  await fitsPhone(n);
  await n.locator('.tile', { hasText: 'ลงเวลา' }).click();
  await expect(n).toHaveURL(/\/attendance$/);
  await expect(tabs.getByRole('link', { name: 'พื้นที่ทำงาน' })).toHaveAttribute('aria-current', 'page');

  await tabs.getByRole('link', { name: 'เอกสาร' }).click();
  const seg = n.getByRole('navigation', { name: 'ประเภทเอกสาร' });
  await expect(seg.getByRole('link')).toHaveText(['เอกสาร', 'ไฟล์', 'คลังความรู้']);
  await seg.getByRole('link', { name: 'ไฟล์' }).click();
  await expect(n).toHaveURL(/\/drive$/);
  await expect(tabs.getByRole('link', { name: 'เอกสาร' })).toHaveAttribute('aria-current', 'page');
  await fitsPhone(n);

  await tabs.getByRole('link', { name: 'รายชื่อ' }).click();
  await expect(n).toHaveURL(/\/contacts$/);
  await fitsPhone(n);

  await tabs.getByRole('link', { name: 'ฉัน' }).click();
  await expect(n.getByText('Nurse', { exact: true })).toBeVisible();
  await expect(n.getByText(nurse.email)).toBeVisible();
  await expect(n.locator('main').getByText('มือถือ ' + tag)).toBeVisible();
  await expect(n.getByText('สมาชิก', { exact: true })).toBeVisible();
  await expect(n.getByText('เพิ่มลงหน้าจอโฮม')).toBeVisible();
  await fitsPhone(n);

  // The last item of a long page is not hidden behind the tab bar.
  const bar = await tabs.boundingBox();
  await n.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const logout = await n.getByRole('button', { name: 'ออกจากระบบ' }).boundingBox();
  expect(logout!.y + logout!.height).toBeLessThanOrEqual(bar!.y);
  await n.getByRole('button', { name: 'ออกจากระบบ' }).click();
  await n.waitForURL('**/login*');

  const h = await open(browser, head);
  await h.getByRole('navigation', { name: 'เมนูหลัก' }).getByRole('link', { name: 'พื้นที่ทำงาน' }).click();
  await expect(h.locator('.tile', { hasText: 'องค์กร' })).toBeVisible();
  await h.getByRole('navigation', { name: 'เมนูหลัก' }).getByRole('link', { name: 'ฉัน' }).click();
  await expect(h.getByText('เจ้าของ', { exact: true })).toBeVisible();
});

test('computer keeps the top menu and has no bottom tabs', async ({ browser, request }) => {
  const a = await register(request, 'Desk');
  await request.post('/api/v1/orgs', { headers: auth(a), data: { name: 'จอใหญ่ ' + tag } });
  const p = await open(browser, a, { viewport: { width: 1280, height: 800 } });
  await expect(p.locator('header.topbar')).toBeVisible();
  await expect(p.getByRole('navigation', { name: 'เมนูหลัก' })).toHaveCount(0);
  // The logo is the way home, and home is the chats (not the meetings of the early version).
  await p.goto('/tasks');
  await p.locator('header.topbar').getByRole('link', { name: 'SCP Talk' }).click();
  await expect(p).toHaveURL(/\/chats$/);
});

test('can be added to the home screen like an app', async ({ page }) => {
  await page.goto('/login');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const r = await page.request.get(href!);
  expect(r.headers()['content-type']).toContain('application/manifest+json');
  const m = await r.json();
  expect(m).toMatchObject({ name: 'SCP Talk', short_name: 'SCP Talk', start_url: '/chats', display: 'standalone', lang: 'th' });
  expect(m.icons.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  for (const i of m.icons) expect((await page.request.get(i.src)).status()).toBe(200);
  const touch = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect((await page.request.get(touch!)).status()).toBe(200);
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
});

test('sign-in page shows the hospital logo, on a phone and a computer', async ({ browser }) => {
  for (const size of [PHONE, { viewport: { width: 1280, height: 800 } }]) {
    const page = await (await browser.newContext(size)).newPage();
    await page.goto('/login');
    const logo = page.getByRole('img', { name: 'โรงพยาบาลสีชมพู' });
    await expect(logo).toBeVisible();
    expect(await logo.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
    await fitsPhone(page);
    await page.context().close();
  }
});
