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

async function open(browser: Browser, a: Account, path: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path.split('?')[0] + '*');
  return page;
}
const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
};

test('leave request: submit, return, resubmit, approve; admin template with two steps', async ({ browser, request }) => {
  const admin = await register(request, 'Head');
  const nurse = await register(request, 'Nurse');
  const boss = await register(request, 'Boss');
  const finance = await register(request, 'Finance');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(admin), data: { name: 'อนุมัติ ' + tag } })).json();
  for (const p of [nurse, boss, finance]) await request.post('/api/v1/orgs/join', { headers: auth(p), data: { inviteCode: org.inviteCode } });

  // Nurse files a sick leave, choosing Boss as approver.
  const n = await open(browser, nurse, '/approvals');
  await n.getByRole('link', { name: /ขอลา/ }).click();
  await n.getByLabel('ประเภทการลา').selectOption('ลาป่วย');
  await n.getByLabel('ตั้งแต่วันที่').fill('2026-11-10');
  await n.getByLabel('ถึงวันที่').fill('2026-11-11');
  await n.getByLabel('เหตุผล').fill('ไข้หวัด');
  await n.getByLabel('เพิ่มผู้อนุมัติขั้นที่ 1').selectOption({ label: 'Boss' });
  await shot(n, '20-approval-new');
  await n.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(n.locator('.appr-status', { hasText: 'รออนุมัติ' })).toBeVisible();
  const url = n.url();

  // Boss sees it in "รออนุมัติ" and returns it for a medical certificate.
  const b = await open(browser, boss, '/approvals');
  await expect(b.locator('.appr-boxes .box-count')).toHaveText('1');
  await b.locator('.appr-row', { hasText: 'Nurse' }).click();
  await b.getByLabel('ความเห็น', { exact: true }).fill('ขอใบรับรองแพทย์ด้วย');
  await b.getByRole('button', { name: 'ส่งกลับแก้ไข' }).click();
  await expect(b.locator('.appr-status')).toHaveText('ส่งกลับแก้ไข');

  // Nurse edits and resubmits; Boss approves.
  await n.reload();
  await expect(n.locator('.timeline')).toContainText('ขอใบรับรองแพทย์ด้วย');
  await n.getByRole('button', { name: 'แก้ไขและส่งใหม่' }).click();
  await n.getByLabel('เหตุผล').fill('ไข้หวัด แนบใบรับรองแพทย์');
  await n.getByRole('button', { name: 'ส่งใหม่' }).click();
  await expect(n.locator('.appr-status')).toHaveText('รออนุมัติ');
  await b.goto(url);
  await b.getByRole('button', { name: 'อนุมัติ', exact: true }).click();
  await expect(b.locator('.appr-status')).toHaveText('อนุมัติแล้ว');
  await expect(n.locator('.appr-status')).toHaveText('อนุมัติแล้ว', { timeout: 10_000 }); // realtime
  await expect(n.locator('.bell .badge')).toBeVisible();
  await shot(n, '21-approval-detail');

  // Admin builds a reimbursement template: Boss then Finance.
  const h = await open(browser, admin, '/approvals/templates');
  await h.getByRole('button', { name: '+ แม่แบบใหม่' }).click();
  await h.getByLabel('ชื่อแม่แบบ').fill('เบิกค่าเดินทาง');
  await h.getByLabel('ชื่อช่องที่ 1').fill('จำนวนเงิน');
  await h.getByLabel('ชนิดช่องที่ 1').selectOption('money');
  await h.getByRole('button', { name: '+ เพิ่มขั้นอนุมัติ' }).click();
  await h.getByLabel('ชื่อขั้นที่ 1').fill('หัวหน้า');
  await h.getByLabel('เพิ่มผู้อนุมัติขั้นที่ 1').selectOption({ label: 'Boss' });
  await h.getByRole('button', { name: '+ เพิ่มขั้นอนุมัติ' }).click();
  await h.getByLabel('ชื่อขั้นที่ 2').fill('การเงิน');
  await h.getByLabel('เพิ่มผู้อนุมัติขั้นที่ 2').selectOption({ label: 'Finance' });
  await h.getByRole('button', { name: 'บันทึก' }).click();
  await expect(h.locator('.list .row', { hasText: 'เบิกค่าเดินทาง' })).toContainText('2 ขั้นอนุมัติ');

  // Nurse submits it; it passes Boss, then Finance.
  await n.goto('/approvals');
  await n.getByRole('link', { name: /เบิกค่าเดินทาง/ }).click();
  await expect(n.locator('.appr-chain')).toContainText('Finance');
  await n.getByLabel('จำนวนเงิน').fill('350');
  await n.getByRole('button', { name: 'ส่งคำขอ' }).click();
  await expect(n.locator('dd', { hasText: '350.00 บาท' })).toBeVisible();
  const travel = n.url();
  const f = await open(browser, finance, '/approvals');
  await expect(f.locator('.appr-row')).toHaveCount(0); // not Finance's turn yet
  await b.goto(travel);
  await b.getByRole('button', { name: 'อนุมัติ', exact: true }).click();
  await f.reload();
  await f.locator('.appr-row', { hasText: 'เบิกค่าเดินทาง' }).click();
  await f.getByRole('button', { name: 'ไม่อนุมัติ' }).click();
  await expect(f.getByRole('alert')).toContainText('กรุณาระบุเหตุผล');
  await f.getByLabel('ความเห็น', { exact: true }).fill('ไม่มีใบเสร็จ');
  await f.getByRole('button', { name: 'ไม่อนุมัติ' }).click();
  await expect(f.locator('.appr-status')).toHaveText('ไม่อนุมัติ');

  // Admin overview lists both; an uninvolved colleague cannot open them.
  await h.goto('/approvals?box=all');
  await expect(h.locator('.appr-row')).toHaveCount(2);
  const stranger = await register(request, 'Stranger');
  await request.post('/api/v1/orgs/join', { headers: auth(stranger), data: { inviteCode: org.inviteCode } });
  expect((await request.get('/api/v1/approvals/' + travel.split('/').pop(), { headers: auth(stranger) })).status()).toBe(404);
});
