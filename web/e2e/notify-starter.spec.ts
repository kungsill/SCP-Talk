import { expect, test } from '@playwright/test';

// Adding a website to SCP Notify shows starter code for each way of connecting,
// filled in for that site; the key only ever goes into the settings files.
test('starter code per way of connecting, filled in for the new website', async ({ browser, request }) => {
  const password = 'Passw0rd!starter';
  const email = `${crypto.randomUUID()}@notify.local`;
  const r = await (await request.post('/api/v1/auth/register', { data: { email, password, displayName: 'ผู้ดูแลระบบ', platform: 'e2e' } })).json();
  await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + r.accessToken }, data: { name: 'โรงพยาบาลตัวอย่าง' } });
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await ctx.newPage();
  page.on('dialog', (d) => void d.accept());
  await page.goto('/login?next=' + encodeURIComponent('/notify/admin'));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/notify/admin');

  // A Google Form: the admin pastes the form's edit link.
  const formId = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdEF';
  await page.getByLabel('ชื่อเว็บไซต์', { exact: true }).fill('แบบฟอร์มลาพักผ่อน');
  await page.getByLabel('ลิงก์เว็บไซต์', { exact: true }).fill(`https://docs.google.com/forms/d/${formId}/edit`);
  await page.getByRole('button', { name: 'สร้างช่องทางแจ้งเตือน' }).click();
  const token = await page.getByLabel('กุญแจเชื่อมต่อ SCP Notify').inputValue();
  expect(token).toMatch(/^scpn_/);

  const starter = page.getByRole('region', { name: 'โค้ดเชื่อมต่อ แบบฟอร์มลาพักผ่อน' });
  const exact = (name: string) => new RegExp('^' + name.replaceAll('.', '\\.') + '$');
  const fileIn = (region: typeof starter, name: string) => region.locator('details.starter-file').filter({ has: page.locator('summary strong', { hasText: exact(name) }) });
  await expect(starter.getByRole('tab', { name: 'Google Forms' })).toHaveAttribute('aria-selected', 'true'); // Apps Script was chosen
  const code = fileIn(starter, 'Code.gs');
  await expect(code.locator('pre')).toContainText(`const SCP_FORM_ID = '${formId}';`); // filled in from the link
  await expect(code.locator('pre')).toContainText('สวัสดีครับ คุณ');
  await expect(code.locator('pre')).not.toContainText(token); // no key in code
  const props = fileIn(starter, 'Script Properties.txt');
  await props.locator('summary').click();
  await expect(props.locator('pre')).toContainText('SCP_NOTIFY_URL = http');
  await expect(props.locator('pre')).toContainText(`SCP_NOTIFY_TOKEN = ${token}`);
  await page.waitForTimeout(300);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/notify-starter-forms.png`, fullPage: true });

  // Every tab has its files; the key is only in the settings file.
  const expected: Record<string, string[]> = {
    'Apps Script ให้พนักงานเชื่อมเอง': ['SelfService.gs', 'Connect.html', 'Script Properties.txt'],
    PHP: ['.env', 'schema.sql', 'SCPNotify.php', 'integration.php', 'routes.example.php'],
    'Node.js': ['.env', 'client.mjs', 'message.mjs', 'service.mjs', 'admin-demo.mjs', 'usage.mjs'],
    ทดสอบด้วยคำสั่ง: ['test-scp-notify.ps1'],
  };
  for (const [tab, files] of Object.entries(expected)) {
    await starter.getByRole('tab', { name: tab }).click();
    for (const f of files) await expect(fileIn(starter, f)).toHaveCount(1);
    for (const d of await starter.locator('details.starter-file').all()) {
      const text = await d.locator('pre').textContent();
      const settings = (await d.getAttribute('class'))?.includes('settings');
      expect(text!.includes(token), `${tab}: key only in settings`).toBe(!!settings);
    }
  }
  await starter.getByRole('tab', { name: 'Node.js' }).click();
  const service = fileIn(starter, 'service.mjs');
  await service.locator('summary').click();
  await expect(service.locator('pre')).toContainText("from './client.mjs'"); // one folder, not the repo layout
  await expect(service.locator('pre')).toContainText("from './message.mjs'");
  await starter.getByRole('tab', { name: 'PHP' }).click();
  const routes = fileIn(starter, 'routes.example.php');
  await routes.locator('summary').click();
  await expect(routes.locator('pre')).toContainText('https://docs.google.com/'); // the site's own domain
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/notify-starter-php.png`, fullPage: true });

  // Later, from the site's card: the same code without the key.
  await page.getByRole('button', { name: 'คัดลอกแล้ว ซ่อนกุญแจ' }).click();
  const card = page.locator('.notify-app-card', { hasText: 'แบบฟอร์มลาพักผ่อน' });
  await card.getByRole('button', { name: 'โค้ดเชื่อมต่อ' }).click();
  const later = card.getByRole('region', { name: 'โค้ดเชื่อมต่อ แบบฟอร์มลาพักผ่อน' });
  const laterProps = fileIn(later, 'Script Properties.txt');
  await laterProps.locator('summary').click();
  await expect(laterProps.locator('pre')).toContainText('กุญแจที่คัดลอกไว้');
  await expect(later).not.toContainText(token);
  await ctx.close();
});
