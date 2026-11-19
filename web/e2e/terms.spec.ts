import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';

// First visit: read and accept the terms and privacy notice, or sign out. The
// full text stays pinned on the announcements page. (Runs only on a server that
// asks for consent; test servers usually run with SCP_TERMS=off.)
const PASSWORD = 'Passw0rd!web';

async function person(request: APIRequestContext, slug: string) {
  const email = `${slug}-${Date.now().toString(36)}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: 'สมศรี ใจดี', platform: 'e2e' } })).json();
  const auth = { Authorization: 'Bearer ' + b.accessToken };
  await request.post('/api/v1/orgs', { headers: auth, data: { name: 'โรงพยาบาลสีชมพู' } });
  return { email, auth };
}

async function signIn(browser: Browser, email: string, phone = false) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 393, height: 850 }, isMobile: true, hasTouch: true } : {});
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  return page;
}

test('accept the terms on the first visit; they stay on the announcements page', async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/server-info')).json();
  test.skip(!info.termsVersion, 'this server does not ask for consent (SCP_TERMS=off)');

  const a = await person(request, 'terms');
  const page = await signIn(browser, a.email, true);
  const dialog = page.getByRole('dialog', { name: 'ข้อกำหนดและความเป็นส่วนตัว' });
  await expect(dialog).toBeVisible();
  const accept = dialog.getByRole('button', { name: 'ยอมรับและเริ่มใช้งาน' });
  await expect(accept).toBeDisabled(); // not before ticking the box
  await expect(dialog).toContainText('ไม่ได้เข้ารหัสแบบ end-to-end');
  if (process.env.SHOTS) {
    await page.waitForTimeout(500); // after the fade-in
    await page.screenshot({ path: `${process.env.SHOTS}/terms-dialog.png` });
  }
  await dialog.getByRole('button', { name: 'อ่านฉบับเต็ม' }).click();
  await expect(dialog).toContainText('พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล');
  await dialog.getByRole('checkbox').check();
  await accept.click();
  await expect(dialog).toHaveCount(0);
  const me = await (await request.get('/api/v1/me', { headers: a.auth })).json();
  expect(me.termsVersion).toBe(info.termsVersion);

  // The full text stays at the top of the announcements page.
  await page.goto('/announcements');
  const card = page.locator('#terms');
  await expect(card).toContainText('ประกาศถาวร');
  await expect(card).toContainText('คุณยอมรับเมื่อ');
  await card.getByRole('button', { name: /ข้อกำหนดการใช้งาน/ }).click();
  await expect(card).toContainText('สิทธิของคุณ');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/terms-card.png`, fullPage: true });
  // Accepted once: not asked again.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'ประกาศ', exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // Someone who does not accept is signed out.
  const b = await person(request, 'noterms');
  const p2 = await signIn(browser, b.email);
  if (process.env.SHOTS) {
    await p2.waitForTimeout(500);
    await p2.screenshot({ path: `${process.env.SHOTS}/terms-dialog-desk.png` });
  }
  await p2.getByRole('button', { name: 'ไม่ยอมรับ และออกจากระบบ' }).click();
  await p2.waitForURL('**/login**');
});
