import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// Calls from chat: Ann rings Ben; Ben's screen rings, he answers, they talk,
// Ann hangs up and the chat records the call. Then a declined video call.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string) {
  const email = `${name.toLowerCase()}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, name, id: b.user.id as string, token: b.accessToken as string };
}

async function open(browser: Browser, email: string, path: string, size: object = { viewport: { width: 1280, height: 800 } }): Promise<Page> {
  const page = await (await browser.newContext(size)).newPage();
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

test('call from chat: ring, answer, talk, hang up; declined video call is recorded', async ({ browser, request }) => {
  const ann = await register(request, 'Ann');
  const ben = await register(request, 'Ben');
  const org = await (await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + ann.token }, data: { name: 'โทร ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: { Authorization: 'Bearer ' + ben.token }, data: { inviteCode: org.inviteCode } });
  const conv = await (await request.post('/api/v1/conversations/direct', { headers: { Authorization: 'Bearer ' + ann.token }, data: { userId: ben.id } })).json();

  const a = await open(browser, ann.email, `/chats/${conv.id}`);
  const b = await open(browser, ben.email, '/tasks', { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });

  // Ann presses the phone button; she sees "calling", Ben's phone rings on any page.
  await a.getByRole('button', { name: 'โทรเสียง' }).click();
  await a.waitForURL(/\/call\//);
  await expect(a.locator('.call-top h1')).toHaveText('Ben');
  await expect(a.locator('.call-status')).toHaveText('กำลังโทร…');
  const ring = b.getByRole('dialog', { name: 'สายเรียกเข้า' });
  await expect(ring).toContainText('Ann');
  await expect(ring).toContainText('สายเรียกเข้า');

  // Ben answers: both are connected and the timer runs.
  await ring.getByRole('button', { name: 'รับสาย' }).click();
  await b.waitForURL(/\/call\//);
  await expect(b.locator('.call-top h1')).toHaveText('Ann');
  await expect(a.locator('.call-status')).toHaveText(/^0:0\d$/, { timeout: 20_000 });
  await expect(b.locator('.call-status')).toHaveText(/^0:0\d$/, { timeout: 20_000 });
  await b.getByRole('button', { name: 'ปิดไมค์' }).click();
  await expect(b.getByRole('button', { name: 'เปิดไมค์' })).toBeVisible();

  // Ann hangs up: both go back to the chat, which shows the call record.
  await a.getByRole('button', { name: 'วางสาย' }).click();
  await a.waitForURL(`**/chats/${conv.id}`);
  await expect(b.locator('.call-status')).toHaveText('วางสายแล้ว');
  await b.waitForURL(`**/chats/${conv.id}`);
  await expect(a.locator('.call-record').last()).toContainText(/โทรเสียง · 0:\d\d/);
  await expect(b.locator('.call-record').last()).toContainText(/โทรเสียง · 0:\d\d/);

  // A video call Ben declines: Ann's screen says so; the chat records it.
  await a.getByRole('button', { name: 'วิดีโอคอล' }).click();
  await a.waitForURL(/\/call\//);
  const ring2 = b.getByRole('dialog', { name: 'สายเรียกเข้า' });
  await expect(ring2).toContainText('วิดีโอคอลเข้า');
  await ring2.getByRole('button', { name: 'ปฏิเสธ' }).click();
  await expect(ring2).toHaveCount(0);
  await expect(a.locator('.call-status')).toHaveText('ปลายสายปฏิเสธ');
  await a.waitForURL(`**/chats/${conv.id}`);
  await expect(a.locator('.call-record.missed').last()).toHaveText(/วิดีโอคอล · ปฏิเสธสาย/);
  await b.goto('/chats');
  await expect(b.locator('.chat-item', { hasText: 'Ann' })).toContainText('📞 วิดีโอคอล · ปฏิเสธสาย');
});
