import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';

// Stickers, emoji, reactions and forwarding: the everyday chat touches people
// expect from LINE, plus sending a Drive file into a chat.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string, key: string) {
  const email = `${key}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, id: b.user.id as string, token: b.accessToken as string };
}

async function signIn(browser: Browser, email: string, path: string) {
  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + path);
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

test('stickers, emoji, reactions, forwarding to someone new, and Drive files into chat', async ({ browser, request }) => {
  const ann = await register(request, 'Ann Fun', 'annf');
  const ben = await register(request, 'Ben Fun', 'benf');
  const cat = await register(request, 'Cat Fun', 'catf');
  const auth = (u: { token: string }) => ({ Authorization: 'Bearer ' + u.token });
  const org = await (await request.post('/api/v1/orgs', { headers: auth(ann), data: { name: 'สนุก ' + tag } })).json();
  for (const u of [ben, cat]) await request.post('/api/v1/orgs/join', { headers: auth(u), data: { inviteCode: org.inviteCode } });
  const dm = await (await request.post('/api/v1/conversations/direct', { headers: auth(ann), data: { userId: ben.id } })).json();

  const a = await signIn(browser, ann.email, '/chats/' + dm.id);
  const b = await signIn(browser, ben.email, '/chats/' + dm.id);

  // Emoji picker puts the emoji where the cursor is.
  const box = a.getByLabel('พิมพ์ข้อความ');
  await box.fill('ขอบคุณครับ');
  await a.getByRole('button', { name: 'อิโมจิ', exact: true }).click();
  await a.getByRole('tab', { name: 'มือ' }).click();
  await a.getByRole('button', { name: '🙏', exact: true }).click();
  await expect(box).toHaveValue('ขอบคุณครับ🙏');
  await box.press('Enter');
  await expect(b.locator('.msg', { hasText: 'ขอบคุณครับ🙏' })).toBeVisible();

  // A captioned work sticker and an animated one.
  await a.getByRole('button', { name: 'สติกเกอร์', exact: true }).click();
  await a.getByRole('tab', { name: 'งาน รพ.' }).click();
  await a.getByRole('button', { name: 'สติกเกอร์ รับทราบ' }).click();
  const received = b.locator('.msg .sticker', { hasText: 'รับทราบ' });
  await expect(received).toBeVisible();
  await expect.poll(() => received.locator('img').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBeGreaterThan(0);
  await a.getByRole('button', { name: 'สติกเกอร์', exact: true }).click();
  await a.getByRole('tab', { name: 'ขยับได้' }).click();
  await a.getByRole('button', { name: 'สติกเกอร์ ขำน้ำตาไหล' }).click();
  await expect(b.locator('.msg .sticker img[src="/stickers/noto/1f602.webp"]')).toBeVisible();
  await expect(b.locator('.chat-item', { hasText: 'Ann Fun' })).toContainText('ส่งสติกเกอร์');
  await expect(a.locator('.picker-credit')).toHaveCount(0);

  // Ben reacts from the hover button; Ann sees it live, and Ann's own tap adds hers.
  const thanks = b.locator('.msg', { hasText: 'ขอบคุณครับ🙏' });
  await thanks.hover();
  await thanks.getByRole('button', { name: 'ตอบด้วยอิโมจิ' }).click();
  await b.getByRole('button', { name: 'ตอบด้วย ❤️' }).click();
  const chip = a.locator('.msg', { hasText: 'ขอบคุณครับ🙏' }).locator('.reaction');
  await expect(chip).toHaveText('❤️');
  await expect(chip).toHaveAttribute('title', 'Ben Fun');
  await chip.click();
  await expect(b.locator('.msg', { hasText: 'ขอบคุณครับ🙏' }).locator('.reaction')).toHaveText('❤️2');
  // Changing to another emoji replaces Ben's reaction.
  await thanks.hover();
  await thanks.getByRole('button', { name: 'ตอบด้วยอิโมจิ' }).click();
  await b.getByRole('button', { name: 'ตอบด้วย 👍' }).click();
  await expect(a.locator('.msg', { hasText: 'ขอบคุณครับ🙏' }).locator('.reaction')).toHaveText(['❤️', '👍']);

  // Forward to Cat, whom Ann has never chatted with: search finds her by name.
  const mine = a.locator('.msg.mine', { hasText: 'ขอบคุณครับ🙏' });
  await mine.hover();
  await mine.getByRole('button', { name: 'ส่งต่อ', exact: true }).click();
  await a.getByLabel('ค้นหาผู้รับ').fill('Cat');
  await a.locator('.forward-list label', { hasText: 'Cat Fun' }).click();
  await a.getByRole('button', { name: /^ส่งต่อ \(1\)/ }).click();
  await expect(a.getByRole('status')).toHaveText('ส่งต่อแล้ว 1 แห่ง');
  const c = await signIn(browser, cat.email, '/chats');
  await c.locator('.chat-item', { hasText: 'Ann Fun' }).click();
  await expect(c.locator('.msg', { hasText: 'ขอบคุณครับ🙏' }).locator('.forwarded')).toHaveText('ส่งต่อจาก Ann Fun');

  // A Drive file goes into Ben's chat as an attachment he can open.
  const up = await request.post(`/api/v1/files?orgId=${org.id}&folderId=`, { headers: auth(ann), multipart: { file: { name: 'เวร-ธันวา.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 roster') } } });
  expect(up.status()).toBe(201);
  await a.goto('/drive');
  await a.locator('li', { hasText: 'เวร-ธันวา.pdf' }).getByRole('button', { name: 'ส่งในแชต' }).click();
  await a.getByLabel('ค้นหาผู้รับ').fill('Ben');
  await a.locator('.forward-list label', { hasText: 'Ben Fun' }).click();
  await a.getByRole('button', { name: /^ส่ง \(1\)/ }).click();
  await expect(a.getByRole('status')).toHaveText('ส่งแล้ว 1 แห่ง');
  await expect(b.locator('.msg .file-card', { hasText: 'เวร-ธันวา.pdf' })).toBeVisible();
});

// 1x1 GIF used as an uploaded sticker and as a GIF from the device.
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');

test("the hospital's own stickers, GIFs from the device, and GIF search", async ({ browser, request }) => {
  const ann = await register(request, 'Ann Admin', 'anns');
  const ben = await register(request, 'Ben Member', 'bens');
  const auth = (u: { token: string }) => ({ Authorization: 'Bearer ' + u.token });
  const org = await (await request.post('/api/v1/orgs', { headers: auth(ann), data: { name: 'สติกเกอร์ ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(ben), data: { inviteCode: org.inviteCode } });
  const dm = await (await request.post('/api/v1/conversations/direct', { headers: auth(ann), data: { userId: ben.id } })).json();

  // Ann (admin) adds a mascot sticker on the organization page.
  const a = await signIn(browser, ann.email, '/org');
  await a.getByRole('tab', { name: 'สติกเกอร์' }).click();
  await a.getByLabel('ชื่อชุดสติกเกอร์').fill('มาสคอต รพ.');
  await a.getByLabel('คำอธิบายสติกเกอร์').fill('สู้ๆ นะ');
  await a.getByLabel('รูปสติกเกอร์').setInputFiles({ name: 'fight.gif', mimeType: 'image/gif', buffer: GIF });
  await a.getByRole('button', { name: 'เพิ่ม', exact: true }).click();
  await expect(a.getByRole('status')).toHaveText('เพิ่มสติกเกอร์แล้ว 1 รูป');
  await expect(a.locator('.org-sticker-grid li', { hasText: 'สู้ๆ นะ' }).locator('img')).toBeVisible();

  // Ben sees the mascot pack first and sends it; Ann sees it in the chat.
  const b = await signIn(browser, ben.email, '/chats/' + dm.id);
  await b.getByRole('button', { name: 'สติกเกอร์', exact: true }).click();
  await expect(b.getByRole('tab').first()).toHaveText('มาสคอต รพ.');
  await b.getByRole('button', { name: 'สติกเกอร์ สู้ๆ นะ' }).click();
  await a.goto('/chats/' + dm.id);
  await expect(a.locator('.msg .sticker img[alt="สติกเกอร์ สู้ๆ นะ"]')).toBeVisible();

  // A GIF from the device goes as an image that plays.
  await b.getByRole('button', { name: 'สติกเกอร์', exact: true }).click();
  await b.getByLabel('เลือกไฟล์ GIF').setInputFiles({ name: 'dance.gif', mimeType: 'image/gif', buffer: GIF });
  await expect(a.locator('.msg .bubble.media img')).toBeVisible();

  // GIF search (GIPHY answered by stand-ins here: the dev server has no key).
  const sent: string[] = [];
  await b.route('**/api/v1/server-info', async (r) => r.fulfill({ json: { ...(await (await r.fetch()).json()), gifSearch: true } }));
  await b.route('**/api/v1/gifs?*', (r) => r.fulfill({ json: { gifs: [{ id: 'Abc123', title: 'happy cat', width: 200, height: 150 }], next: null } }));
  await b.route('**/api/v1/gifs/*/preview', (r) => r.fulfill({ body: GIF, contentType: 'image/gif' }));
  await b.route('**/api/v1/conversations/*/gif', async (r) => {
    sent.push(r.request().postDataJSON().gifId);
    await r.fulfill({ status: 404, json: { error: { code: 'gif_off', message: 'ยังไม่ได้เปิดใช้การค้นหา GIF' } } });
  });
  await b.reload();
  await b.getByRole('button', { name: 'สติกเกอร์', exact: true }).click();
  await b.getByRole('tab', { name: 'GIF' }).click();
  await expect(b.locator('.picker-credit')).toHaveText('Powered by GIPHY');
  await b.getByLabel('ค้นหา GIF').fill('cat');
  await b.getByRole('button', { name: 'GIF happy cat' }).click();
  await expect.poll(() => sent).toEqual(['Abc123']);
  await expect(b.getByRole('alert')).toContainText('ยังไม่ได้เปิดใช้การค้นหา GIF');
});
