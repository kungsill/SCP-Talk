import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// The organizer picks a co-host when scheduling and never joins: the co-host
// goes straight in, lets the others in from the waiting room and has the host
// tools. Needs the web server with LiveKit, like meeting.spec.ts.

const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

interface Account {
  email: string;
  token: string;
  id: string;
  name: string;
}

async function register(request: APIRequestContext, name: string): Promise<Account> {
  const email = `${name.toLowerCase()}-${tag}-${Math.random().toString(36).slice(2, 6)}@e2e.local`;
  const r = await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } });
  expect(r.status(), await r.text()).toBe(201);
  const b = await r.json();
  const info = await (await request.get('/api/v1/server-info')).json();
  if (info.termsVersion) await request.post('/api/v1/me/terms', { headers: { Authorization: 'Bearer ' + b.accessToken }, data: { version: info.termsVersion } });
  return { email, token: b.accessToken, id: b.user.id, name };
}

async function signIn(browser: Browser, a: Account, next: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', (e) => console.log(`[${a.name}] pageerror`, e.message));
  await page.goto('/login?next=' + encodeURIComponent(next));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + next);
  return page;
}

/** Joins from the page before the room, with mic and camera on. */
async function pressJoin(page: Page) {
  const pre = page.locator('.lk-prejoin');
  await expect(pre).toBeVisible();
  await pre.getByRole('button', { name: 'ไมโครโฟน' }).click();
  await pre.getByRole('button', { name: 'กล้อง' }).click();
  await pre.locator('.lk-join-button').click();
}

const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const bar = (p: Page) => p.locator('.room-bar');

test('a co-host picked when scheduling runs the room without the organizer', async ({ browser, request }) => {
  test.setTimeout(180_000);
  const alice = await register(request, 'Alice');
  const bob = await register(request, 'Bob');
  const carol = await register(request, 'Carol');
  const auth = { Authorization: 'Bearer ' + alice.token };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'โฮสต์ร่วม ' + tag } })).json();
  for (const u of [bob, carol]) {
    expect((await request.post('/api/v1/orgs/join', { headers: { Authorization: 'Bearer ' + u.token }, data: { inviteCode: org.inviteCode } })).status()).toBe(200);
  }

  // Alice schedules it to start now, invites Bob and Carol, makes Bob co-host, turns the waiting room on.
  const a = await signIn(browser, alice, '/meetings/new');
  const title = 'ประชุมแทนผู้จัด ' + tag;
  await a.getByLabel('หัวข้อ').fill(title);
  const nowLocal = await a.evaluate(() => {
    const d = new Date(Date.now() - 60_000);
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().slice(0, 16);
  });
  await a.getByLabel('เริ่ม', { exact: true }).fill(nowLocal);
  for (const name of ['Bob', 'Carol']) {
    await a.getByLabel('ค้นหาผู้เข้าร่วม').fill(name.toLowerCase());
    await a.locator('.meet-pick').getByRole('checkbox', { name: new RegExp(name) }).check();
  }
  await a.getByLabel('ค้นหาผู้เข้าร่วม').fill('');
  // Only people invited can be picked as co-host.
  await expect(a.locator('.cohost-chip')).toHaveCount(2);
  await a.locator('.cohost-chip', { hasText: 'Bob' }).click(); // the chip is the control people tap
  await expect(a.getByRole('checkbox', { name: 'ให้ Bob เป็นโฮสต์ร่วม' })).toBeChecked();
  await expect(a.getByRole('checkbox', { name: 'ให้ Carol เป็นโฮสต์ร่วม' })).not.toBeChecked();
  await a.getByRole('checkbox', { name: /^ห้องรอ/ }).check();
  await shot(a, 'cohost-1-form');
  await a.getByRole('button', { name: 'สร้างนัด' }).click();
  await expect(a.getByRole('heading', { name: title })).toBeVisible();
  const meetingId = new URL(a.url()).pathname.split('/').pop()!;

  // The meeting page shows who is co-host; the organizer can change it there.
  const bobToggle = a.getByRole('button', { name: 'ให้ Bob เป็นโฮสต์ร่วม' });
  const carolToggle = a.getByRole('button', { name: 'ให้ Carol เป็นโฮสต์ร่วม' });
  await expect(bobToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(carolToggle).toHaveAttribute('aria-pressed', 'false');
  await carolToggle.click();
  await expect(carolToggle).toHaveAttribute('aria-pressed', 'true');
  await a.reload();
  await expect(carolToggle).toHaveAttribute('aria-pressed', 'true'); // saved
  await expect(bobToggle).toHaveAttribute('aria-pressed', 'true'); // untouched
  await a.locator('.meet-people').scrollIntoViewIfNeeded();
  await shot(a, 'cohost-2-detail');
  await carolToggle.click();
  await expect(carolToggle).toHaveAttribute('aria-pressed', 'false');
  // Bob sees he is co-host, without the buttons to change it.
  const b = await signIn(browser, bob, '/meetings/' + meetingId);
  await expect(b.locator('.meet-people li', { hasText: 'Bob' })).toContainText('โฮสต์ร่วม');
  await expect(b.locator('.cohost-toggle')).toHaveCount(0);
  await a.context().close(); // the organizer never joins

  // Bob goes straight in despite the waiting room.
  await b.goto('/meet/' + meetingId);
  await pressJoin(b);
  await expect(bar(b)).toBeVisible({ timeout: 30_000 });

  // Carol waits; Bob lets her in.
  const c = await signIn(browser, carol, '/meet/' + meetingId);
  await pressJoin(c);
  await expect(c.getByText('กำลังรอผู้จัดอนุญาตให้เข้าห้อง')).toBeVisible({ timeout: 15_000 });
  await expect(b.locator('.lobby-alert')).toContainText('มีคนรอเข้าห้อง 1 คน', { timeout: 15_000 });
  await b.locator('.lobby-alert').click();
  await b.locator('li[data-lobby]', { hasText: 'Carol' }).getByRole('button', { name: 'อนุญาต' }).click();
  await expect(bar(c)).toBeVisible({ timeout: 30_000 });
  await expect(b.locator('.lk-participant-tile[data-lk-source="camera"]')).toHaveCount(2, { timeout: 30_000 });

  // Bob has the host tools, Carol does not.
  await expect(bar(b).getByRole('button', { name: 'บันทึก', exact: true })).toBeVisible();
  await expect(b.getByRole('button', { name: 'ปิดไมค์ทุกคน' })).toBeVisible();
  await expect(bar(c).getByRole('button', { name: 'บันทึก', exact: true })).toHaveCount(0);
  await shot(b, 'cohost-3-room');
});
