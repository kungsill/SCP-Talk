import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// The Android app opens these pages inside its own screen (DingTalk-style
// workbench). Embedded pages must drop the website's top bar and fit a phone.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);
const PATHS = ['/approvals', '/attendance', '/tasks', '/forms', '/drive', '/docs', '/wiki', '/org'];

async function register(request: APIRequestContext, name: string) {
  const email = `${name.toLowerCase()}-${tag}-${Math.random().toString(36).slice(2, 6)}@e2e.local`;
  const b = await (
    await request.post('/api/v1/auth/register', {
      data: { email, password: PASSWORD, displayName: name, platform: 'e2e' },
    })
  ).json();
  return { token: b.accessToken as string };
}

async function fitsPhone(page: Page) {
  const { sw, iw } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    iw: window.innerWidth,
  }));
  expect(sw).toBeLessThanOrEqual(iw);
}

test.use({
  viewport: { width: 393, height: 851 },
  isMobile: true,
  hasTouch: true,
});

test('app workbench pages open embedded: no website top bar, same org, phone width', async ({ page, request }) => {
  const ann = await register(request, 'Ann');
  const headers = { Authorization: 'Bearer ' + ann.token };
  const first = await (
    await request.post('/api/v1/orgs', {
      headers,
      data: { name: 'แรก ' + tag },
    })
  ).json();
  const second = await (
    await request.post('/api/v1/orgs', {
      headers,
      data: { name: 'สอง ' + tag },
    })
  ).json();

  // Same path the app takes: one-time handoff into an embedded page.
  const h = await (
    await request.post('/api/v1/web-handoff', {
      headers,
      data: { next: `/tasks?embed=1&org=${second.id}` },
    })
  ).json();
  await page.goto(h.url ?? h.path);
  await page.waitForURL('**/tasks*');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('header.topbar')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('scp.org'))).toBe(second.id);
  expect(first.id).not.toBe(second.id);

  for (const path of PATHS) {
    await page.goto(path); // later loads in the same tab stay embedded
    await expect(page.locator('main.content')).toBeVisible();
    await expect(page.locator('header.topbar')).toHaveCount(0);
    await expect(page.locator('.tabbar, .mtop')).toHaveCount(0); // the app has its own tabs
    await fitsPhone(page);
  }

  // A normal phone browser tab gets the website's own phone shell.
  const normal = await (
    await page
      .context()
      .browser()!
      .newContext({ viewport: { width: 393, height: 851 } })
  ).newPage();
  const h2 = await (
    await request.post('/api/v1/web-handoff', {
      headers,
      data: { next: '/tasks' },
    })
  ).json();
  await normal.goto(h2.url ?? h2.path);
  await normal.waitForURL('**/tasks*');
  await expect(normal.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible();
});
