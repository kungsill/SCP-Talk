import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// Phase 2: waiting room, lock, co-host, screen-share policy, and a multi-person run.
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
  return { email, token: b.accessToken, id: b.user.id, name };
}

const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function meetingWith(request: APIRequestContext, names: string[], minutes = 60) {
  const people = [];
  for (const n of names) people.push(await register(request, n));
  const [host, ...others] = people;
  const org = await (await request.post('/api/v1/orgs', { headers: auth(host), data: { name: 'P2 ' + tag } })).json();
  for (const u of others) {
    expect((await request.post('/api/v1/orgs/join', { headers: auth(u), data: { inviteCode: org.inviteCode } })).status()).toBe(200);
  }
  const start = Date.now();
  const m = await request.post('/api/v1/meetings', {
    headers: auth(host),
    data: { orgId: org.id, title: 'ระยะ 2 ' + tag, startAt: start, endAt: start + minutes * 60_000, participantIds: others.map((o) => o.id) },
  });
  expect(m.status()).toBe(201);
  return { people, meetingId: (await m.json()).id as string };
}

async function open(browser: Browser, a: Account, path: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

async function pressJoin(page: Page, devices = true) {
  const pre = page.locator('.lk-prejoin');
  await expect(pre).toBeVisible();
  if (devices) {
    await pre.getByRole('button', { name: 'ไมโครโฟน' }).click();
    await pre.getByRole('button', { name: 'กล้อง' }).click();
    await expect(pre.locator('video')).toBeVisible();
  }
  await pre.locator('.lk-join-button').click();
}

const bar = (p: Page) => p.locator('.lk-control-bar');
const tiles = (p: Page, source = 'camera') => p.locator(`.lk-participant-tile[data-lk-source="${source}"]`);
const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

const remoteFramesBy = (page: Page) =>
  page.evaluate(() => {
    const out: Record<string, number> = {};
    document.querySelectorAll('.lk-participant-tile[data-lk-local-participant="false"][data-lk-source="camera"]').forEach((tile, i) => {
      const v = tile.querySelector('video');
      const name = tile.querySelector('.lk-participant-name')?.textContent ?? String(i);
      out[name] = v ? v.getVideoPlaybackQuality().totalVideoFrames : 0;
    });
    return out;
  });

test('waiting room, deny, screen-share policy, co-host and lock', async ({ browser, request }) => {
  const { people, meetingId } = await meetingWith(request, ['Host', 'Bob', 'Eve']);
  const [host, bob, eve] = people;
  const path = '/meet/' + meetingId;

  const h = await open(browser, host, path);
  await pressJoin(h);
  await expect(bar(h)).toBeVisible({ timeout: 30_000 });
  await bar(h).getByRole('button', { name: /ผู้เข้าร่วม/ }).click();
  await h.getByLabel('ห้องรอ (ต้องอนุญาตก่อนเข้า)').check();
  await expect(h.getByLabel('ห้องรอ (ต้องอนุญาตก่อนเข้า)')).toBeChecked();

  // Bob waits until admitted, then enters by himself.
  const b = await open(browser, bob, path);
  await pressJoin(b);
  await expect(b.getByText('กำลังรอผู้จัดอนุญาตให้เข้าห้อง')).toBeVisible();
  const bobWaiting = h.locator(`[data-lobby="${bob.id}"]`);
  await expect(bobWaiting).toBeVisible({ timeout: 10_000 });
  await shot(h, '14-lobby');
  await bobWaiting.getByRole('button', { name: 'อนุญาต' }).click();
  await expect(bar(b)).toBeVisible({ timeout: 30_000 });
  await expect(tiles(h)).toHaveCount(2, { timeout: 30_000 });

  // Eve is denied and told so.
  const e = await open(browser, eve, path);
  await pressJoin(e, false);
  await expect(e.getByText('กำลังรอผู้จัดอนุญาตให้เข้าห้อง')).toBeVisible();
  await h.locator(`[data-lobby="${eve.id}"]`).getByRole('button', { name: 'ปฏิเสธ' }).click();
  await expect(e.getByRole('alert')).toContainText('ไม่อนุญาต', { timeout: 10_000 });

  // Screen share limited to hosts: the media server stops Bob's share.
  await bar(b).getByRole('button', { name: 'แชร์จอ', exact: true }).click();
  await expect(tiles(h, 'screen_share')).toHaveCount(1, { timeout: 30_000 });
  await h.getByLabel('ใครแชร์จอได้').selectOption('hosts');
  await expect(tiles(h, 'screen_share')).toHaveCount(0, { timeout: 20_000 });
  await expect(bar(b).getByRole('button', { name: 'แชร์จอ (เฉพาะโฮสต์)' })).toBeDisabled({ timeout: 15_000 });
  // The host can still share.
  await bar(h).getByRole('button', { name: 'แชร์จอ', exact: true }).click();
  await expect(tiles(b, 'screen_share')).toHaveCount(1, { timeout: 30_000 });
  await bar(h).getByRole('button', { name: 'หยุดแชร์จอ', exact: true }).click();

  // Co-host: Bob gets host settings and the screen-share button back.
  await h.locator(`.people-list li[data-identity="${bob.id}"]`).getByRole('button', { name: 'ตั้งเป็นโฮสต์ร่วม' }).click();
  await expect(h.locator(`.people-list li[data-identity="${bob.id}"] .tag`)).toHaveText('โฮสต์ร่วม');
  await expect(bar(b).getByRole('button', { name: 'แชร์จอ', exact: true })).toBeEnabled({ timeout: 15_000 });
  await bar(b).getByRole('button', { name: /ผู้เข้าร่วม/ }).click();
  await expect(b.getByLabel('ล็อกห้อง (ไม่รับคนเข้าเพิ่ม)')).toBeVisible();
  await expect(b.getByRole('button', { name: 'จบการประชุมสำหรับทุกคน' })).toHaveCount(0);
  await shot(h, '15-host-settings');

  // Co-host locks the room: with the waiting room off, Eve is now told it is locked.
  await b.getByLabel('ห้องรอ (ต้องอนุญาตก่อนเข้า)').uncheck();
  await b.getByLabel('ล็อกห้อง (ไม่รับคนเข้าเพิ่ม)').check();
  await expect(b.getByLabel('ล็อกห้อง (ไม่รับคนเข้าเพิ่ม)')).toBeChecked();
  await e.reload();
  await pressJoin(e, false);
  await expect(e.getByRole('alert')).toContainText('ล็อกห้อง', { timeout: 10_000 });
  // Unlocked: Eve can come in (no waiting room any more).
  await b.getByLabel('ล็อกห้อง (ไม่รับคนเข้าเพิ่ม)').uncheck();
  await expect(b.getByLabel('ล็อกห้อง (ไม่รับคนเข้าเพิ่ม)')).not.toBeChecked();
  await e.locator('.lk-join-button').click();
  await expect(tiles(h)).toHaveCount(3, { timeout: 30_000 });
});

test('signing out the meeting device removes it from the room', async ({ browser, request }) => {
  const { people, meetingId } = await meetingWith(request, ['Host', 'Bob']);
  const [host, bob] = people;
  const path = '/meet/' + meetingId;
  const h = await open(browser, host, path);
  const b = await open(browser, bob, path);
  await pressJoin(h);
  await pressJoin(b);
  await expect(tiles(h)).toHaveCount(2, { timeout: 30_000 });
  // Bob revokes the browser session from another device (e.g. his phone).
  const login = await request.post('/api/v1/auth/login', { data: { email: bob.email, password: PASSWORD, platform: 'e2e' } });
  const phone = await login.json();
  const sessions = await (await request.get('/api/v1/me/sessions', { headers: { Authorization: 'Bearer ' + phone.accessToken } })).json();
  const web = sessions.find((s: { platform: string }) => s.platform === 'web');
  expect((await request.delete('/api/v1/me/sessions/' + web.id, { headers: { Authorization: 'Bearer ' + phone.accessToken } })).status()).toBe(204);
  await expect(tiles(h)).toHaveCount(1, { timeout: 20_000 });
  await expect(b.locator('.lk-control-bar')).toHaveCount(0, { timeout: 20_000 });
});

// Pilot load: five people with camera and microphone. PILOT_MINUTES=30 for acceptance.
test('five participants see and hear each other', async ({ browser, request }) => {
  const minutes = Number(process.env.PILOT_MINUTES ?? 0);
  test.setTimeout((minutes + 5) * 60_000);
  const names = ['Host', 'P2', 'P3', 'P4', 'P5'];
  const { people, meetingId } = await meetingWith(request, names, Math.max(60, minutes + 30));
  const path = '/meet/' + meetingId;
  const pages: Page[] = [];
  for (const p of people) {
    const page = await open(browser, p, path);
    await pressJoin(page);
    await expect(bar(page)).toBeVisible({ timeout: 30_000 });
    pages.push(page);
  }
  for (const p of pages) await expect(tiles(p)).toHaveCount(5, { timeout: 45_000 });

  const check = async (label: string) => {
    for (const [i, p] of pages.entries()) {
      const before = await remoteFramesBy(p);
      await p.waitForTimeout(3_000);
      const after = await remoteFramesBy(p);
      const grew = Object.keys(after).filter((k) => after[k] > (before[k] ?? 0));
      expect(grew.length, `${names[i]} receives video from ${JSON.stringify(after)}`).toBe(4);
      const audio = await p.evaluate(
        () => Array.from(document.querySelectorAll('audio')).filter((a) => (a.srcObject as MediaStream | null)?.getAudioTracks().some((t) => t.readyState === 'live')).length,
      );
      expect(audio, `${names[i]} remote audio tracks`).toBe(4);
    }
    console.log(`${label}: all 5 receive 4 videos and 4 audio tracks`);
  };
  await check('start');
  await shot(pages[0], '16-five');
  for (let m = 1; m <= minutes; m++) {
    await pages[0].waitForTimeout(60_000 - 15_000);
    await check(`minute ${m}`);
  }
});
