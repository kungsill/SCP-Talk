import { createHmac } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// Read receipts, the unread line, swipe to reply, picture sets with the viewer,
// the usage stats page and turning on two-step sign-in.
const PASSWORD = 'Passw0rd!web';

async function people(request: APIRequestContext, tag: string) {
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
  let n = 0;
  const say = (x: { token: string }, body: string) =>
    request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: auth(x), data: { type: 'text', body, clientMsgId: tag + ++n } });
  return { a, b, auth, org, conv, say };
}

async function signIn(browser: Browser, email: string, next: string, phone = false): Promise<Page> {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 850 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent(next));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + next.split('?')[0]);
  const later = page.getByRole('button', { name: 'ไว้ทีหลัง' });
  if (await later.isVisible().catch(() => false)) await later.click();
  return page;
}

test('read receipts, the unread line and swipe to reply', async ({ browser, request }) => {
  const { a, b, conv, say } = await people(request, Date.now().toString(36) + 'r');
  await say(a, 'สวัสดีครับ');
  await say(b, 'ข้อความเก่าที่อ่านแล้ว');
  const pa = await signIn(browser, a.email, '/chats/' + conv.id);
  const mine = pa.locator('.msg.mine', { hasText: 'สวัสดีครับ' });
  await expect(mine).toBeVisible();
  await expect(mine.locator('.read-mark')).toHaveText('อ่านแล้ว'); // Ben replied after it

  // Ben gets three messages while away, then opens the chat.
  await say(a, 'ประชุม 9 โมง');
  await say(a, 'ห้อง 2');
  await say(a, 'อย่าลืมเอกสาร');
  await expect(pa.locator('.msg.mine', { hasText: 'อย่าลืมเอกสาร' }).locator('.read-mark')).toHaveCount(0);
  const pb = await signIn(browser, b.email, '/chats/' + conv.id, true);
  const line = pb.locator('#unread-line');
  await expect(line).toHaveText('ข้อความที่ยังไม่อ่าน');
  // The line sits right before the first message Ben had not read.
  await expect(pb.locator('#unread-line + .msg')).toContainText('ประชุม 9 โมง');
  // Ann sees "read" at once (no reload).
  await expect(pa.locator('.msg.mine', { hasText: 'อย่าลืมเอกสาร' }).locator('.read-mark')).toHaveText('อ่านแล้ว');

  // Swipe a message to the left to reply to it.
  const bubble = pb.locator('.msg', { hasText: 'ห้อง 2' });
  const box = (await bubble.boundingBox())!;
  await bubble.evaluate((el, { x, y }) => {
    const fire = (type: string, cx: number) => el.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', clientX: cx, clientY: y, bubbles: true, isPrimary: true }));
    fire('pointerdown', x);
    for (let i = 1; i <= 8; i++) fire('pointermove', x - i * 12);
    fire('pointerup', x - 96);
  }, { x: box.x + box.width - 30, y: box.y + box.height / 2 });
  await expect(pb.locator('.composer-context')).toContainText('ตอบกลับ');
  await expect(pb.locator('.composer-context')).toContainText('ห้อง 2');
});

