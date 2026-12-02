import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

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

async function setup(request: APIRequestContext) {
  const alice = await register(request, 'Alice');
  const bob = await register(request, 'Bob');
  const eve = await register(request, 'Eve');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(alice), data: { name: 'E2E ' + tag } })).json();
  for (const u of [bob, eve]) {
    expect((await request.post('/api/v1/orgs/join', { headers: auth(u), data: { inviteCode: org.inviteCode } })).status()).toBe(200);
  }
  const start = Date.now();
  const m = await request.post('/api/v1/meetings', {
    headers: auth(alice),
    data: { orgId: org.id, title: 'E2E ประชุม ' + tag, startAt: start, endAt: start + 3_600_000, participantIds: [bob.id] },
  });
  expect(m.status()).toBe(201);
  return { alice, bob, eve, meetingId: (await m.json()).id as string };
}

async function signIn(browser: Browser, a: Account, next: string): Promise<Page> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${a.name}] pageerror`, e.message));
  await page.goto('/login?next=' + encodeURIComponent(next));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + next);
  return page;
}

async function joinWithDevices(page: Page) {
  const pre = page.locator('.lk-prejoin');
  await expect(pre).toBeVisible();
  await pre.getByRole('button', { name: 'ไมโครโฟน' }).click();
  await pre.getByRole('button', { name: 'กล้อง' }).click();
  await expect(pre.locator('video')).toBeVisible(); // local camera preview
  await pre.locator('.lk-join-button').click();
  await expect(page.locator('.lk-control-bar')).toBeVisible({ timeout: 30_000 });
}

/** Decoded frames of remote (non-local) videos of a source, summed. */
const remoteFrames = (page: Page, source = 'camera') =>
  page.evaluate((src) => {
    let n = 0;
    document.querySelectorAll(`.lk-participant-tile[data-lk-local-participant="false"][data-lk-source="${src}"] video`).forEach((v) => {
      n += (v as HTMLVideoElement).getVideoPlaybackQuality().totalVideoFrames;
    });
    return n;
  }, source);

const liveRemoteAudio = (page: Page) =>
  page.evaluate(
    () =>
      Array.from(document.querySelectorAll('audio')).filter((a) => {
        const s = a.srcObject as MediaStream | null;
        return s?.getAudioTracks().some((t) => t.readyState === 'live');
      }).length,
  );

async function expectFramesGrow(page: Page, source = 'camera') {
  await expect.poll(() => remoteFrames(page, source), { timeout: 30_000 }).toBeGreaterThan(0);
  const first = await remoteFrames(page, source);
  await expect.poll(() => remoteFrames(page, source), { timeout: 15_000 }).toBeGreaterThan(first + 10);
  return first;
}

const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

const tiles = (p: Page, source = 'camera') => p.locator(`.lk-participant-tile[data-lk-source="${source}"]`);
const bar = (p: Page) => p.locator('.lk-control-bar');

test('two accounts meet with audio, video, screen share, reconnect and leave', async ({ browser, request }) => {
  const { alice, bob, eve, meetingId } = await setup(request);
  const path = '/meet/' + meetingId;

  // An uninvited member of the same organization cannot see or join the room.
  const evePage = await signIn(browser, eve, path);
  await expect(evePage.getByRole('alert')).toContainText('ไม่พบข้อมูล');
  expect((await request.post(`/api/v1/meetings/${meetingId}/join`, { headers: auth(eve) })).status()).toBe(404);
  await evePage.context().close();

  const a = await signIn(browser, alice, path);
  const b = await signIn(browser, bob, path);
  await shot(a, '1-prejoin');
  await joinWithDevices(a);
  await joinWithDevices(b);

  for (const p of [a, b]) {
    await expect(tiles(p)).toHaveCount(2, { timeout: 30_000 });
    await expectFramesGrow(p);
    await expect.poll(() => liveRemoteAudio(p), { timeout: 20_000 }).toBeGreaterThan(0);
  }
  await shot(a, '2-room');
  console.log('frames alice<-bob', await remoteFrames(a), 'bob<-alice', await remoteFrames(b));

  // In-room chat: typed text is readable (light on dark) and reaches the other side.
  await bar(a).getByRole('button', { name: /^แชต/ }).click();
  const chatInput = a.locator('.chat-form input');
  await chatInput.fill('สวัสดี ทดสอบแชต');
  const contrast = await chatInput.evaluate((el) => {
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/\d+(\.\d+)?/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const st = getComputedStyle(el);
    return lum(st.color) - lum(st.backgroundColor);
  });
  expect(contrast).toBeGreaterThan(120);
  await chatInput.press('Enter');
  // Bob had the panel closed: the message waits as unread, then shows.
  await expect(bar(b).locator('.badge')).toHaveText('1', { timeout: 15_000 });
  await bar(b).getByRole('button', { name: /^แชต/ }).click();
  await expect(b.locator('.chat-messages')).toContainText('สวัสดี ทดสอบแชต', { timeout: 15_000 });
  await shot(a, '11-chat');
  await bar(a).getByRole('button', { name: /^แชต/ }).click();
  await bar(b).getByRole('button', { name: /^แชต/ }).click();

  // Optional long run (W5 acceptance): SOAK_MINUTES=15 npx playwright test
  const soak = Number(process.env.SOAK_MINUTES ?? 0);
  for (let minute = 1; minute <= soak; minute++) {
    await a.waitForTimeout(60_000);
    const fa = await expectFramesGrow(a);
    const fb = await expectFramesGrow(b);
    expect(await liveRemoteAudio(a)).toBeGreaterThan(0);
    expect(await liveRemoteAudio(b)).toBeGreaterThan(0);
    console.log(`soak minute ${minute}: frames alice<-bob ${fa}, bob<-alice ${fb}`);
  }

  // Turning the camera off is reflected on the other side.
  const muted = b.locator('.lk-participant-tile[data-lk-local-participant="false"][data-lk-video-muted="true"]');
  await bar(a).getByRole('button', { name: 'กล้อง', exact: true }).click();
  await expect(muted).toHaveCount(1, { timeout: 15_000 });
  await bar(a).getByRole('button', { name: 'กล้อง', exact: true }).click();
  await expect(muted).toHaveCount(0, { timeout: 15_000 });

  // Screen share Alice -> Bob, then stop.
  await bar(a).getByRole('button', { name: 'แชร์จอ', exact: true }).click();
  await expect(tiles(b, 'screen_share')).toHaveCount(1, { timeout: 30_000 });
  await expectFramesGrow(b, 'screen_share');
  await shot(b, '3-screen-share');
  // The shared screen fits above the control bar, also on a wide desktop window.
  await b.setViewportSize({ width: 1910, height: 900 });
  const shared = b.locator('.lk-participant-tile[data-lk-source="screen_share"]');
  await expect(shared).toContainText('จอที่แชร์');
  await expect
    .poll(async () => {
      const t = await shared.boundingBox();
      const c = await bar(b).boundingBox();
      return t && c ? Math.round(c.y - (t.y + t.height)) : -1;
    })
    .toBeGreaterThanOrEqual(0);
  await shot(b, '3b-screen-share-wide');
  await b.setViewportSize({ width: 1280, height: 720 });
  console.log('screen frames bob<-alice', await remoteFrames(b, 'screen_share'));
  await bar(a).getByRole('button', { name: 'หยุดแชร์จอ', exact: true }).click();
  await expect(tiles(b, 'screen_share')).toHaveCount(0, { timeout: 15_000 });

  // Short network loss for Bob: the session resumes without user action.
  await b.context().setOffline(true);
  await b.waitForTimeout(4_000);
  await b.context().setOffline(false);
  await expect(tiles(b)).toHaveCount(2, { timeout: 45_000 });
  await expectFramesGrow(b);

  // Leaving removes Bob from Alice's view; Bob can rejoin with a fresh token.
  await bar(b).getByRole('button', { name: 'ออกจากห้อง' }).click();
  await expect(b.getByText('คุณออกจากห้องแล้ว')).toBeVisible();
  await expect(tiles(a)).toHaveCount(1, { timeout: 20_000 });
  await b.locator('.lk-join-button').click();
  await expect(tiles(a)).toHaveCount(2, { timeout: 30_000 });
});

test('schedule through the website, invitee responds, phone-size layout', async ({ browser, request }) => {
  const { alice, bob } = await setup(request);
  const a = await signIn(browser, alice, '/meetings');
  await a.getByRole('link', { name: 'นัดประชุม' }).click();
  await a.getByLabel('หัวข้อ').fill('ทบทวนเวร ' + tag);
  await a.getByLabel('สถานที่ (ถ้ามี)').fill('ห้องประชุม 2');
  // Quick length: 30 minutes from the start.
  await a.getByRole('button', { name: '30 นาที', exact: true }).click();
  await expect(a.getByRole('button', { name: '30 นาที', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await a.getByLabel('ค้นหาผู้เข้าร่วม').fill('bob');
  await a.getByRole('checkbox', { name: /Bob/ }).check();
  await expect(a.getByRole('button', { name: 'เอา Bob ออก' })).toBeVisible();
  await shot(a, '4-form');
  await a.getByRole('button', { name: 'สร้างนัด' }).click();
  await expect(a.getByRole('heading', { name: 'ทบทวนเวร ' + tag })).toBeVisible();
  await expect(a.locator('.meet-facts')).toContainText('30 นาที');
  await expect(a.locator('.meet-facts')).toContainText('ห้องประชุม 2');
  await expect(a.locator('.meet-people li')).toHaveCount(2);
  await expect(a.locator('.meet-replies')).toContainText('รอตอบ 1');
  const meetingUrl = a.url();
  await shot(a, '5-detail');

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const b = await ctx.newPage();
  await b.goto('/login?next=/meetings');
  await b.getByLabel('อีเมล').fill(bob.email);
  await b.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await b.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  // The invite waits for Bob's reply, under today's heading.
  const row = b.getByRole('link', { name: new RegExp('ทบทวนเวร ' + tag) });
  await expect(b.locator('.meet-day', { has: row }).locator('.task-group-title')).toHaveText(/วันนี้|พรุ่งนี้/);
  await expect(b.locator('.meet-row', { has: row })).toContainText('รอคุณตอบ');
  await shot(b, '6a-mobile-list');
  await row.click();
  await b.getByRole('button', { name: 'ตอบรับ' }).click();
  await expect(b.getByRole('button', { name: 'ตอบรับ' })).toHaveAttribute('aria-pressed', 'true');
  expect(await b.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(b, '6-mobile-detail');

  await a.goto(meetingUrl);
  await expect(a.locator('.meet-people li', { hasText: 'Bob' }).locator('.sbadge')).toHaveText('ตอบรับ');
  await expect(a.locator('.meet-replies')).toContainText('ตอบรับ 1');
  await a.goto('/meetings');
  await expect(a.locator('.meet-live')).toContainText('E2E ประชุม ' + tag); // the meeting set up to start now
  await shot(a, '7-list');
  await a.getByRole('tab', { name: 'ที่ผ่านมา' }).click();
  await expect(a.getByText('ไม่มีการประชุมที่ผ่านมาใน 7 วัน')).toBeVisible();
});

test('app handoff opens the room signed in, once', async ({ browser, request }) => {
  const { bob, meetingId } = await setup(request);
  // What the app's "เข้าประชุมผ่านเว็บ" button does (ScpApi.webHandoff).
  const r = await request.post('/api/v1/web-handoff', { headers: auth(bob), data: { next: '/meet/' + meetingId } });
  expect(r.status()).toBe(201);
  const { url } = await r.json();
  expect(url).toMatch(/\/handoff#code=/);
  const page = await (await browser.newContext()).newPage();
  await page.goto(url);
  await page.waitForURL('**/meet/' + meetingId);
  await expect(page.locator('.lk-prejoin')).toBeVisible();
  expect(page.url()).not.toContain('code=');
  // Reload keeps the session through the HttpOnly cookie.
  await page.reload();
  await expect(page.locator('.lk-prejoin')).toBeVisible();
  // The same link cannot be used again, e.g. from browser history.
  const other = await (await browser.newContext()).newPage();
  await other.goto(url);
  await expect(other.getByRole('alert')).toContainText('หมดอายุหรือถูกใช้แล้ว');
});

test('sign up on the website, create an organization, colleague joins by invite code', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login');
  await page.getByRole('tab', { name: 'สมัครสมาชิก' }).click();
  const email = `owner-${tag}@e2e.local`;
  await page.getByLabel('ชื่อ-นามสกุล (ที่แสดง)').fill('Owner Web');
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill('short');
  await page.getByLabel('ยืนยันรหัสผ่าน').fill('short');
  await page.getByRole('button', { name: 'สมัครสมาชิก' }).click();
  await expect(page.getByRole('alert')).toContainText('อย่างน้อย 8');
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByLabel('ยืนยันรหัสผ่าน').fill(PASSWORD);
  await shot(page, '8-signup');
  await page.getByRole('button', { name: 'สมัครสมาชิก' }).click();
  await expect(page.getByRole('heading', { name: 'สวัสดี Owner Web' })).toBeVisible();
  await shot(page, '9-onboarding');
  await page.getByLabel('ชื่อองค์กร เช่น โรงพยาบาลสีชมพู').fill('รพ.เว็บ ' + tag);
  await page.getByRole('button', { name: 'สร้างองค์กร' }).click();
  await expect(page.getByRole('button', { name: 'แชตใหม่' })).toBeVisible(); // home is chats
  await expect(page.locator('.org-name')).toHaveText('รพ.เว็บ ' + tag);

  // Session survives a reload through the cookie.
  await page.reload();
  await expect(page.getByRole('button', { name: 'แชตใหม่' })).toBeVisible();
  await page.getByRole('link', { name: 'การประชุม', exact: true }).click();

  await expect(page.getByText('องค์กรยังมีคุณคนเดียว')).toBeVisible();
  // The organization's owner reaches members and the invite code through the admin centre.
  await page.getByRole('link', { name: 'ผู้ดูแลระบบ (Admin)' }).click();
  const invite = (await page.getByLabel('รหัสเชิญ').textContent())!.trim();
  expect(invite).toMatch(/^[A-Z0-9]{6,}$/);
  await page.getByRole('tab', { name: 'สมาชิก' }).click();
  await expect(page.locator('.people li')).toHaveCount(1);
  await shot(page, '10-org');

  const colleague = await (await browser.newContext()).newPage();
  await colleague.goto('/login?mode=register');
  await colleague.getByLabel('ชื่อ-นามสกุล (ที่แสดง)').fill('Colleague Web');
  await colleague.getByLabel('อีเมล').fill(`colleague-${tag}@e2e.local`);
  await colleague.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await colleague.getByLabel('ยืนยันรหัสผ่าน').fill(PASSWORD);
  await colleague.getByLabel('รหัสเชิญองค์กร (ถ้ามี)').fill(invite);
  await colleague.getByRole('button', { name: 'สมัครสมาชิก' }).click();
  await expect(colleague.locator('.org-name')).toHaveText('รพ.เว็บ ' + tag);

  // Duplicate email is rejected with a clear message.
  const dup = await (await browser.newContext()).newPage();
  await dup.goto('/login?mode=register');
  await dup.getByLabel('ชื่อ-นามสกุล (ที่แสดง)').fill('Dup');
  await dup.getByLabel('อีเมล').fill(email);
  await dup.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await dup.getByLabel('ยืนยันรหัสผ่าน').fill(PASSWORD);
  await dup.getByRole('button', { name: 'สมัครสมาชิก' }).click();
  await expect(dup.getByRole('alert')).toContainText('อีเมลนี้ถูกใช้งานแล้ว');
});

test('computer without a camera joins with audio and a clear message', async ({ browser, request }) => {
  const { alice, bob, meetingId } = await setup(request);
  const path = '/meet/' + meetingId;
  const a = await signIn(browser, alice, path);
  // Simulate a PC with a microphone but no webcam.
  await a.addInitScript(() => {
    const md = navigator.mediaDevices;
    const enumerate = md.enumerateDevices.bind(md);
    const gum = md.getUserMedia.bind(md);
    md.enumerateDevices = async () => (await enumerate()).filter((d) => d.kind !== 'videoinput');
    md.getUserMedia = async (c) => {
      if (c && c.video) throw new DOMException('Requested device not found', 'NotFoundError');
      return gum(c);
    };
  });
  await a.reload();
  await expect(a.getByText('ไม่พบกล้องในเครื่องนี้')).toBeVisible();
  const pre = a.locator('.lk-prejoin');
  await pre.getByRole('button', { name: 'ไมโครโฟน' }).click();
  await pre.locator('.lk-join-button').click();
  await expect(bar(a)).toBeVisible({ timeout: 30_000 });
  await bar(a).getByRole('button', { name: 'กล้อง', exact: true }).click();
  await expect(a.getByRole('alert')).toContainText('ไม่พบกล้อง');

  const b = await signIn(browser, bob, path);
  await joinWithDevices(b);
  await expect.poll(() => liveRemoteAudio(b), { timeout: 20_000 }).toBeGreaterThan(0); // Bob hears Alice
  await expectFramesGrow(a); // Alice still sees Bob
});

test('host mutes, removes and ends; attendance is recorded', async ({ browser, request }) => {
  const { alice, bob, meetingId } = await setup(request);
  const path = '/meet/' + meetingId;
  const a = await signIn(browser, alice, path);
  const b = await signIn(browser, bob, path);
  a.on('dialog', (d) => d.accept());
  await joinWithDevices(a);
  await joinWithDevices(b);
  await expect(tiles(a)).toHaveCount(2, { timeout: 30_000 });

  // Thai controls only for Bob (not host): no host actions in his list.
  await bar(b).getByRole('button', { name: /ผู้เข้าร่วม/ }).click();
  await expect(b.locator('.people-list li')).toHaveCount(2);
  await expect(b.getByRole('button', { name: 'ปิดไมค์' })).toHaveCount(0);
  await expect(b.getByRole('button', { name: 'จบการประชุมสำหรับทุกคน' })).toHaveCount(0);

  // Host mutes Bob's microphone through the server.
  await bar(a).getByRole('button', { name: /ผู้เข้าร่วม/ }).click();
  const bobRow = a.locator(`.people-list li[data-identity="${bob.id}"]`);
  await bobRow.getByRole('button', { name: 'ปิดไมค์' }).click();
  await expect(a.locator(`.lk-participant-tile[data-lk-local-participant="false"][data-lk-audio-muted="true"]`)).toHaveCount(1, { timeout: 15_000 });
  await expect(bar(b).getByRole('button', { name: 'ไมโครโฟน', exact: true })).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
  await shot(a, '12-host-panel');

  // Host removes Bob; Bob sees why and can rejoin (removal is not a ban).
  await bobRow.getByRole('button', { name: 'เชิญออก' }).click();
  await expect(b.getByText('ผู้จัดเชิญคุณออกจากห้อง')).toBeVisible({ timeout: 15_000 });
  await expect(tiles(a)).toHaveCount(1, { timeout: 15_000 });
  await b.locator('.lk-join-button').click();
  await expect(tiles(a)).toHaveCount(2, { timeout: 30_000 });

  // Host ends the meeting for everyone; nobody can come back.
  await a.getByRole('button', { name: 'จบการประชุมสำหรับทุกคน' }).click();
  await expect(b.getByText('ผู้จัดจบการประชุมแล้ว')).toBeVisible({ timeout: 15_000 });
  await expect(b.locator('.lk-prejoin')).toHaveCount(0);
  expect((await request.post(`/api/v1/meetings/${meetingId}/join`, { headers: auth(bob) })).status()).toBe(409);

  // Attendance arrives through the signed LiveKit webhook.
  const rows = await expect
    .poll(async () => (await (await request.get(`/api/v1/meetings/${meetingId}/attendance`, { headers: auth(alice) })).json()).length, { timeout: 20_000 })
    .toBeGreaterThanOrEqual(3);
  void rows;
  const list = await (await request.get(`/api/v1/meetings/${meetingId}/attendance`, { headers: auth(alice) })).json();
  expect(list.filter((r: { userId: string }) => r.userId === bob.id).length).toBe(2);
  expect(list.every((r: { leftAt: number | null }) => r.leftAt)).toBe(true);
  await a.goto('/meetings/' + meetingId);
  await expect(a.locator('table.attendance tbody tr')).toHaveCount(list.length);
  await shot(a, '13-attendance');
});

test('cancelled meeting cannot be entered', async ({ browser, request }) => {
  const { alice, meetingId } = await setup(request);
  expect((await request.post(`/api/v1/meetings/${meetingId}/cancel`, { headers: auth(alice) })).status()).toBe(200);
  const a = await signIn(browser, alice, '/meet/' + meetingId);
  await expect(a.getByText('การประชุมนี้ถูกยกเลิกแล้ว')).toBeVisible();
  expect((await request.post(`/api/v1/meetings/${meetingId}/join`, { headers: auth(alice) })).status()).toBe(409);
});
