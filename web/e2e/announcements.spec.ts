import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// HRD posts an announcement; staff see it pop up and acknowledge it; HRD sees
// who has and has not.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string) {
  const email = `${name.toLowerCase()}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, name, token: b.accessToken as string };
}

async function open(browser: Browser, email: string, path: string, size: object = { viewport: { width: 1280, height: 800 } }): Promise<Page> {
  const page = await (await browser.newContext(size)).newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  return page;
}

test('announcement: HRD posts, staff get a pop-up and acknowledge, HRD sees who has not', async ({ browser, request }) => {
  const hrd = await register(request, 'HRD');
  const nurse = await register(request, 'Nurse');
  const clerk = await register(request, 'Clerk');
  const org = await (await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + hrd.token }, data: { name: 'ประกาศ ' + tag } })).json();
  for (const u of [nurse, clerk]) await request.post('/api/v1/orgs/join', { headers: { Authorization: 'Bearer ' + u.token }, data: { inviteCode: org.inviteCode } });

  const h = await open(browser, hrd.email, '/announcements');
  await h.getByRole('button', { name: 'ประกาศใหม่' }).click();
  const form = h.getByRole('dialog', { name: 'ประกาศใหม่' });
  await form.getByLabel('หัวข้อ').fill('ปิดลิฟต์ตึก 2 วันเสาร์');
  await form.getByLabel('รายละเอียด').fill('08:00–12:00 กรุณาใช้ลิฟต์ตึก 1 แทน');
  await form.getByLabel('ต้องกดรับทราบ').check();
  await form.getByLabel('ปักหมุดไว้บนสุด').check();
  await form.getByRole('button', { name: 'ประกาศ', exact: true }).click();
  const card = h.locator('.ann-card', { hasText: 'ปิดลิฟต์ตึก 2 วันเสาร์' });
  await expect(card).toContainText('ปักหมุด');
  await expect(card).toContainText('รับทราบ 1/3');

  // The nurse sees it pop up on a phone, reads and acknowledges it.
  const n = await open(browser, nurse.email, '/chats', { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true });
  const pop = n.getByRole('dialog', { name: 'ประกาศ' });
  await expect(pop).toContainText('ปิดลิฟต์ตึก 2 วันเสาร์');
  await expect(pop).toContainText('กรุณาใช้ลิฟต์ตึก 1 แทน');
  await pop.getByRole('button', { name: 'รับทราบ' }).click();
  await expect(pop).toHaveCount(0);
  await n.reload();
  await expect(n.getByRole('navigation', { name: 'เมนูหลัก' })).toBeVisible();
  await expect(n.getByRole('dialog', { name: 'ประกาศ' })).toHaveCount(0);
  await n.getByRole('navigation', { name: 'เมนูหลัก' }).getByRole('link', { name: 'พื้นที่ทำงาน' }).click();
  await n.locator('.tile', { hasText: 'ประกาศ' }).click();
  await expect(n.locator('.ann-card', { hasText: 'ปิดลิฟต์ตึก 2 วันเสาร์' })).toContainText('รับทราบแล้ว');
  await expect(n.getByRole('button', { name: 'ประกาศใหม่' })).toHaveCount(0);

  // HRD: 2 of 3 acknowledged, and the clerk is listed as not yet read.
  await h.reload();
  await expect(card).toContainText('รับทราบ 2/3');
  await card.click();
  const detail = h.getByRole('dialog', { name: 'ปิดลิฟต์ตึก 2 วันเสาร์' });
  const pending = detail.locator('.receipts li').first();
  await expect(pending).toContainText('Clerk');
  await expect(pending).toContainText('ยังไม่อ่าน');
  await detail.getByRole('button', { name: 'เลิกปักหมุด' }).click();
  await expect(card).not.toContainText('ปักหมุด');
});