test('pictures sent together show as one set and open in the viewer', async ({ browser, request }) => {
  const { a, b, auth, conv } = await people(request, Date.now().toString(36) + 'p');
  const page0 = await signIn(browser, a.email, '/chats/' + conv.id);
  // Three small pictures from Ben, one after another.
  const png = await page0.evaluate(async () => {
    const out: string[] = [];
    for (const color of ['#c2257a', '#2563eb', '#16a34a']) {
      const c = document.createElement('canvas');
      c.width = 120;
      c.height = 90;
      const g = c.getContext('2d')!;
      g.fillStyle = color;
      g.fillRect(0, 0, 120, 90);
      out.push(c.toDataURL('image/png').split(',')[1]);
    }
    return out;
  });
  for (const [i, data] of png.entries()) {
    const f = await (await request.post(`/api/v1/files?conversationId=${conv.id}`, { headers: auth(b), multipart: { file: { name: `เวร-${i + 1}.png`, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') } } })).json();
    await request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: auth(b), data: { type: 'image', fileId: f.id, clientMsgId: `img${i}-${Date.now()}` } });
  }
  const grid = page0.locator('.photo-grid');
  await expect(grid).toBeVisible();
  await expect(grid.locator('.photo-tile')).toHaveCount(3);
  await expect(page0.locator('.msg .msg-img')).toHaveCount(0); // not three separate bubbles
  await grid.locator('.photo-tile').nth(1).click();
  const viewer = page0.getByRole('dialog', { name: 'ดูรูป' });
  await expect(viewer).toContainText('2/3');
  await expect(viewer.locator('.photo-stage img')).toBeVisible();
  // Close and save sit in the top bar, side by side (a class shared with the
  // profile-photo button once stacked them in the bottom-right corner).
  const closeBox = await viewer.getByRole('button', { name: 'ปิด' }).boundingBox();
  const saveBox = await viewer.getByRole('button', { name: 'บันทึกรูป' }).boundingBox();
  expect(closeBox!.y).toBeLessThan(80);
  expect(saveBox!.y).toBeLessThan(80);
  expect(closeBox!.x).toBeLessThan(saveBox!.x - closeBox!.width);
  await page0.keyboard.press('ArrowRight');
  await expect(viewer).toContainText('3/3');
  await page0.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
});

function totp(secret: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secret.replace(/\s/g, '')) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

test('admins see usage stats and turn on two-step sign-in', async ({ browser, request }) => {
  const { a, b, say } = await people(request, Date.now().toString(36) + 's');
  await say(a, 'หนึ่ง');
  await say(b, 'สอง');
  const page = await signIn(browser, a.email, '/stats');
  await expect(page.getByRole('heading', { name: 'สถิติการใช้งาน' })).toBeVisible();
  await expect(page.locator('.stat-tile', { hasText: 'ข้อความวันนี้' }).locator('.stat-value')).toHaveText('2');
  await expect(page.locator('.bar-chart')).toHaveCount(2);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/stats-chart.png` });
  await page.getByRole('button', { name: 'ดูเป็นตาราง' }).click();
  await expect(page.locator('.data-table tbody tr')).toHaveCount(14);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/stats.png`, fullPage: true });

  // Two-step sign-in from the web.
  await page.goto('/me');
  await expect(page.locator('.mfa-box.warn')).toBeVisible(); // an admin is reminded
  await page.getByRole('button', { name: 'เปิดการยืนยัน 2 ขั้นตอน' }).click();
  await page.getByLabel('รหัสผ่านปัจจุบัน').fill(PASSWORD);
  await page.getByRole('button', { name: 'ถัดไป' }).click();
  await expect(page.getByAltText('คิวอาร์โค้ดสำหรับแอป Authenticator')).toBeVisible();
  const secret = (await page.locator('.mfa-secret').textContent())!;
  await page.getByLabel('ขั้นที่ 3: ใส่รหัส 6 หลักที่แอปแสดง').fill(totp(secret));
  await page.getByRole('button', { name: 'เปิดใช้งาน' }).click();
  await expect(page.locator('.mfa-codes li')).toHaveCount(8);
  await page.getByRole('button', { name: 'เก็บไว้แล้ว' }).click();
  await expect(page.getByText('ยืนยันตัวตน 2 ขั้นตอน: เปิด')).toBeVisible();

  // Signing in now asks for the code.
  const ctx = await browser.newContext();
  const p2 = await ctx.newPage();
  await p2.goto('/login');
  await p2.getByLabel('อีเมล').fill(a.email);
  await p2.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await p2.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(p2.getByText(/รหัส.*Authenticator|รหัสยืนยัน/).first()).toBeVisible();
});
