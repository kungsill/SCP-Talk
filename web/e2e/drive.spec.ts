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
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, token: b.accessToken, id: b.user.id, name };
}
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function open(browser: Browser, a: Account, path: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (d) => (d.type() === 'prompt' ? d.accept(promptAnswers.shift() ?? '') : d.accept()));
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/drive*');
  return page;
}
const promptAnswers: string[] = [];
const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const row = (p: Page, text: string) => p.locator('.drive-row', { hasText: text });

test('folders, restricted permissions, versions, share link and trash', async ({ browser, request }) => {
  const head = await register(request, 'Head');
  const ben = await register(request, 'Ben');
  const cat = await register(request, 'Cat');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(head), data: { name: 'ไฟล์ ' + tag } })).json();
  for (const p of [ben, cat]) await request.post('/api/v1/orgs/join', { headers: auth(p), data: { inviteCode: org.inviteCode } });

  // Head creates a folder and uploads into it.
  const h = await open(browser, head, '/drive');
  promptAnswers.push('การเงิน');
  await h.getByRole('button', { name: 'โฟลเดอร์ใหม่' }).click();
  await row(h, 'การเงิน').getByRole('link').click();
  await h.getByLabel('อัปโหลดไฟล์').setInputFiles({ name: 'งบประมาณ.csv', mimeType: 'text/csv', buffer: Buffer.from('v1') });
  await expect(row(h, 'งบประมาณ.csv')).toBeVisible();

  // Restrict: only Ben (viewer).
  await h.goto('/drive');
  await row(h, 'การเงิน').getByRole('button', { name: 'สิทธิ์' }).click();
  const acl = h.getByRole('dialog', { name: /สิทธิ์ของ/ });
  await acl.getByLabel(/จำกัดสิทธิ์/).check();
  await acl.getByLabel('เพิ่มผู้มีสิทธิ์').selectOption({ label: 'Ben' });
  await expect(acl.getByLabel('สิทธิ์ของ Ben')).toHaveValue('viewer');
  await shot(h, '25-drive-acl');
  await acl.getByRole('button', { name: 'บันทึกสิทธิ์' }).click();
  await expect(row(h, 'การเงิน')).toContainText('จำกัดสิทธิ์');

  // Cat cannot see it; Ben sees it read-only.
  const c = await open(browser, cat, '/drive');
  await expect(row(c, 'การเงิน')).toHaveCount(0);
  const b = await open(browser, ben, '/drive');
  await row(b, 'การเงิน').getByRole('link').click();
  await expect(b.getByText('สิทธิ์ของคุณ: ดูอย่างเดียว')).toBeVisible();
  await expect(b.getByRole('button', { name: 'อัปโหลด', exact: true })).toHaveCount(0);
  const dl = b.waitForEvent('download');
  await row(b, 'งบประมาณ.csv').getByRole('button', { name: 'ดาวน์โหลด' }).click();
  expect((await dl).suggestedFilename()).toBe('งบประมาณ.csv');
  await expect(row(b, 'งบประมาณ.csv').getByRole('button', { name: 'ลบ' })).toHaveCount(0);

  // New version, then restore the old one.
  await h.goto('/drive');
  await row(h, 'การเงิน').getByRole('link').click();
  await row(h, 'งบประมาณ.csv').getByRole('button', { name: 'รุ่น' }).click();
  const vd = h.getByRole('dialog', { name: /รุ่นของ/ });
  await vd.getByLabel('อัปโหลดรุ่นใหม่').setInputFiles({ name: 'งบประมาณ.csv', mimeType: 'text/csv', buffer: Buffer.from('v2') });
  await expect(vd.locator('li', { hasText: 'รุ่น 1' })).toBeVisible();
  await vd.locator('li', { hasText: 'รุ่น 1' }).getByRole('button', { name: 'กู้คืน' }).click();
  await expect(vd.locator('li', { hasText: 'รุ่น 2' })).toBeVisible();
  await vd.getByRole('button', { name: 'ปิด' }).click();
  await expect(row(h, 'งบประมาณ.csv')).toContainText('รุ่น 3');

  // Public share link works without signing in, then stops after revoke.
  await row(h, 'งบประมาณ.csv').getByRole('button', { name: 'แชร์ลิงก์' }).click();
  const sd = h.getByRole('dialog', { name: /แชร์/ });
  await sd.getByRole('button', { name: 'สร้างลิงก์' }).click();
  const link = await sd.getByLabel('ลิงก์ที่สร้าง').inputValue();
  const anon = await (await browser.newContext()).request.get(link);
  expect(anon.status()).toBe(200);
  expect(await anon.text()).toBe('v1');
  await sd.getByRole('button', { name: 'ยกเลิก' }).click();
  await expect(sd.getByText('ใช้ไม่ได้แล้ว')).toBeVisible();
  expect((await (await browser.newContext()).request.get(link)).status()).toBe(404);
  await sd.getByRole('button', { name: 'ปิด' }).click();

  // Trash and restore.
  await row(h, 'งบประมาณ.csv').getByRole('button', { name: 'ลบ' }).click();
  await expect(row(h, 'งบประมาณ.csv')).toHaveCount(0);
  await h.getByRole('link', { name: 'ถังขยะ' }).click();
  await row(h, 'งบประมาณ.csv').getByRole('button', { name: 'กู้คืน' }).click();
  await h.goto('/drive');
  await row(h, 'การเงิน').getByRole('link').click();
  await expect(row(h, 'งบประมาณ.csv')).toBeVisible();
  await shot(h, '26-drive');
});
