import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// The superadmin page: find any account, reset its password with a button
// (the person must change it at once), suspend/enable it, and read the log.
const PASSWORD = 'Passw0rd!web';
const DEV = path.resolve(process.cwd(), '..', '.local', 'webdev'); // Playwright runs from web/
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string) {
  const email = `${name.toLowerCase()}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name + ' ' + tag, platform: 'e2e' } })).json();
  return { email, name: name + ' ' + tag, token: b.accessToken as string };
}

async function signIn(browser: Browser, id: string, pw: string, size: object = { viewport: { width: 1280, height: 800 } }): Promise<Page> {
  const page = await (await browser.newContext(size)).newPage();
  await page.goto('/login');
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(id);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(pw);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  return page;
}

test('superadmin resets, suspends and audits accounts from the web', async ({ browser, request }) => {
  const boss = await register(request, 'Boss');
  const nurse = await register(request, 'Nurse');
  await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + boss.token }, data: { name: 'ระบบ ' + tag } });
  await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + nurse.token }, data: { name: 'ของพยาบาล ' + tag } });
  execFileSync(path.join(DEV, 'scptalk-server.exe'), ['-env', path.join(DEV, '.env'), 'make-superadmin', boss.email]);

  // A normal user sees no admin menu and is refused.
  const n0 = await signIn(browser, nurse.email, PASSWORD);
  await n0.waitForURL('**/chats*');
  await expect(n0.getByRole('link', { name: 'ผู้ดูแลระบบ' })).toHaveCount(0);
  await n0.goto('/admin');
  await expect(n0.getByText('เฉพาะผู้ดูแลระบบ')).toBeVisible();

  const b = await signIn(browser, boss.email, PASSWORD);
  await b.getByRole('link', { name: 'ผู้ดูแลระบบ' }).click();
  await expect(b).toHaveURL(/\/admin$/);
  await b.getByLabel('ค้นหาบัญชี').fill(nurse.name);
  const row = b.locator('ul.people li', { hasText: nurse.name });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('ใช้งาน');

  // Reset: a one-time password shown once; the nurse must change it at login.
  b.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'รีเซ็ตรหัสผ่าน' }).click();
  const temp = (await b.locator('.temp-password').innerText()).trim();
  expect(temp).toMatch(/^[A-Za-z0-9]{10}$/);
  await expect(row).toContainText('รอเปลี่ยนรหัส');
  const n1 = await signIn(browser, nurse.email, temp);
  await expect(n1.getByRole('heading', { name: 'ตั้งรหัสผ่านใหม่' })).toBeVisible();

  // Suspend: the nurse cannot log in; enable again.
  b.once('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'ระงับ' }).click();
  await expect(row).toContainText('ระงับแล้ว');
  const n2 = await signIn(browser, nurse.email, temp);
  await expect(n2.getByRole('alert')).toContainText('ระงับ');
  await row.getByRole('button', { name: 'เปิดใช้' }).click();
  await expect(row).toContainText('ใช้งาน');

  // The log for that account, newest first, with who did it.
  await row.getByRole('button', { name: 'ดูบันทึก' }).click();
  const log = b.locator('ul.audit li');
  await expect(log.first()).toContainText('เปิดใช้บัญชี');
  await expect(log.filter({ hasText: 'ระงับบัญชี' })).toHaveCount(1);
  await expect(log.filter({ hasText: 'รีเซ็ตรหัสผ่าน' }).first()).toContainText(boss.name);

  // On a phone the workbench has the admin tile for the superadmin.
  const p = await signIn(browser, boss.email, PASSWORD, { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });
  await p.getByRole('navigation', { name: 'เมนูหลัก' }).getByRole('link', { name: 'พื้นที่ทำงาน' }).click();
  await expect(p.locator('.tile', { hasText: 'ผู้ดูแลระบบ' })).toBeVisible();
});
