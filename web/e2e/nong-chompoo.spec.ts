import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';

// น้องชมพู: an admin turns it on and fills the knowledge base; a member asks
// in their private room and gets an answer with its source. Needs
// e2e/fake-llm.mjs on 127.0.0.1:18091 (a stand-in for Typhoon).
const password = 'Passw0rd!chompoo';
type Account = { id: string; email: string; token: string };
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const email = `ai-${crypto.randomUUID()}@e2e.local`;
  const r = await (await request.post('/api/v1/auth/register', { data: { email, password, displayName: name, platform: 'e2e' } })).json();
  return { id: r.user.id, email, token: r.accessToken };
}

async function open(browser: Browser, a: Account, path: string, phone = false) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 860 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

test('admin fills the knowledge base; a member asks น้องชมพู and gets a sourced answer', async ({ browser, request }) => {
  test.setTimeout(120_000);
  const shots = process.env.SHOTS;
  const llm = await request.get('http://127.0.0.1:18091/v1/models').catch(() => null);
  test.skip(!llm?.ok(), 'start e2e/fake-llm.mjs first');

  const admin = await account(request, 'งาน HRD');
  const nurse = await account(request, 'สมศรี ใจดี');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(admin), data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(nurse), data: { inviteCode: org.inviteCode } });

  // Turn it on from the admin page.
  const h = await open(browser, admin, '/assistant/admin');
  await h.getByRole('button', { name: /เปิดใช้น้องชมพู/ }).click();
  await expect(h.getByRole('tab', { name: /ผู้ให้บริการ AI/ })).toBeVisible();
  await h.getByRole('tab', { name: 'ระบบงานและกลุ่มทดลอง' }).click();
  await h.getByLabel('สมาชิกกลุ่มทดลอง').selectOption([nurse.id]);
  await h.getByRole('button', { name: 'บันทึกกลุ่มทดลอง' }).click();
  await expect(h.getByRole('status')).toContainText('บันทึกแล้ว');
  await h.getByRole('tab', { name: 'ภาพรวมและนโยบาย' }).click();
  await expect(h.getByRole('region', { name: 'นโยบายข้อมูล' })).toContainText('Restricted');
  if (shots) await h.screenshot({ path: `${shots}/ai-admin-overview.png`, fullPage: true });

  // Point Typhoon at the stand-in (the real server uses Ollama on 127.0.0.1:11434).
  const providers = await (await request.get('/api/v1/assistant/providers?orgId=' + org.id, { headers: auth(admin) })).json();
  const t = providers[0];
  await request.put('/api/v1/assistant/providers/' + t.id, {
    headers: auth(admin),
    data: { orgId: org.id, kind: t.kind, name: t.name, baseUrl: 'http://127.0.0.1:18091/v1', model: 'typhoon', keyEnv: '', maxLevel: t.maxLevel, roles: t.roles, priority: t.priority, dailyTokenLimit: 0, enabled: true, note: t.note },
  });
  await h.getByRole('tab', { name: /ผู้ให้บริการ AI/ }).click();
  const typhoon = h.getByRole('article', { name: /Typhoon/ });
  await typhoon.getByRole('button', { name: 'ทดสอบการเชื่อมต่อ' }).click();
  await expect(typhoon.getByRole('status')).toContainText('พร้อมใช้งาน');
  await expect(h.getByRole('article', { name: /Copilot/ }).getByRole('checkbox', { name: 'เปิดใช้' })).toBeDisabled();
  if (shots) await h.screenshot({ path: `${shots}/ai-admin-providers.png`, fullPage: true });

  // Knowledge base: a text file and a Thai PDF (text read in the browser).
  await h.getByRole('tab', { name: /คลังความรู้/ }).click();
  const form = h.getByRole('form', { name: 'เพิ่มเอกสารคลังความรู้' });
  await form.getByLabel('ไฟล์เอกสาร').setInputFiles({ name: 'ระเบียบการลา.txt', mimeType: 'text/plain', buffer: Buffer.from('ระเบียบการลาพักผ่อน ให้ยื่นใบลาล่วงหน้าไม่น้อยกว่า 3 วันทำการ ผ่านหัวหน้างาน') });
  await form.getByLabel('ชื่อเอกสาร').fill('ระเบียบการลา');
  await form.getByLabel('ฉบับที่').fill('2');
  await form.getByRole('button', { name: 'เพิ่มเข้าคลังความรู้' }).click();
  await expect(form.getByRole('status')).toContainText('เพิ่ม "ระเบียบการลา" แล้ว');

  const maker = await browser.newPage();
  await maker.setContent('<p style="font:20px sans-serif">คู่มือเครื่องพิมพ์ หากกระดาษติดให้เปิดฝาด้านหลังแล้วดึงกระดาษออก แจ้งงานสุขภาพดิจิทัล โทร 1234</p>');
  const pdf = await maker.pdf({ format: 'A4' });
  await maker.close();
  await form.getByLabel('ไฟล์เอกสาร').setInputFiles({ name: 'คู่มือเครื่องพิมพ์.pdf', mimeType: 'application/pdf', buffer: pdf });
  await form.getByLabel('หมวด').selectOption('it');
  await form.getByRole('button', { name: 'เพิ่มเข้าคลังความรู้' }).click();
  await expect(form.getByRole('status')).toContainText('เพิ่ม "คู่มือเครื่องพิมพ์" แล้ว');
  const list = h.getByRole('region', { name: 'เอกสารในคลังความรู้' });
  await expect(list).toContainText('ระเบียบการลา');
  await expect(list).toContainText('คู่มือเครื่องพิมพ์');

  // Search test (no AI): the PDF's Thai text was indexed.
  const search = h.getByRole('form', { name: 'ทดลองค้น' });
  await search.getByLabel('คำถามทดลอง').fill('เครื่องพิมพ์กระดาษติด');
  await search.getByRole('button', { name: 'ค้น' }).click();
  await expect(search).toContainText('คู่มือเครื่องพิมพ์');
  if (shots) await h.screenshot({ path: `${shots}/ai-admin-kb.png`, fullPage: true });

  // A member on a phone: the card in the chat list opens their room.
  const n = await open(browser, nurse, '/chats', true);
  await n.getByRole('button', { name: /คุยกับน้องชมพู/ }).click();
  await n.waitForURL('**/chats/*');
  await expect(n.locator('.conv-head')).toContainText('AI');
  await expect(n.getByRole('button', { name: 'โทรเสียง' })).toHaveCount(0);
  await expect(n.locator('.conversation')).toContainText('ผู้ช่วย AI และศูนย์รวมความรู้');
  const modes = await n.getByLabel('โหมด AI').locator('option').allTextContents();
  expect(modes).toEqual(['✨ อัตโนมัติ', '☁️ KKU Cloud', '🔍 ค้นหาเว็บ', '💻 เฉพาะในเครื่อง']); // Dual is for admins by default
  await n.getByRole('textbox', { name: /ข้อความ/ }).fill('ลาพักผ่อนต้องยื่นล่วงหน้ากี่วัน');
  await n.keyboard.press('Enter');
  await expect(n.getByText('📚 แหล่งข้อมูล', { exact: false })).toBeVisible({ timeout: 20_000 });
  await expect(n.locator('.conversation')).toContainText('1. ระเบียบการลา · ฉบับ 2');
  await expect(n.locator('.conversation')).toContainText('ไม่น้อยกว่า 3 วันทำการ');
  // Patient data is refused.
  await n.getByRole('textbox', { name: /ข้อความ/ }).fill('คนไข้ชื่อสมศรี HN 1234567 แพ้ยาอะไร');
  await n.keyboard.press('Enter');
  await expect(n.locator('.conversation')).toContainText('ยังไม่รับข้อมูลระบุตัวบุคคล', { timeout: 20_000 });
  if (shots) await n.screenshot({ path: `${shots}/ai-chat-phone.png` });

  // Statistics count both, without the questions.
  await h.getByRole('tab', { name: /ภาพรวม/ }).click();
  await h.reload();
  await expect(h.getByRole('region', { name: 'สถิติการใช้งาน' })).toContainText('ปฏิเสธตามนโยบาย');
});
