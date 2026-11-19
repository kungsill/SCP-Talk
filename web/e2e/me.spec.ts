import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';

// ฉัน: edit my profile, change my password, cut off a device I don't recognise.
const PASSWORD = 'Passw0rd!web';
const NEW_PASSWORD = 'NewPass!2569';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string, key: string) {
  const email = `${key}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'android', deviceName: 'มือถือเก่า' } })).json();
  return { email, id: b.user.id as string, token: b.accessToken as string };
}

async function signIn(browser: Browser, email: string, password: string, path = '/me') {
  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + path);
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

test('me: profile, password with live rules, and cutting off another device', async ({ browser, request }) => {
  const ann = await register(request, 'Ann Me', 'ann');
  const ben = await register(request, 'Ben Me', 'ben');
  const org = await (await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + ann.token }, data: { name: 'ฉัน ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: { Authorization: 'Bearer ' + ben.token }, data: { inviteCode: org.inviteCode } });

  const a = await signIn(browser, ann.email, PASSWORD);
  await a.getByRole('button', { name: 'แก้ไขโปรไฟล์' }).click();
  const form = a.getByRole('form', { name: 'แก้ไขโปรไฟล์' });
  await form.getByLabel('ชื่อที่แสดง').fill('Ann Updated');
  await form.getByLabel('ตำแหน่ง').fill('พยาบาลหัวหน้าเวร');
  await form.getByLabel('เบอร์โทรติดต่อ').fill('081-234-5678');
  await form.getByRole('button', { name: 'บันทึกโปรไฟล์' }).click();
  await expect(a.getByRole('status')).toContainText('บันทึกโปรไฟล์แล้ว');
  await expect(a.locator('.me-card h1')).toHaveText('Ann Updated');
  await expect(a.locator('.me-card')).toContainText('081-234-5678');

  // A colleague sees the new title and can phone her.
  const b = await signIn(browser, ben.email, PASSWORD, '/contacts');
  await expect(b.locator('.people li', { hasText: 'Ann Updated' })).toContainText('พยาบาลหัวหน้าเวร');
  await expect(b.getByRole('link', { name: 'โทรศัพท์ 081-234-5678' })).toHaveAttribute('href', 'tel:081-234-5678');

  // The registration session shows as another device; cut it off.
  const other = a.locator('.device-list li', { hasText: 'มือถือเก่า' });
  await expect(other).toContainText('แอป Android');
  await expect(a.locator('.device-list li.current')).toContainText('เครื่องนี้');
  await other.getByRole('button', { name: 'ตัดการเข้าใช้' }).click();
  await expect(other).toHaveCount(0);
  expect((await request.get('/api/v1/me', { headers: { Authorization: 'Bearer ' + ann.token } })).status()).toBe(401);

  // Change the password: the rules tick as she types, and the eye button toggles visibility.
  await a.getByRole('button', { name: 'เปลี่ยนรหัสผ่าน' }).click();
  await a.getByLabel('รหัสผ่านปัจจุบัน').fill(PASSWORD);
  const newInput = a.getByLabel('รหัสผ่านใหม่', { exact: true });
  await newInput.fill('abc');
  await expect(a.locator('.pw-rules li.ok')).toHaveCount(1);
  await newInput.fill(NEW_PASSWORD);
  await expect(a.locator('.pw-rules li.ok')).toHaveCount(5);
  await expect(newInput).toHaveAttribute('type', 'password');
  await a.getByRole('button', { name: 'แสดงรหัสผ่าน' }).nth(1).click();
  await expect(newInput).toHaveAttribute('type', 'text');
  await a.getByLabel('ยืนยันรหัสผ่านใหม่').fill(NEW_PASSWORD);
  await a.getByRole('button', { name: 'บันทึกรหัสผ่านใหม่' }).click();
  await expect(a.getByRole('status')).toContainText('เปลี่ยนรหัสผ่านแล้ว');
  const again = await signIn(browser, ann.email, NEW_PASSWORD);
  await expect(again.locator('.me-card h1')).toHaveText('Ann Updated');
});
