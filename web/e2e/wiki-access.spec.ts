import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';

// Knowledge base: a space only some departments can read, with a PDF manual
// kept in it; then opened to everyone.
const password = 'Passw0rd!wiki';
type Account = { id: string; email: string; token: string };
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const email = `wiki-${crypto.randomUUID()}@e2e.local`;
  const r = await (await request.post('/api/v1/auth/register', { data: { email, password, displayName: name, platform: 'e2e' } })).json();
  return { id: r.user.id, email, token: r.accessToken };
}

async function open(browser: Browser, a: Account, path: string, phone = false) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 820 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

test('a space for chosen departments keeps a PDF manual only they can open', async ({ browser, request }) => {
  const hrd = await account(request, 'งาน HRD');
  const nurse = await account(request, 'สมศรี ใจดี');
  const clerk = await account(request, 'วิชัย รักงาน');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(hrd), data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  for (const a of [nurse, clerk]) await request.post('/api/v1/orgs/join', { headers: auth(a), data: { inviteCode: org.inviteCode } });
  const dep = async (name: string, parentId?: string) =>
    (await (await request.post(`/api/v1/orgs/${org.id}/departments`, { headers: auth(hrd), data: { name, parentId } })).json()) as { id: string };
  const nursing = await dep('กลุ่มงานการพยาบาล');
  const opd = await dep('งานการพยาบาลผู้ป่วยนอก', nursing.id);
  const office = await dep('งานธุรการ-สารบรรณ');
  await request.patch(`/api/v1/orgs/${org.id}/members/${nurse.id}`, { headers: auth(hrd), data: { departmentId: opd.id } });
  await request.patch(`/api/v1/orgs/${org.id}/members/${clerk.id}`, { headers: auth(hrd), data: { departmentId: office.id } });

  // HRD makes a space for the nursing group (and its sub-departments).
  const h = await open(browser, hrd, '/wiki');
  await h.getByRole('button', { name: 'พื้นที่ใหม่' }).click();
  const dialog = h.getByRole('dialog', { name: 'พื้นที่ใหม่' });
  await dialog.getByLabel('ชื่อพื้นที่').fill('คู่มือการพยาบาล');
  await dialog.getByText('เฉพาะหน่วยงานที่เลือก').click();
  await dialog.getByRole('button', { name: 'สร้างพื้นที่' }).click();
  await expect(dialog.getByRole('alert')).toContainText('เลือกหน่วยงาน'); // none ticked yet
  await dialog.getByRole('group', { name: 'หน่วยงานที่ดูได้' }).getByLabel('กลุ่มงานการพยาบาล').check();
  if (process.env.SHOTS) await h.screenshot({ path: `${process.env.SHOTS}/wiki-new-space.png` });
  await dialog.getByRole('button', { name: 'สร้างพื้นที่' }).click();
  await h.waitForURL('**/wiki/*');
  await expect(h.locator('.space-head')).toContainText('เฉพาะ กลุ่มงานการพยาบาล');

  // ...and keeps the manual there as a PDF.
  // A real 3-page PDF, printed by the browser.
  const maker = await browser.newPage();
  await maker.setContent(
    [1, 2, 3].map((i) => `<section style="height:96vh;display:grid;place-items:center;font:48px sans-serif;${i < 3 ? 'page-break-after:always' : ''}">หน้า ${i}</section>`).join(''),
  );
  const pdf = await maker.pdf({ format: 'A4' });
  await maker.close();
  await h.getByLabel('เพิ่มไฟล์ในพื้นที่').setInputFiles({ name: 'คู่มือการใช้งาน SCP Talk.pdf', mimeType: 'application/pdf', buffer: pdf });
  const files = h.getByRole('region', { name: 'ไฟล์ในพื้นที่' });
  await expect(files).toContainText('คู่มือการใช้งาน SCP Talk.pdf');
  if (process.env.SHOTS) await h.screenshot({ path: `${process.env.SHOTS}/wiki-space-files.png` });
  const sid = h.url().split('/').pop()!;

  // A nurse in a sub-department sees the space and opens the PDF in the browser.
  const n = await open(browser, nurse, '/wiki', true);
  const card = n.locator('.space-card', { hasText: 'คู่มือการพยาบาล' });
  await expect(card).toContainText('1 ไฟล์');
  await expect(card).toContainText('เฉพาะ กลุ่มงานการพยาบาล');
  if (process.env.SHOTS) await n.screenshot({ path: `${process.env.SHOTS}/wiki-list-phone.png` });
  await card.click();
  await expect(n.getByRole('region', { name: 'ไฟล์ในพื้นที่' })).toContainText('คู่มือการใช้งาน SCP Talk.pdf');
  await expect(n.getByLabel('เพิ่มไฟล์ในพื้นที่')).toHaveCount(0); // readers cannot add
  await expect(n.getByRole('button', { name: /ลบไฟล์/ })).toHaveCount(0);
  if (process.env.SHOTS) await n.screenshot({ path: `${process.env.SHOTS}/wiki-space-phone.png` });
  // The PDF opens in the reader: slides you swipe through, or one long page.
  await n.getByRole('button', { name: /คู่มือการใช้งาน SCP Talk\.pdf/ }).first().click();
  const reader = n.getByRole('dialog', { name: 'อ่านไฟล์ คู่มือการใช้งาน SCP Talk.pdf' });
  await expect(reader.locator('.pdfv-count')).toHaveText('1 / 3');
  await expect(reader.getByLabel('หน้า 1')).toBeVisible();
  if (process.env.SHOTS) {
    await n.waitForTimeout(400);
    await n.screenshot({ path: `${process.env.SHOTS}/pdf-slide-phone.png` });
  }
  const track = reader.locator('.pdfv-track');
  await track.evaluate((el) => el.scrollTo({ left: el.clientWidth })); // a swipe to the next page
  await expect(reader.locator('.pdfv-count')).toHaveText('2 / 3');
  await n.keyboard.press('ArrowRight');
  await expect(reader.locator('.pdfv-count')).toHaveText('3 / 3');
  await reader.getByRole('button', { name: 'เลื่อนลง' }).click();
  await expect(reader.locator('.pdfv-count')).toHaveText('3 / 3'); // stays on the page being read
  await expect(reader.locator('canvas.pdfv-page')).toHaveCount(3);
  await reader.getByRole('button', { name: 'สไลด์' }).click();
  await n.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);

  // The clerk is in another department: no space, no file.
  const c = await open(browser, clerk, '/wiki');
  await expect(c.getByRole('heading', { name: 'คลังความรู้' })).toBeVisible();
  await expect(c.locator('.space-card', { hasText: 'คู่มือการพยาบาล' })).toHaveCount(0);
  const space = await (await request.get('/api/v1/wiki/spaces/' + sid, { headers: auth(nurse) })).json();
  const fileId = space.files[0].id;
  expect((await request.get('/api/v1/files/' + fileId, { headers: auth(clerk) })).status()).toBe(404);

  await files.getByRole('button', { name: /คู่มือการใช้งาน SCP Talk\.pdf/ }).first().click();
  const desk = h.getByRole('dialog', { name: 'อ่านไฟล์ คู่มือการใช้งาน SCP Talk.pdf' });
  await expect(desk.locator('.pdfv-count')).toHaveText('1 / 3');
  await desk.getByRole('button', { name: 'หน้าถัดไป' }).click();
  await expect(desk.locator('.pdfv-count')).toHaveText('2 / 3');
  if (process.env.SHOTS) {
    await h.waitForTimeout(500);
    await h.screenshot({ path: `${process.env.SHOTS}/pdf-slide-desk.png` });
  }
  await desk.getByRole('button', { name: 'ปิด' }).click();

  // HRD opens it to everyone; the clerk now sees it.
  await h.getByRole('button', { name: 'จัดการพื้นที่' }).click();
  await h.getByText('ทุกคนดูได้', { exact: true }).click();
  await h.getByRole('button', { name: 'บันทึกชื่อและสิทธิ์การดู' }).click();
  await expect(h.locator('.space-head')).toContainText('ทุกคนดูได้');
  await c.reload();
  await expect(c.locator('.space-card', { hasText: 'คู่มือการพยาบาล' })).toBeVisible();
  expect((await request.get('/api/v1/files/' + fileId, { headers: auth(clerk) })).status()).toBe(200);

  // Removing the file takes it away.
  await h.getByRole('button', { name: 'ลบไฟล์ คู่มือการใช้งาน SCP Talk.pdf' }).click();
  await expect(files).not.toContainText('คู่มือการใช้งาน SCP Talk.pdf');
});
