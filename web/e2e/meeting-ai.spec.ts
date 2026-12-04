import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// The meetings-only site (SCP_MEETING_URL, here 127.0.0.1 next to SCP Talk on
// localhost): same accounts; speech in the room becomes captions and the
// meeting's transcript; a person's own AI app connects through /mcp after they
// allow it, reads the meeting and saves the summary.
// Needs the media server (LiveKit) and a server started with SCP_MEETING_URL.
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
  const info = await (await request.get('/api/v1/server-info')).json();
  if (info.termsVersion) await request.post('/api/v1/me/terms', { headers: { Authorization: 'Bearer ' + b.accessToken }, data: { version: info.termsVersion } });
  return { email, token: b.accessToken, id: b.user.id };
}
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

/** Chrome's speech recognition needs Google's servers; this stand-in speaks when the test says so. */
function fakeSpeech(page: Page) {
  return page.addInitScript(() => {
    class FakeRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        (window as unknown as { rec: FakeRecognition }).rec = this;
      }
      stop() {}
      abort() {
        this.onend = null;
      }
    }
    const w = window as unknown as Record<string, unknown>;
    w.SpeechRecognition = FakeRecognition;
    w.speak = (text: string) => {
      const rec = (window as unknown as { rec?: FakeRecognition }).rec;
      rec?.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] });
      return !!rec;
    };
  });
}

async function signIn(browser: Browser, a: Account, origin: string, next: string): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await fakeSpeech(page);
  await page.goto(origin + '/login?next=' + encodeURIComponent(next));
  await page.getByLabel(/อีเมล/).fill(a.email);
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

