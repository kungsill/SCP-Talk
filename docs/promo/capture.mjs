// Screens for the promo video and posts, from the DEMO server (made-up hospital data only).
//   node capture.mjs            all shots
//   node capture.mjs m-ai d-ann only these
import { chromium, open, SHOTS } from './lib.mjs';

const want = process.argv.slice(2);
const b = await chromium.launch();

async function clean(p) {
  for (let i = 0; i < 3; i++) {
    const close = p.getByRole('dialog').getByRole('button', { name: 'ปิด', exact: true });
    if (await close.first().isVisible().catch(() => false)) { await close.first().click(); await p.waitForTimeout(400); }
  }
  const brief = p.getByRole('button', { name: 'ซ่อนสรุปวันนี้' });
  if (await brief.isVisible().catch(() => false)) { await brief.click(); await p.waitForTimeout(300); }
}

async function shot(name, who, path, phone, act) {
  if (want.length && !want.includes(name)) return;
  try {
    const p = await open(b, who, path, phone);
    await clean(p);
    if (act) await act(p);
    await p.waitForTimeout(900);
    await clean(p);
    await p.screenshot({ path: `${SHOTS}/${name}.png` });
    await p.context().close();
    console.log('ok', name);
  } catch (e) {
    console.log('FAIL', name, e.message.split('\n')[0]);
  }
}

const openChat = (title) => async (p) => {
  await p.getByText(title, { exact: true }).first().click();
  await p.waitForURL('**/chats/*');
  await p.waitForTimeout(1200);
};

// ---- phone (ER nurse, staff view) ----
await shot('m-login', 'er', '/chats', true, async (p) => {
  await p.context().clearCookies();
  await p.goto('http://127.0.0.1:8095/login');
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(1000);
});
await shot('m-chatlist', 'er', '/chats', true);
await shot('m-group', 'er', '/chats', true, openChat('ER อุบัติเหตุฉุกเฉิน'));
await shot('m-sticker', 'er', '/chats', true, async (p) => {
  await openChat('ER อุบัติเหตุฉุกเฉิน')(p);
  await p.getByRole('button', { name: 'สติกเกอร์' }).click();
  await p.waitForTimeout(1500);
});
await shot('m-plus', 'er', '/chats', true, async (p) => {
  await openChat('ER อุบัติเหตุฉุกเฉิน')(p);
  await p.getByRole('button', { name: 'เพิ่มเติม' }).click();
  await p.waitForTimeout(800);
});
await shot('m-ann', 'er', '/announcements', true);
await shot('m-att', 'er', '/attendance', true);
await shot('m-approvals', 'er', '/approvals', true);
await shot('m-meet', 'er', '/meetings', true);
await shot('m-work', 'er', '/work', true);
await shot('m-me', 'er', '/me', true);
await shot('m-wiki', 'er', '/wiki', true);
await shot('m-contacts', 'er', '/contacts', true);
await shot('m-ai', 'er', '/chats', true, async (p) => {
  await p.getByRole('button', { name: /คุยกับน้องชมพู/ }).click();
  await p.waitForURL('**/chats/*');
  await p.waitForTimeout(1000);
  await p.getByLabel('โหมด AI').selectOption({ label: '💻 เฉพาะในเครื่อง' }).catch(() => undefined);
  const box = p.getByRole('textbox', { name: /ข้อความ/ });
  await box.fill('ลาพักผ่อนต้องยื่นล่วงหน้ากี่วันคะ');
  await p.keyboard.press('Enter');
  await p.getByText('📚 แหล่งข้อมูล', { exact: false }).last().waitFor({ timeout: 180_000 });
  await p.waitForTimeout(1500);
});

await shot('m-ai-answer', 'er', '/chats', true, async (p) => {
  await p.getByText('น้องชมพู', { exact: true }).first().click();
  await p.waitForURL('**/chats/*');
  await p.waitForTimeout(1000);
  const n = await p.getByText('📚 แหล่งข้อมูล', { exact: false }).count();
  await p.getByRole('textbox', { name: /ข้อความ/ }).fill('ถ้าเครื่องพิมพ์กระดาษติดต้องทำอย่างไร');
  await p.keyboard.press('Enter');
  await p.waitForFunction((k) => document.body.innerText.split('📚 แหล่งข้อมูล').length - 1 > k, n, { timeout: 180_000 });
  await p.waitForTimeout(1500);
});
await shot('m-notify', 'er', '/notify', true);
await shot('m-chatlist2', 'er', '/chats', true);

// ---- computer (director, management view) ----
await shot('d-login', 'director', '/chats', false, async (p) => {
  await p.context().clearCookies();
  await p.goto('http://127.0.0.1:8095/login');
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(1000);
});
await shot('d-chat', 'director', '/chats', false, openChat('ผู้บริหาร รพ.สีชมพู'));
await shot('d-ann', 'director', '/announcements', false);
await shot('d-approvals', 'director', '/approvals', false);
await shot('d-approval', 'director', '/approvals', false, async (p) => {
  await p.locator('main').getByText(/ลา/).first().click();
  await p.waitForTimeout(1200);
});
await shot('d-tasks', 'director', '/tasks', false);
await shot('d-attadmin', 'director', '/attendance/admin', false);
await shot('d-meet', 'director', '/meetings', false);
await shot('d-wiki', 'director', '/wiki', false);
await shot('d-docs', 'director', '/docs', false);
await shot('d-doc', 'director', '/docs', false, async (p) => {
  await p.locator('main').getByText('แผนพัฒนาคุณภาพ ปี 2570').first().click();
  await p.waitForTimeout(1500);
});
await shot('d-drive', 'director', '/drive', false);
await shot('d-forms', 'director', '/forms', false);
await shot('d-form', 'director', '/forms', false, async (p) => {
  await p.locator('main').getByText('สำรวจความพึงพอใจการใช้ SCP Talk').first().click();
  await p.waitForTimeout(1500);
});
await shot('d-org', 'director', '/org', false);
await shot('d-stats', 'director', '/stats', false);
await shot('d-work', 'director', '/work', false);
await shot('d-notifyadmin', 'director', '/notify/admin', false);
await shot('d-aiadmin', 'director', '/assistant/admin', false);
await shot('d-me', 'director', '/me', false);

await b.close();
