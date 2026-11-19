import { expect, test } from '@playwright/test';

// Screenshot of the chat look (SHOTS=<dir>): a direct chat with a few messages.
const PASSWORD = 'Passw0rd!web';

test('chat look', async ({ browser, request }) => {
  const tag = Date.now().toString(36);
  const reg = async (name: string, slug: string) => {
    const email = `${slug}-${tag}@e2e.local`;
    const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
    return { email, token: b.accessToken as string, id: b.user.id as string };
  };
  const a = await reg('สมศรี ใจดี', 'somsri');
  const b = await reg('วิชัย รักงาน', 'wichai');
  const auth = (x: { token: string }) => ({ Authorization: 'Bearer ' + x.token });
  const org = await (await request.post('/api/v1/orgs', { headers: auth(a), data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(b), data: { inviteCode: org.inviteCode } });
  const conv = await (await request.post('/api/v1/conversations/direct', { headers: auth(a), data: { userId: b.id } })).json();
  const say = (x: { token: string }, body: string, i: number) =>
    request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: auth(x), data: { type: 'text', body, clientMsgId: tag + i } });
  await say(b, 'สวัสดีครับ พรุ่งนี้ประชุมกี่โมงครับ', 1);
  await say(a, 'สวัสดีค่ะ 9 โมงค่ะ ห้องประชุมชั้น 2', 2);
  await say(a, 'อย่าลืมเอกสารสรุปเวรด้วยนะคะ', 3);
  await say(b, 'รับทราบครับ 👍', 4);
  await say(b, 'เดี๋ยวส่งไฟล์ให้ก่อนเที่ยงครับ', 5);

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent('/chats/' + conv.id));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/chats/**');
  await expect(page.getByText('รับทราบครับ')).toBeVisible();
  const later = page.getByRole('button', { name: 'ไว้ทีหลัง' });
  if (await later.isVisible().catch(() => false)) await later.click();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-look.png` });
  await page.getByRole('button', { name: 'เมนูแชต' }).click();
  await page.getByRole('menuitem', { name: 'ตั้งค่าพื้นหลังแชต' }).click();
  await page.getByRole('button', { name: /ไล่สีโลโก้/ }).click();
  await page.getByRole('button', { name: 'ปิด' }).first().click();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-look-brand.png` });
});

test('chat look on a phone (dark mode)', async ({ browser, request }) => {
  const tag = Date.now().toString(36) + 'p';
  const reg = async (name: string, slug: string) => {
    const email = `${slug}-${tag}@e2e.local`;
    const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
    return { email, token: b.accessToken as string, id: b.user.id as string };
  };
  const a = await reg('สมศรี ใจดี', 'somsri');
  const b = await reg('วิชัย รักงาน', 'wichai');
  const auth = (x: { token: string }) => ({ Authorization: 'Bearer ' + x.token });
  const org = await (await request.post('/api/v1/orgs', { headers: auth(a), data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(b), data: { inviteCode: org.inviteCode } });
  const conv = await (await request.post('/api/v1/conversations/group', { headers: auth(a), data: { orgId: org.id, name: 'งานสุขภาพดิจิทัล โรงพยาบาลสีชมพู', memberIds: [b.id] } })).json();
  await request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: auth(a), data: { type: 'text', body: 'ทดสอบข้อความยาว ๆ บนมือถือว่าไม่ล้นจอ', clientMsgId: tag + 1 } });
  await request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: auth(b), data: { type: 'text', body: 'รับทราบครับ', clientMsgId: tag + 2 } });
  const ctx = await browser.newContext({ viewport: { width: 393, height: 850 }, colorScheme: 'dark', isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent('/chats/' + conv.id));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/chats/**');
  await expect(page.locator('.bubble', { hasText: 'รับทราบครับ' })).toBeVisible();
  const later = page.getByRole('button', { name: 'ไว้ทีหลัง' });
  if (await later.isVisible().catch(() => false)) await later.click();
  // Nothing wider than the screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: 'เมนูแชต' })).toBeInViewport();
  // LINE-style composer: mic while empty, send once there is text.
  await expect(page.getByRole('button', { name: 'อัดข้อความเสียง' })).toBeInViewport();
  await expect(page.locator('.conversation')).toHaveClass(/chat-dark/); // follows the phone's dark mode
  // The chat fills the screen to the bottom edge (no gap under the composer).
  const gap = await page.evaluate(() => window.innerHeight - document.querySelector('.composer-wrap')!.getBoundingClientRect().bottom);
  expect(Math.abs(gap)).toBeLessThanOrEqual(1);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-phone.png` });
  await page.getByLabel('พิมพ์ข้อความ').fill('สวัสดีครับ');
  await expect(page.getByRole('button', { name: 'ส่ง', exact: true })).toBeInViewport();
  await page.getByLabel('พิมพ์ข้อความ').fill('');
  await page.getByRole('button', { name: 'เพิ่มเติม' }).click();
  await expect(page.getByRole('menuitem', { name: 'โหวต' })).toBeInViewport();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-phone-plus.png` });
  await page.getByRole('button', { name: 'เพิ่มเติม' }).click();
  // Recording: [trash] [● time] [send] across the row; the send button sends.
  await page.getByRole('button', { name: 'อัดข้อความเสียง' }).click();
  await expect(page.getByRole('button', { name: 'ส่งข้อความเสียง' })).toBeInViewport();
  await expect(page.getByLabel('พิมพ์ข้อความ')).toBeHidden();
  await page.waitForTimeout(1200);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-phone-recording.png` });
  await page.getByRole('button', { name: 'ส่งข้อความเสียง' }).click();
  await expect(page.locator('audio.voice-msg')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel('พิมพ์ข้อความ')).toBeVisible();
  await page.getByRole('button', { name: 'เมนูแชต' }).click();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-phone-menu.png` });
});

test('voice notes and videos play inside the chat', async ({ browser, request }) => {
  const tag = Date.now().toString(36) + 'v';
  const reg = async (name: string, slug: string) => {
    const email = `${slug}-${tag}@e2e.local`;
    const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
    return { email, token: b.accessToken as string, id: b.user.id as string };
  };
  const a = await reg('สมศรี ใจดี', 'somsri');
  const b = await reg('วิชัย รักงาน', 'wichai');
  const auth = (x: { token: string }) => ({ Authorization: 'Bearer ' + x.token });
  const org = await (await request.post('/api/v1/orgs', { headers: auth(a), data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(b), data: { inviteCode: org.inviteCode } });
  const conv = await (await request.post('/api/v1/conversations/direct', { headers: auth(a), data: { userId: b.id } })).json();
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(60)]);
  let n = 0;
  const send = async (name: string, mimeType: string) => {
    const f = await (await request.post(`/api/v1/files?conversationId=${conv.id}`, { headers: auth(b), multipart: { file: { name, mimeType, buffer: webm } } })).json();
    await request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: auth(b), data: { type: 'file', fileId: f.id, clientMsgId: tag + ++n } });
    return f;
  };
  const voice = await send('ข้อความเสียง-2026-11-18-19-44-00.webm', 'audio/webm');
  expect(voice.mime).toBe('audio/webm');
  await send('คลิปงานวันพยาบาล.mp4', 'video/mp4');

  const ctx = await browser.newContext({ viewport: { width: 393, height: 850 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent('/chats/' + conv.id));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/chats/**');
  // The voice note is a player, not a download link.
  await expect(page.locator('audio.voice-msg')).toBeVisible();
  await expect(page.locator('.file-link', { hasText: 'ข้อความเสียง' })).toHaveCount(0);
  // The video plays in place after a tap.
  await page.getByRole('button', { name: /เล่นวิดีโอ/ }).click();
  await expect(page.locator('video.video-msg')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-media.png` });
});

test('pictures and videos are checked before sending, and videos show a thumbnail', async ({ browser, request }) => {
  const tag = Date.now().toString(36) + 'u';
  const reg = async (name: string, slug: string) => {
    const email = `${slug}-${tag}@e2e.local`;
    const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
    return { email, token: b.accessToken as string, id: b.user.id as string };
  };
  const a = await reg('สมศรี ใจดี', 'somsri');
  const b = await reg('วิชัย รักงาน', 'wichai');
  const auth = (x: { token: string }) => ({ Authorization: 'Bearer ' + x.token });
  const org = await (await request.post('/api/v1/orgs', { headers: auth(a), data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(b), data: { inviteCode: org.inviteCode } });
  const conv = await (await request.post('/api/v1/conversations/direct', { headers: auth(a), data: { userId: b.id } })).json();

  const ctx = await browser.newContext({ viewport: { width: 393, height: 850 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent('/chats/' + conv.id));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/chats/**');
  const later = page.getByRole('button', { name: 'ไว้ทีหลัง' });
  if (await later.isVisible().catch(() => false)) await later.click();

  // A real picture and a real short clip, made in the browser.
  const media = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 240;
    const g = c.getContext('2d')!;
    const paint = (t: number) => {
      g.fillStyle = '#c2257a';
      g.fillRect(0, 0, 320, 240);
      g.fillStyle = '#fff';
      g.font = 'bold 40px sans-serif';
      g.fillText('SCP ' + t, 40, 130);
    };
    paint(0);
    const png = c.toDataURL('image/png').split(',')[1];
    const rec = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm' });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const stopped = new Promise((r) => (rec.onstop = r));
    rec.start(100);
    for (let i = 1; i <= 12; i++) {
      paint(i);
      await new Promise((r) => setTimeout(r, 100));
    }
    rec.stop();
    await stopped;
    const buf = new Uint8Array(await new Blob(parts, { type: 'video/webm' }).arrayBuffer());
    let bin = '';
    for (const x of buf) bin += String.fromCharCode(x);
    return { png, webm: btoa(bin) };
  });

  await page.getByLabel('แนบรูป').setInputFiles([
    { name: 'ผิดรูป.png', mimeType: 'image/png', buffer: Buffer.from(media.png, 'base64') },
    { name: 'เวรเช้า.png', mimeType: 'image/png', buffer: Buffer.from(media.png, 'base64') },
    { name: 'คลิปห้องยา.webm', mimeType: 'video/webm', buffer: Buffer.from(media.webm, 'base64') },
  ]);
  const sheet = page.getByRole('dialog', { name: 'ตรวจก่อนส่ง' });
  await expect(sheet.getByRole('img', { name: 'ตัวอย่างรูป เวรเช้า.png' })).toBeVisible();
  await expect(sheet.getByLabel('ตัวอย่างวิดีโอ คลิปห้องยา.webm')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/upload-preview.png` });
  // Picked the wrong picture: take it out before anyone sees it.
  await sheet.getByRole('button', { name: 'เอาออก ผิดรูป.png' }).click();
  await sheet.getByRole('button', { name: 'ส่ง 2 รายการ' }).click();
  await expect(sheet).toHaveCount(0, { timeout: 20_000 });

  // The other person sees the picture and the clip's thumbnail.
  const msgs = await (await request.get(`/api/v1/conversations/${conv.id}/messages`, { headers: auth(b) })).json();
  const files = (msgs as { file: { name: string; thumbId?: string } | null }[]).filter((m) => m.file).map((m) => m.file!);
  expect(files.map((f) => f.name)).toEqual(['เวรเช้า.png', 'คลิปห้องยา.webm']);
  expect(files[1].thumbId).toBeTruthy();
  await expect(page.locator('.video-thumb img')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/upload-sent.png` });
  await page.getByRole('button', { name: /เล่นวิดีโอ/ }).click();
  await expect(page.locator('video.video-msg')).toBeVisible();
});