test('meeting site: captions become the transcript; an AI app connects, reads it and saves the summary', async ({ browser, request, baseURL }) => {
  test.setTimeout(240_000);
  const info = await (await request.get('/api/v1/server-info')).json();
  test.skip(!info.meetingConfigured || !info.meetingUrl, 'needs LiveKit and SCP_MEETING_URL');
  const MEET = info.meetingUrl as string;
  const shots = process.env.SHOTS;

  const alice = await register(request, 'Alice');
  const bob = await register(request, 'Bob');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(alice), data: { name: 'ประชุม AI ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(bob), data: { inviteCode: org.inviteCode } });
  const start = Date.now();
  const title = 'ประชุมงบประมาณ ' + tag;
  const m = await (await request.post('/api/v1/meetings', { headers: auth(alice), data: { orgId: org.id, title, startAt: start, endAt: start + 3_600_000, participantIds: [bob.id] } })).json();

  // The meeting site's sign-in: same accounts, nobody signs up there.
  const host = await signIn(browser, alice, MEET, `/meetings/${m.id}`);
  await expect(host.getByRole('link', { name: 'SCP Meeting' })).toBeVisible();
  await expect(host.getByRole('link', { name: /เชื่อม AI ช่วยสรุป/ })).toBeVisible();
  await expect(host.getByRole('link', { name: 'แชต' })).toHaveCount(0);
  const anon = await (await browser.newContext()).newPage();
  await anon.goto(MEET + '/login');
  await expect(anon.locator('.brand-lg')).toContainText('SCP Meeting');
  await expect(anon.getByRole('tab', { name: 'สมัครสมาชิก' })).toHaveCount(0);
  await anon.context().close();

  // In the room: the host's speech turns into captions everyone sees, and into the transcript.
  await host.goto(MEET + `/meet/${m.id}`);
  await join(host);
  const member = await signIn(browser, bob, baseURL!, `/meet/${m.id}`);
  await join(member);
  // Nobody has an AI app connected yet: no transcription, and nothing about it on screen.
  await expect(host.locator('.room-bar')).toBeVisible();
  await expect(host.locator('.caption-status')).toHaveCount(0);
  await expect(member.locator('.caption-status')).toHaveCount(0);

  // Alice connects an AI app (in another tab): it registers, she allows it, it gets a token.
  const ai = await host.context().newPage();
  const reg = await (await request.post(MEET + '/oauth/register', { data: { client_name: 'Test AI', redirect_uris: [baseURL + '/oauth-done'] } })).json();
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: baseURL + '/oauth-done', code_challenge: challenge, code_challenge_method: 'S256', state: 'abc' });
  await ai.goto(MEET + '/oauth/authorize?' + q);
  await expect(ai.getByRole('heading', { name: 'เชื่อมแอป AI กับการประชุมของคุณ' })).toBeVisible();
  await expect(ai.locator('.ai-consent')).toContainText('Test AI');
  if (shots) await ai.screenshot({ path: `${shots}/ai-consent.png` });
  const back = ai.waitForURL(/\/oauth-done\?/);
  await ai.getByRole('button', { name: 'อนุญาต', exact: true }).click();
  await back;
  const done = new URL(ai.url());
  expect(done.searchParams.get('state')).toBe('abc');
  const tok = await (
    await request.post(MEET + '/oauth/token', {
      form: { grant_type: 'authorization_code', code: done.searchParams.get('code')!, client_id: reg.client_id, redirect_uri: baseURL + '/oauth-done', code_verifier: verifier },
    })
  ).json();
  expect(tok.access_token).toBeTruthy();
  await ai.close();

  // The transcription bar now shows up for everyone in the room.
  await expect(member.locator('.caption-status')).toBeVisible({ timeout: 20_000 });
  await expect(host.locator('.caption-status')).toContainText('ปิดไมค์อยู่', { timeout: 20_000 });
  await host.getByRole('button', { name: /ไมโครโฟน/ }).first().click();
  await expect(host.locator('.caption-status')).toContainText('กำลังถอดเสียงของคุณ', { timeout: 15_000 });
  await expect.poll(() => host.evaluate(() => (window as unknown as { speak: (t: string) => boolean }).speak('ปีหน้าขอเพิ่มงบร้อยละห้า'))).toBe(true);
  await expect(host.locator('.captions')).toContainText('ปีหน้าขอเพิ่มงบร้อยละห้า');
  await expect(member.locator('.captions')).toContainText('Alice: ปีหน้าขอเพิ่มงบร้อยละห้า', { timeout: 15_000 });
  if (shots) await member.screenshot({ path: `${shots}/meeting-captions.png` });
  await expect
    .poll(async () => (await (await request.get(`/api/v1/meetings/${m.id}/transcript`, { headers: auth(bob) })).json()).lines.map((l: { text: string }) => l.text))
    .toEqual(['ปีหน้าขอเพิ่มงบร้อยละห้า']);

  // Stopping your own captions; then the organizer switches it off for the room.
  await host.getByRole('button', { name: 'หยุดถอดเสียงของฉัน' }).click();
  await expect(host.locator('.caption-status')).toContainText('คุณหยุดถอดเสียงของตัวเองไว้');
  await host.getByRole('button', { name: 'ถอดเสียงของฉัน' }).click();
  await host.getByRole('button', { name: /ผู้เข้าร่วม/ }).click();
  await host.getByLabel('ถอดเสียงเป็นข้อความ (ใช้สรุปการประชุม)').uncheck();
  await expect(member.locator('.caption-status')).toHaveCount(0, { timeout: 15_000 });
  await host.getByLabel('ถอดเสียงเป็นข้อความ (ใช้สรุปการประชุม)').check();
  await expect(member.locator('.caption-status')).toBeVisible({ timeout: 15_000 });
  await member.context().close();

  // The meeting page shows what was said.
  await host.goto(MEET + `/meetings/${m.id}`);
  await expect(host.locator('.meet-transcript')).toContainText('ปีหน้าขอเพิ่มงบร้อยละห้า');
  await expect(host.locator('.meet-summary')).toContainText('ยังไม่มีสรุป');
  // For AI apps that can't connect: the transcript copied with a summary request in front.
  await host.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: MEET });
  await host.getByRole('button', { name: 'คัดลอกพร้อมคำสั่งสรุป' }).click();
  await expect(host.getByRole('button', { name: /คัดลอกแล้ว วางใน AI/ })).toBeVisible();
  const pasted = await host.evaluate(() => navigator.clipboard.readText());
  expect(pasted).toMatch(/^ช่วยสรุปการประชุม[\s\S]*มติที่ประชุม[\s\S]*ประชุมงบประมาณ[\s\S]*Alice: ปีหน้าขอเพิ่มงบร้อยละห้า/);

  // The AI app reads what was said and saves the summary.
  const call = async (name: string, args: Record<string, unknown>) =>
    (await (await request.post(MEET + '/mcp', { headers: { Authorization: 'Bearer ' + tok.access_token }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json()).result;
  const tr = await call('get_transcript', { meeting_id: m.id });
  expect(tr.content[0].text).toContain('Alice: ปีหน้าขอเพิ่มงบร้อยละห้า');
  const saved = await call('save_summary', { meeting_id: m.id, summary: 'มติ: เพิ่มงบประมาณร้อยละห้า\nผู้รับผิดชอบ: Alice' });
  expect(saved.isError).toBeFalsy();

  // The summary shows on the meeting page, saved through the app.
  await host.goto(MEET + `/meetings/${m.id}`);
  await expect(host.locator('.meet-summary')).toContainText('มติ: เพิ่มงบประมาณร้อยละห้า');
  await expect(host.locator('.meet-summary')).toContainText('ผ่าน Test AI');
  if (shots) await host.screenshot({ path: `${shots}/meeting-summary.png`, fullPage: true });

  // The AI page lists the app; cutting it off stops it at once.
  await host.getByRole('link', { name: /เชื่อม AI ช่วยสรุป/ }).click();
  await expect(host.locator('.ai-url code')).toHaveText(MEET + '/mcp');
  await expect(host.locator('.ai-apps')).toContainText('Test AI');
  if (shots) await host.screenshot({ path: `${shots}/ai-connect.png`, fullPage: true });
  // Step-by-step examples per app, with the address filled in.
  await expect(host.locator('.ai-guide')).toContainText('Add custom connector');
  await host.getByRole('tab', { name: 'ChatGPT' }).click();
  await expect(host.locator('.ai-guide')).toContainText('Developer mode');
  await host.getByRole('tab', { name: 'Gemini' }).click();
  await expect(host.locator('.ai-guide')).toContainText('Add a custom app');
  await host.getByRole('tab', { name: 'โปรแกรมสาย IT' }).click();
  await expect(host.locator('.ai-guide')).toContainText(`claude mcp add --transport http scp-meeting ${MEET}/mcp`);
  await host.getByRole('tab', { name: 'AI ที่ต่อไม่ได้' }).click();
  await expect(host.locator('.ai-guide')).toContainText('คัดลอกพร้อมคำสั่งสรุป');
  if (shots) await host.screenshot({ path: `${shots}/ai-guides.png`, fullPage: true });
  await host.reload();
  await expect(host.getByRole('tab', { name: 'AI ที่ต่อไม่ได้' })).toHaveAttribute('aria-selected', 'true');
  host.once('dialog', (d) => void d.accept());
  await host.getByRole('button', { name: 'ยกเลิกการเชื่อม' }).click();
  await expect(host.getByText('ยังไม่มีแอป AI ที่เชื่อมกับบัญชีของคุณ')).toBeVisible();
  const gone = await request.post(MEET + '/mcp', { headers: { Authorization: 'Bearer ' + tok.access_token }, data: { jsonrpc: '2.0', id: 1, method: 'ping' } });
  expect(gone.status()).toBe(401);
});

test('SCP Talk opens the meeting site already signed in', async ({ browser, request, baseURL }) => {
  const info = await (await request.get('/api/v1/server-info')).json();
  test.skip(!info.meetingUrl, 'needs SCP_MEETING_URL');
  const carol = await register(request, 'Carol');
  await request.post('/api/v1/orgs', { headers: auth(carol), data: { name: 'เปิดเว็บประชุม ' + tag } });
  const page = await signIn(browser, carol, baseURL!, '/meetings');
  const tab = page.context().waitForEvent('page');
  await page.getByRole('button', { name: 'เว็บประชุม + AI สรุป' }).click();
  const meet = await tab;
  await meet.waitForURL(info.meetingUrl + '/meetings');
  await expect(meet.getByRole('link', { name: 'SCP Meeting' })).toBeVisible();
  await expect(meet.locator('.meet-site-name')).toHaveText('Carol');
});
