import { expect, test, type APIRequestContext } from '@playwright/test';

// The directory: find a colleague, open their card, call them from it.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string, key: string) {
  const email = `${key}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, id: b.user.id as string, token: b.accessToken as string };
}

test('contacts: search, profile card, chat and call from the directory', async ({ browser, request }) => {
  const ann = await register(request, 'สมศรี ใจดี', 'ann');
  const ben = await register(request, 'วิชัย พยาบาล', 'ben');
  await register(request, 'มาลี การเงิน', 'cat').then(async (cat) => {
    const org = await (await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + ann.token }, data: { name: 'รายชื่อ ' + tag } })).json();
    for (const u of [ben, cat]) await request.post('/api/v1/orgs/join', { headers: { Authorization: 'Bearer ' + u.token }, data: { inviteCode: org.inviteCode } });
  });

  const page = await (await browser.newContext()).newPage();
  await page.goto('/login?next=/contacts');
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(ann.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/contacts');

  await expect(page.locator('.page-sub')).toHaveText('3 คน');
  const me = page.locator('.people li', { hasText: 'สมศรี' });
  await expect(me).toContainText('คุณ');
  await expect(me.getByRole('button', { name: 'แชต' })).toHaveCount(0); // no chatting with yourself

  await page.getByLabel('ค้นหารายชื่อ').fill('พยาบาล');
  await expect(page.locator('.people li')).toHaveCount(1);
  await expect(page.getByText('พบ 1 คน')).toBeVisible();

  await page.getByRole('button', { name: 'ข้อมูลของ วิชัย พยาบาล' }).click();
  const card = page.getByRole('dialog', { name: 'วิชัย พยาบาล' });
  await expect(card).toContainText(`ben-${tag}@e2e.local`);
  await card.getByRole('button', { name: 'โทร', exact: true }).click();
  await page.waitForURL(/\/call\//);
  await expect(page.locator('.call-top h1')).toHaveText('วิชัย พยาบาล');
  await page.getByRole('button', { name: 'วางสาย' }).click();
  await page.waitForURL(/\/chats\//);
  await expect(page.locator('.call-record').last()).toContainText('ยกเลิกการโทร');
});
