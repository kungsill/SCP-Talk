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
  expect(r.status()).toBe(201);
  const b = await r.json();
  return { email, token: b.accessToken, id: b.user.id, name };
}
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function team(request: APIRequestContext, names: string[]) {
  const people: Account[] = [];
  for (const n of names) people.push(await register(request, n));
  const org = await (await request.post('/api/v1/orgs', { headers: auth(people[0]), data: { name: 'แชต ' + tag } })).json();
  for (const p of people.slice(1)) await request.post('/api/v1/orgs/join', { headers: auth(p), data: { inviteCode: org.inviteCode } });
  return people;
}

async function open(browser: Browser, a: Account, path: string, viewport?: { width: number; height: number }): Promise<Page> {
  const page = await (await browser.newContext(viewport ? { viewport } : {})).newPage();
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test('direct and group chat in real time, files, and a meeting from chat', async ({ browser, request }) => {
  const [ann, ben, cat] = await team(request, ['Ann', 'Ben', 'Cat']);
  const a = await open(browser, ann, '/chats');
  const b = await open(browser, ben, '/chats');

  // Ann starts a direct chat with Ben.
  await a.getByRole('button', { name: 'แชตใหม่' }).click();
  await a.getByRole('checkbox', { name: /Ben/ }).check();
  await a.getByRole('button', { name: 'เริ่มแชต' }).click();
  await a.waitForURL(/\/chats\/.+/);
  const box = a.getByLabel('พิมพ์ข้อความ');
  await box.fill('สวัสดีครับ ดูลิงก์ https://example.org ด้วย');
  await box.press('Enter');
  await expect(a.locator('.msg.mine')).toHaveCount(1);

  // Ben sees it arrive without reloading: unread in the list, then in the room.
  const item = b.locator('.chat-item', { hasText: 'Ann' });
  await expect(item.locator('.unread')).toHaveText('1', { timeout: 10_000 });
  await item.click();
  await expect(b.locator('.msg').last()).toContainText('สวัสดีครับ');
  await expect(b.locator('.msg a[href="https://example.org"]')).toHaveAttribute('rel', /noopener/);
  await expect(item.locator('.unread')).toHaveCount(0);
  await b.getByLabel('พิมพ์ข้อความ').fill('รับทราบ\nบรรทัดสอง');
  await b.getByRole('button', { name: 'ส่ง', exact: true }).click();
  await expect(a.locator('.msg:not(.mine)').last()).toContainText('บรรทัดสอง', { timeout: 10_000 });

  // HTML is shown as text, never rendered.
  await box.fill('<img src=x onerror=alert(1)>');
  await box.press('Enter');
  await expect(b.locator('.msg').last()).toContainText('<img src=x onerror=alert(1)>', { timeout: 10_000 });
  await expect(b.locator('.messages img[src="x"]')).toHaveCount(0);

  // A file goes through upload, opens to read in the app, and downloads from there.
  await a.getByLabel('แนบไฟล์', { exact: true }).setInputFiles({ name: 'รายงาน.txt', mimeType: 'text/plain', buffer: Buffer.from('ข้อมูลทดสอบ') });
  await a.getByRole('button', { name: 'ส่ง 1 รายการ' }).click(); // check before sending
  await expect(b.locator('.file-card', { hasText: 'รายงาน.txt' })).toBeVisible({ timeout: 10_000 });
  await b.locator('.file-card', { hasText: 'รายงาน.txt' }).locator('.file-card-main').click();
  const reader = b.getByRole('dialog', { name: 'อ่านไฟล์ รายงาน.txt' });
  await expect(reader).toContainText('ข้อมูลทดสอบ');
  const download = b.waitForEvent('download');
  await reader.getByRole('button', { name: 'ดาวน์โหลด' }).click();
  expect((await download).suggestedFilename()).toBe('รายงาน.txt');
  await reader.getByRole('button', { name: 'ปิด' }).click();
  await expect(reader).toHaveCount(0);
  await shot(b, '17-chat-direct');

  // Group chat with three people, then a meeting started from the chat.
  await a.goto('/chats');
  await a.getByRole('button', { name: 'แชตใหม่' }).click();
  await a.getByRole('checkbox', { name: /Ben/ }).check();
  await a.getByRole('checkbox', { name: /Cat/ }).check();
  await a.getByLabel('ชื่อกลุ่ม').fill('ทีมวอร์ด 3');
  await a.getByRole('button', { name: 'สร้างกลุ่ม' }).click();
  await expect(a.getByRole('heading', { name: 'ทีมวอร์ด 3' })).toBeVisible();
  await a.getByRole('button', { name: /ประชุม/ }).click();
  await a.waitForURL(/\/meet\//);
  const meetingPath = new URL(a.url()).pathname;

  const c = await open(browser, cat, '/chats', { width: 390, height: 844 });
  await c.locator('.chat-item', { hasText: 'ทีมวอร์ด 3' }).click();
  const invite = c.locator('.msg a', { hasText: meetingPath });
  await expect(invite).toBeVisible();
  await shot(c, '18-chat-mobile');
  expect(await c.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const meeting = await (await request.get('/api/v1/meetings/' + meetingPath.split('/').pop(), { headers: auth(cat) })).json();
  expect(meeting.participants.map((p: { userId: string }) => p.userId).sort()).toEqual([ann.id, ben.id, cat.id].sort());
});

test('mention, reply, edit, pin, DING, read status, forward, recall, search, contacts and group admin', async ({ browser, request }) => {
  const [ann, ben, cat] = await team(request, ['Ann', 'Ben', 'Cat']);
  const group = await (await request.post('/api/v1/conversations/group', { headers: auth(ann), data: { orgId: (await (await request.get('/api/v1/orgs', { headers: auth(ann) })).json())[0].id, name: 'ทีม ' + tag, memberIds: [ben.id, cat.id] } })).json();
  const a = await open(browser, ann, '/chats/' + group.id);
  const b = await open(browser, ben, '/chats/' + group.id);
  a.on('dialog', (d) => d.accept());
  b.on('dialog', (d) => d.accept());
  // A message by its own text (not text quoted inside a reply).
  const menu = (p: Page, text: string) => p.locator('.msg').filter({ has: p.locator('.msg-text', { hasText: text }) }).last();
  const choose = async (p: Page, text: string, item: string) => {
    await menu(p, text).getByRole('button', { name: 'ตัวเลือกข้อความ' }).click();
    await p.getByRole('menuitem', { name: item }).click();
  };

  // @mention with autocomplete; Ben gets a notification and a highlighted message.
  const box = a.getByLabel('พิมพ์ข้อความ');
  await box.fill('@Be');
  await a.getByRole('listbox', { name: 'เลือกคนที่จะกล่าวถึง' }).getByRole('button', { name: '@Ben' }).click();
  await box.pressSequentially('ช่วยทบทวนเวรพรุ่งนี้');
  await box.press('Enter');
  await expect(menu(b, 'ทบทวนเวร').locator('.bubble.mention')).toBeVisible({ timeout: 10_000 });
  await expect(b.locator('.bell .badge')).toBeVisible({ timeout: 10_000 });
  await b.locator('.bell > .btn').click();
  await expect(b.locator('.bell-item', { hasText: 'Ann กล่าวถึงคุณ' })).toContainText('ทบทวนเวร');
  await b.locator('.bell > .btn').click();

  // Reply with a quote.
  await choose(b, 'ทบทวนเวร', 'ตอบกลับ');
  await b.getByLabel('พิมพ์ข้อความ').fill('ได้ครับ');
  await b.getByLabel('พิมพ์ข้อความ').press('Enter');
  await expect(menu(a, 'ได้ครับ').locator('.quote')).toContainText('ทบทวนเวร', { timeout: 10_000 });

  // Edit own message; others see the new text marked as edited.
  await choose(a, 'ทบทวนเวร', 'แก้ไข');
  await box.fill('@Ben ช่วยทบทวนเวรวันศุกร์');
  await box.press('Enter');
  await expect(menu(b, 'วันศุกร์')).toContainText('แก้ไขแล้ว', { timeout: 10_000 });

  // Pin for everyone.
  await choose(a, 'วันศุกร์', 'ตั้งเป็นประกาศ');
  await expect(b.locator('.chat-ann')).toContainText('วันศุกร์', { timeout: 10_000 });

  // DING: Ben must acknowledge; Ann sees who did.
  await box.fill('ด่วน ส่งรายงานก่อน 5 โมง');
  await a.getByLabel('DING').check();
  await box.press('Enter');
  const dingBar = b.locator('.ding-bar');
  await expect(dingBar).toContainText('ด่วน ส่งรายงาน', { timeout: 10_000 });
  await dingBar.getByRole('button', { name: 'รับทราบ' }).click();
  await expect(dingBar).toHaveCount(0);
  await choose(a, 'ด่วน ส่งรายงาน', 'สถานะ DING');
  const dlg = a.getByRole('dialog', { name: 'สถานะ DING' });
  await expect(dlg.locator('li', { hasText: 'Ben' })).toContainText('รับทราบ');
  await expect(dlg.locator('li', { hasText: 'Cat' })).toContainText('ยังไม่รับทราบ');
  await dlg.getByRole('button', { name: 'ปิด' }).click();

  // Read status: Ben has read, Cat has not.
  await choose(a, 'ด่วน ส่งรายงาน', 'ใครอ่านแล้ว');
  const reads = a.getByRole('dialog', { name: 'ใครอ่านแล้ว' });
  await expect(reads.locator('section', { hasText: 'อ่านแล้ว (1)' })).toContainText('Ben');
  await expect(reads.locator('section', { hasText: 'ยังไม่อ่าน (1)' })).toContainText('Cat');
  await shot(a, '19-chat-features');
  await reads.getByRole('button', { name: 'ปิด' }).click();

  // Forward into a direct chat (opened from the contacts page).
  await a.goto('/contacts');
  await a.locator('.people li', { hasText: 'Cat' }).getByRole('button', { name: 'แชต' }).click();
  await a.waitForURL(/\/chats\/.+/);
  const direct = new URL(a.url()).pathname;
  await a.goto('/chats/' + group.id);
  await choose(a, 'วันศุกร์', 'ส่งต่อ');
  const fwd = a.getByRole('dialog', { name: 'ส่งต่อข้อความ' });
  await fwd.getByRole('checkbox', { name: 'Cat' }).check();
  await fwd.getByRole('button', { name: /ส่งต่อ \(1\)/ }).click();
  const c = await open(browser, cat, direct);
  await expect(c.locator('.msg', { hasText: 'วันศุกร์' })).toContainText('ส่งต่อจาก', { timeout: 10_000 });

  // Recall: everyone sees it withdrawn.
  await choose(a, 'ด่วน ส่งรายงาน', 'ยกเลิกข้อความ');
  await expect(b.locator('.msg').filter({ hasText: 'ข้อความถูกยกเลิก' })).toHaveCount(1, { timeout: 10_000 });

  // Message search.
  await b.goto('/chats');
  await b.getByLabel('ค้นหาแชต').fill('วันศุกร์');
  await b.getByLabel('ค้นหาแชต').press('Enter');
  await expect(b.locator('.chat-item', { hasText: 'วันศุกร์' })).toHaveCount(1);

  // Group admin removes Cat; Cat loses the group.
  await a.getByRole('button', { name: 'เมนูแชต' }).click();
  await a.getByRole('menuitem', { name: /ข้อมูลกลุ่ม/ }).click();
  await a.getByRole('dialog').locator('li', { hasText: 'Cat' }).getByRole('button', { name: 'นำออก' }).click();
  await c.goto('/chats');
  await expect(c.locator('.chat-item', { hasText: 'ทีม ' + tag })).toHaveCount(0, { timeout: 10_000 });
});
