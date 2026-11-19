import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type Browser, type Page } from '@playwright/test';

// Staff imported from HR log in with their national ID and a temporary
// password, must set their own password first, and HRD can reset them.
const PASSWORD = 'Passw0rd!web';
const TEMP = 'Scp.e2e@2569';
const DEV = path.resolve(process.cwd(), '..', '.local', 'webdev'); // Playwright runs from web/
const PHONE = { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true };

function nationalId(): string {
  let d = '1';
  for (let i = 0; i < 11; i++) d += Math.floor(Math.random() * 10);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (13 - i);
  return d + ((11 - (sum % 11)) % 10);
}

function importStaff(orgId: string, ids: string[]) {
  const rows = ids.map((nationalId, i) => ({ nationalId, prefix: 'นาง', firstName: 'ทดสอบ' + i, lastName: 'นำเข้า', position: 'พยาบาลวิชาชีพ', division: 'กลุ่มงานการพยาบาล', unit: 'งานผู้ป่วยนอก' }));
  execFileSync(path.join(DEV, 'scptalk-server.exe'), ['-env', path.join(DEV, '.env'), 'import-staff', orgId], {
    input: JSON.stringify(rows),
    env: { ...process.env, SCP_STAFF_INITIAL_PASSWORD: TEMP },
  });
}

async function signIn(browser: Browser, id: string, pw: string, size: object = PHONE): Promise<Page> {
  const page = await (await browser.newContext(size)).newPage();
  await page.goto('/login');
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(id);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(pw);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  return page;
}

test('imported staff: national-ID login, forced new password, HRD reset', async ({ browser, request }) => {
  const email = `hrd-${Date.now().toString(36)}@e2e.local`;
  const head = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: 'HRD', platform: 'e2e' } })).json();
  const org = await (await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + head.accessToken }, data: { name: 'นำเข้า ' + Date.now().toString(36) } })).json();
  const id = nationalId();
  importStaff(org.id, [id]);

  // Typed with dashes, as printed on the card.
  const dashed = `${id[0]}-${id.slice(1, 5)}-${id.slice(5, 10)}-${id.slice(10, 12)}-${id[12]}`;
  const p = await signIn(browser, dashed, TEMP);
  await expect(p.getByRole('heading', { name: 'ตั้งรหัสผ่านใหม่' })).toBeVisible();
  await expect(p.getByRole('navigation', { name: 'เมนูหลัก' })).toHaveCount(0);

  await p.getByLabel('รหัสผ่านปัจจุบัน').fill(TEMP);
  await p.getByLabel('รหัสผ่านใหม่', { exact: true }).fill(TEMP);
  await p.getByLabel('ยืนยันรหัสผ่านใหม่').fill(TEMP);
  await p.getByRole('button', { name: 'บันทึกรหัสผ่าน' }).click();
  await expect(p.getByRole('alert')).toContainText('ไม่ซ้ำ');

  await p.getByLabel('รหัสผ่านใหม่', { exact: true }).fill('MyOwn.2569x');
  await p.getByLabel('ยืนยันรหัสผ่านใหม่').fill('MyOwn.2569x');
  await p.getByRole('button', { name: 'บันทึกรหัสผ่าน' }).click();
  await expect(p.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible();
  await p.reload();
  await expect(p.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible();

  // HRD resets the account from the member list.
  const h = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await h.goto('/login?next=/org');
  await h.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(email);
  await h.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await h.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  const row = h.locator('ul.people li', { hasText: 'ทดสอบ0' });
  await expect(row).toContainText('งานผู้ป่วยนอก');
  await expect(h.locator('ul.people li', { hasText: 'HRD' }).getByRole('button', { name: 'รีเซ็ตรหัสผ่าน' })).toHaveCount(0);
  h.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'รีเซ็ตรหัสผ่าน' }).click();
  await expect(h.getByRole('status')).toContainText('รีเซ็ตแล้ว');

  const again = await signIn(browser, id, TEMP);
  await expect(again.getByRole('heading', { name: 'ตั้งรหัสผ่านใหม่' })).toBeVisible();
});
