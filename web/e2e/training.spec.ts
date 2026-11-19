import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';

// Online training inside the knowledge base, with no second login. Runs on a
// test server wired to e2e/fake-gas.mjs (SCP_TRAINING_URL ...); skipped otherwise.
const password = 'Passw0rd!train';
type Account = { id: string; email: string; token: string };
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const email = `train-${crypto.randomUUID()}@e2e.local`;
  const r = await (await request.post('/api/v1/auth/register', { data: { email, password, displayName: name, platform: 'e2e' } })).json();
  return { id: r.user.id, email, token: r.accessToken };
}

async function open(browser: Browser, a: Account, path: string, phone = false) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 820 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

// National IDs that pass the checksum (made up).
const nid = (d12: string) => {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (13 - i);
  return d12 + ((11 - (sum % 11)) % 10);
};

test('send course evidence and follow progress from the knowledge base', async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/server-info')).json();
  test.skip(!info.training, 'this server is not wired to the training scripts');
  test.setTimeout(120_000);
  const shots = process.env.SHOTS;

  const hrd = await account(request, 'งาน HRD');
  const nurse = await account(request, 'สมศรี ใจดี');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(hrd), data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(nurse), data: { inviteCode: org.inviteCode } });

  // A member on a phone: the card in the knowledge base, then the ID once.
  const p = await open(browser, nurse, '/wiki', true);
  await p.getByRole('link', { name: /อบรมออนไลน์/ }).click();
  await p.waitForURL('**/wiki/training');
  const form = p.locator('form.training-link');
  await expect(p.getByRole('heading', { name: /ยืนยันเลขบัตรประชาชน/ })).toBeVisible();
  await p.getByLabel('เลขบัตรประชาชน 13 หลัก').fill('1234567890123');
  await p.getByRole('button', { name: 'ยืนยัน', exact: true }).click();
  await expect(p.getByRole('alert')).toContainText('ไม่ถูกต้อง');
  if (shots) await p.screenshot({ path: `${shots}/train-link-phone.png` });
  await p.getByLabel('เลขบัตรประชาชน 13 หลัก').fill(nid('310050012345'));
  await p.getByRole('button', { name: 'ยืนยัน', exact: true }).click();
  await expect(form).toHaveCount(0);

  // What is due: three requirements, one is "choose one of two".
  const due = p.getByRole('region', { name: 'หลักสูตรที่ต้องส่ง' });
  await expect(due).toContainText('ต้องส่งอีก 3 หลักสูตร');
  await expect(due).toContainText('พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล (PDPA) สำหรับบุคลากร'); // <br> shown as a space
  await expect(due).toContainText('เลือก 1 เรื่อง:');
  await expect(due).toContainText('ต้องเข้าสู่ระบบ SCB Academy ก่อนเข้าอบรม');
  await expect(p.locator('.training-who')).toContainText('กลุ่มงาน: กลุ่มงานการพยาบาล');
  await expect(p.getByRole('tab', { name: /ภาพรวมองค์กร/ })).toHaveCount(0); // not an admin
  if (shots) await p.screenshot({ path: `${shots}/train-due-phone.png`, fullPage: true });

  // The SCB course asks to sign in to SCB Academy first.
  await due.locator('li', { hasText: 'ความปลอดภัยไซเบอร์' }).getByRole('button', { name: 'คลิกเข้าอบรม' }).click();
  const scb = p.getByRole('dialog', { name: 'คำแนะนำก่อนเข้าเรียน' });
  await expect(scb).toContainText('ต้องเข้าสู่ระบบ SCB Academy ก่อน');
  await scb.getByRole('button', { name: 'ยกเลิก' }).click();

  // Send evidence: PDF only.
  const up = p.getByRole('form', { name: 'ส่งหลักฐานการอบรม' });
  await up.getByRole('combobox').selectOption({ label: 'ความปลอดภัยไซเบอร์ ขั้นพื้นฐาน' });
  await up.getByLabel('ไฟล์หลักฐาน PDF').setInputFiles({ name: 'ใบประกาศ.png', mimeType: 'image/png', buffer: Buffer.from('\x89PNG') });
  await up.getByRole('button', { name: /ยืนยันการอัปโหลดไฟล์/ }).click();
  await expect(up.getByRole('alert')).toContainText('เฉพาะไฟล์ .pdf');
  await up.getByLabel('ไฟล์หลักฐาน PDF').setInputFiles({ name: 'ใบประกาศ-cyber.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% certificate\n') });
  await up.getByRole('button', { name: /ยืนยันการอัปโหลดไฟล์/ }).click();
  await expect(up.getByRole('status')).toContainText('อัปโหลดสำเร็จ');
  await expect(due).toContainText('ต้องส่งอีก 2 หลักสูตร');
  await expect(due).not.toContainText('ต้องเข้าสู่ระบบ SCB Academy'); // sent one SCB course
  if (shots) await p.screenshot({ path: `${shots}/train-upload-phone.png`, fullPage: true });

  // Progress table with details.
  await p.getByRole('tab', { name: /ความคืบหน้า/ }).click();
  const prog = p.getByRole('region', { name: 'ความคืบหน้า' });
  await expect(prog).toContainText('วิชัย รักงาน');
  await prog.locator('tr', { hasText: 'วิชัย รักงาน' }).getByRole('button', { name: 'ดูรายละเอียด' }).click();
  const detail = p.getByRole('dialog', { name: 'ประวัติการอบรม วิชัย รักงาน' });
  await expect(detail).toContainText('หลักสูตรที่ยังค้าง (2)');
  await expect(detail).toContainText('อัปโหลดแล้ว (1)');
  await expect(detail.getByRole('link', { name: 'เปิดดูไฟล์หลักฐาน' })).toHaveAttribute('href', /drive\.google\.com/);
  if (shots) await p.screenshot({ path: `${shots}/train-detail-phone.png` });
  await detail.getByRole('button', { name: 'ปิด' }).click();

  // An admin on a computer: the organization overview.
  await request.post('/api/v1/training/national-id', { headers: auth(hrd), data: { nationalId: nid('110170023070') } });
  const h = await open(browser, hrd, '/wiki/training');
  await h.getByRole('tab', { name: /ภาพรวมองค์กร/ }).click();
  const over = h.getByRole('region', { name: 'ภาพรวมองค์กร' });
  await expect(over.locator('.training-kpis')).toContainText('บุคลากรทั้งหมด');
  await expect(over.locator('.training-kpis')).toContainText('5');
  await over.locator('summary', { hasText: 'งานธุรการ-สารบรรณ' }).click();
  await expect(over.locator('details[open]')).toContainText('ประยุทธ์ ขยัน');
  if (shots) await h.screenshot({ path: `${shots}/train-overview.png`, fullPage: true });
  await over.getByRole('tab', { name: 'ดูตามหลักสูตร' }).click();
  await over.getByLabel('พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล (PDPA) สำหรับบุคลากร').check();
  await expect(over).toContainText('ผ่านครบ 4 คน');
  const download = h.waitForEvent('download');
  await over.getByRole('button', { name: /Export Excel/ }).click();
  expect((await download).suggestedFilename()).toMatch(/^หลักสูตร_.*\.csv$/);
  if (shots) await h.screenshot({ path: `${shots}/train-by-course.png`, fullPage: true });

  // The member cannot fetch the overview, and no national ID reaches the browser.
  expect((await request.get('/api/v1/training/overview?orgId=' + org.id, { headers: auth(nurse) })).status()).toBe(403);
  const overview = await (await request.get('/api/v1/training/overview?orgId=' + org.id, { headers: auth(hrd) })).text();
  expect(overview).not.toContain('1101700230701');
});
