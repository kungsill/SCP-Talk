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
  await page.getByLabel('รหัสผ่าน').fill(PASSWORD);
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

  // A file goes through upload and arrives as a download link.
  await a.locator('input[type=file]').setInputFiles({ name: 'รายงาน.txt', mimeType: 'text/plain', buffer: Buffer.from('ข้อมูลทดสอบ') });
  await expect(b.locator('.file-link', { hasText: 'รายงาน.txt' })).toBeVisible({ timeout: 10_000 });
  const download = b.waitForEvent('download');
  await b.locator('.file-link', { hasText: 'รายงาน.txt' }).click();
  expect((await download).suggestedFilename()).toBe('รายงาน.txt');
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
