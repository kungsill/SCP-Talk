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
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path.split('?')[0] + '*');
  return page;
}
const shot = async (p: Page, name: string) => {
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test('task from a chat message: assign, progress, comment, complete', async ({ browser, request }) => {
  const ann = await register(request, 'Ann');
  const ben = await register(request, 'Ben');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(ann), data: { name: 'งาน ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(ben), data: { inviteCode: org.inviteCode } });
  const dm = await (await request.post('/api/v1/conversations/direct', { headers: auth(ann), data: { userId: ben.id } })).json();
  await request.post(`/api/v1/conversations/${dm.id}/messages`, { headers: auth(ann), data: { clientMsgId: 'm-' + tag, body: 'ช่วยตรวจนับยาเสพติดในตู้ล็อกด้วย' } });

  // Ann turns her message into a task for Ben.
  const a = await open(browser, ann, '/chats/' + dm.id);
  const msg = a.locator('.msg').filter({ has: a.locator('.msg-text', { hasText: 'ตรวจนับยา' }) });
  await msg.getByRole('button', { name: 'ตัวเลือกข้อความ' }).click();
  await a.getByRole('menuitem', { name: 'สร้างงาน' }).click();
  const dlg = a.getByRole('dialog', { name: 'สร้างงานจากข้อความ' });
  await expect(dlg.getByLabel('ชื่องาน')).toHaveValue(/ตรวจนับยา/);
  await dlg.getByLabel('ผู้รับผิดชอบ').selectOption({ label: 'Ben' });
  await dlg.getByLabel('กำหนดส่ง').fill('2030-01-15T16:00');
  await dlg.getByLabel('ความสำคัญ').selectOption('urgent');
  await dlg.getByRole('button', { name: 'สร้างงาน' }).click();
  await expect(a.locator('.msg').last()).toContainText('📋 สร้างงาน');

  // Ben gets notified, opens it from the bell, and works on it.
  const b = await open(browser, ben, '/tasks');
  await expect(b.locator('.task-row', { hasText: 'ตรวจนับยา' })).toContainText('ด่วน');
  await b.locator('.bell > .btn').click();
  await b.locator('.bell-item', { hasText: 'งานใหม่ถึงคุณ' }).click();
  const detail = b.getByRole('dialog', { name: 'รายละเอียดงาน' });
  await expect(detail).toContainText('ช่วยตรวจนับยาเสพติดในตู้ล็อกด้วย');
  await expect(detail.getByRole('link', { name: 'ดูข้อความต้นทางในแชต' })).toBeVisible();
  await expect(detail.getByLabel('ผู้รับผิดชอบ')).toHaveCount(0); // assignee cannot reassign
  await detail.getByRole('button', { name: 'กำลังทำ' }).click();
  await detail.getByLabel('เพิ่มความเห็นงาน').fill('นับแล้ว 2 ตู้ เหลือ 1');
  await detail.getByRole('button', { name: 'ส่ง' }).click();
  await expect(detail.locator('.timeline')).toContainText('นับแล้ว 2 ตู้');
  await shot(b, '24-task-detail');
  await detail.getByRole('button', { name: 'เสร็จแล้ว' }).click();
  await expect(detail.locator('.timeline')).toContainText('เสร็จแล้ว');

  // Ann sees it done under "ที่ฉันสั่ง".
  await a.goto('/tasks?view=created&status=closed');
  await expect(a.locator('.task-row', { hasText: 'ตรวจนับยา' }).locator('.chip')).toHaveText('เสร็จแล้ว');
});

test('task list: grouped by deadline, quick filters, tick done and reopen', async ({ browser, request }) => {
  const kim = await register(request, 'Kim');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(kim), data: { name: 'กลุ่มงาน ' + tag } })).json();
  const hour = 3600e3;
  const mk = (title: string, dueAt: number | null, priority = 'normal') =>
    request.post('/api/v1/tasks', { headers: auth(kim), data: { orgId: org.id, title, assigneeId: kim.id, dueAt, priority } });
  await mk('รายงานค้าง', Date.now() - 30 * hour, 'urgent');
  await mk('งานไม่มีกำหนด', null);
  const p = await open(browser, kim, '/tasks');

  await expect(p.locator('.task-group-title.overdue')).toContainText('เลยกำหนด');
  await expect(p.locator('.task-row', { hasText: 'รายงานค้าง' })).toContainText('เลยกำหนด 1 วัน');
  await expect(p.locator('.task-group-title.none')).toContainText('ไม่มีกำหนดส่ง');

  await p.getByRole('button', { name: /^เลยกำหนด/ }).click();
  await expect(p.locator('.task-row')).toHaveCount(1);
  await p.getByRole('button', { name: /^ทั้งหมด/ }).click();
  await expect(p.locator('.task-row')).toHaveCount(2);

  await p.getByRole('button', { name: 'ทำเครื่องหมายว่าเสร็จ: งานไม่มีกำหนด' }).click();
  await expect(p.locator('.task-row', { hasText: 'งานไม่มีกำหนด' })).toHaveCount(0);
  await p.getByLabel('สถานะงาน').selectOption('closed');
  const row = p.locator('.task-row', { hasText: 'งานไม่มีกำหนด' });
  await expect(row.locator('.chip')).toHaveText('เสร็จแล้ว');
  await row.getByRole('button', { name: 'เปิดงานอีกครั้ง: งานไม่มีกำหนด' }).click();
  await expect(row).toHaveCount(0);
  await p.getByLabel('สถานะงาน').selectOption('open');
  await expect(p.locator('.task-row', { hasText: 'งานไม่มีกำหนด' }).locator('.chip')).toHaveText('ต้องทำ');
});
