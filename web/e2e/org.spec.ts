import { expect, test, type APIRequestContext } from '@playwright/test';

// HRD runs the organization: departments, a member's title/department/role, removal.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string, key: string) {
  const email = `${key}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, id: b.user.id as string, token: b.accessToken as string };
}

test('organization: departments, edit a member, filter, remove', async ({ browser, request }) => {
  const hrd = await register(request, 'HRD Owner', 'hrd');
  const nurse = await register(request, 'Nurse Nan', 'nurse');
  const clerk = await register(request, 'Clerk Kit', 'clerk');
  const org = await (await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + hrd.token }, data: { name: 'องค์กร ' + tag } })).json();
  for (const u of [nurse, clerk]) await request.post('/api/v1/orgs/join', { headers: { Authorization: 'Bearer ' + u.token }, data: { inviteCode: org.inviteCode } });

  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=/org');
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(hrd.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/org');

  // A department with a unit under it.
  await page.getByRole('tab', { name: 'หน่วยงาน' }).click();
  await page.getByLabel('ชื่อหน่วยงานใหม่').fill('กลุ่มการพยาบาล');
  await page.getByRole('button', { name: 'เพิ่มหน่วยงาน' }).click();
  await expect(page.locator('.dept-tree li', { hasText: 'กลุ่มการพยาบาล' })).toBeVisible();
  await page.getByLabel('ชื่อหน่วยงานใหม่').fill('งานผู้ป่วยใน');
  await page.getByLabel('อยู่ใต้').selectOption({ label: 'กลุ่มการพยาบาล' });
  await page.getByRole('button', { name: 'เพิ่มหน่วยงาน' }).click();
  await expect(page.locator('.dept-tree li', { hasText: 'งานผู้ป่วยใน' })).toBeVisible();

  // Put the nurse in the unit with a title and make her an admin.
  await page.getByRole('tab', { name: 'สมาชิก' }).click();
  await page.getByRole('button', { name: 'แก้ไข Nurse Nan' }).click();
  const dlg = page.getByRole('dialog', { name: 'แก้ไข Nurse Nan' });
  await dlg.getByLabel('ตำแหน่ง').fill('พยาบาลวิชาชีพ');
  await dlg.getByLabel('หน่วยงาน').selectOption({ label: '  งานผู้ป่วยใน' });
  await dlg.getByLabel('บทบาท').selectOption('admin');
  await dlg.getByRole('button', { name: 'บันทึก', exact: true }).click();
  const row = page.locator('ul.people li', { hasText: 'Nurse Nan' });
  await expect(row).toContainText('พยาบาลวิชาชีพ · งานผู้ป่วยใน');
  await expect(row).toContainText('ผู้ดูแล');

  // Filtering by the parent department finds people in its units.
  await page.getByLabel('กรองตามหน่วยงาน').selectOption({ label: 'กลุ่มการพยาบาล' });
  await expect(page.locator('ul.people li')).toHaveCount(1);
  await page.getByLabel('กรองตามหน่วยงาน').selectOption({ label: 'ยังไม่ระบุหน่วยงาน' });
  await expect(page.locator('ul.people li')).toHaveCount(2);

  // Remove the clerk.
  await page.getByRole('button', { name: 'แก้ไข Clerk Kit' }).click();
  await page.getByRole('dialog', { name: 'แก้ไข Clerk Kit' }).getByRole('button', { name: 'นำออกจากองค์กร' }).click();
  await expect(page.getByRole('status')).toContainText('นำ Clerk Kit ออกจากองค์กรแล้ว');
  await expect(page.locator('ul.people li', { hasText: 'Clerk Kit' })).toHaveCount(0);
  const left = await request.get(`/api/v1/orgs/${org.id}`, { headers: { Authorization: 'Bearer ' + clerk.token } });
  expect(left.status()).toBe(404);
});
