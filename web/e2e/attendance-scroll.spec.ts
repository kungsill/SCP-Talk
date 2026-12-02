import { expect, test } from '@playwright/test';

// The attendance page stays where it was scrolled. The menu badges reload on
// window focus and every minute; each reload redraws the page, and the tab
// strip used to pull the page back up to itself every time.
const PASSWORD = 'Passw0rd!web';

test('attendance page keeps its scroll position when the app redraws', async ({ browser, request }) => {
  const email = `scroll-${Date.now().toString(36)}@e2e.local`;
  const reg = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: 'Scroll Admin', platform: 'e2e' } })).json();
  const auth = { Authorization: 'Bearer ' + reg.accessToken };
  await request.post('/api/v1/orgs', { headers: auth, data: { name: 'เลื่อนหน้า' } });

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 360 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent('/attendance'));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/attendance*');
  await expect(page.getByRole('tab', { name: 'ของฉัน' })).toBeVisible();
  await expect(page.getByRole('button', { name: /เข้างาน/ }).first()).toBeVisible();

  // Scroll down to the month's history (the window or the page's own scroller).
  const scrolled = () => page.evaluate(() => Math.max(window.scrollY, ...[...document.querySelectorAll('*')].map((e) => e.scrollTop)));
  await page.mouse.move(640, 250);
  await page.mouse.wheel(0, 3000);
  await expect.poll(scrolled).toBeGreaterThan(150);
  const before = await scrolled();

  // Coming back to the browser window: the badges reload and the layout redraws.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(1500);
  expect(await scrolled()).toBe(before);
  await ctx.close();
});
