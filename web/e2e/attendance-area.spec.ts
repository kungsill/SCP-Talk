import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

// HRD draws the clock-in boundary on a map; the clock-in button opens only
// inside it (DingTalk-style). Map tiles may not load in CI: drawing must not
// depend on them.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);
const C = { latitude: 16.797, longitude: 102.1872 };
const mLat = (m: number) => m / 111320;
const mLng = (m: number) => m / (111320 * Math.cos((C.latitude * Math.PI) / 180));

interface Account {
  email: string;
  token: string;
}
async function register(request: APIRequestContext, name: string): Promise<Account> {
  const email = `${name.toLowerCase()}-${tag}-${Math.random().toString(36).slice(2, 6)}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, token: b.accessToken };
}
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function open(browser: Browser, a: Account, path: string, geo?: { latitude: number; longitude: number }): Promise<Page> {
  const ctx = await browser.newContext({ ...(geo ? { geolocation: geo, permissions: ['geolocation'] } : {}), viewport: { width: 1000, height: 900 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**/attendance**');
  return page;
}

test('HRD draws the clock-in boundary on the map', async ({ browser, request }) => {
  const head = await register(request, 'Head');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(head), data: { name: 'ขอบเขต ' + tag } })).json();
  const h = await open(browser, head, '/attendance/admin?tab=settings', C);

  // Circle mode shows labelled fields.
  await h.getByRole('radio', { name: /วงกลม/ }).check();
  await expect(h.getByLabel('ละติจูด')).toBeVisible();
  await expect(h.getByLabel('รัศมี (ม.)')).toBeVisible();

  await h.getByRole('radio', { name: /วาดขอบเขต/ }).check();
  const map = h.locator('.area-map');
  await expect(map).toBeVisible();
  for (const [x, y] of [
    [150, 100],
    [350, 100],
    [350, 280],
    [150, 280],
  ]) {
    await map.click({ position: { x, y } });
  }
  await expect(h.getByTestId('area-size')).toContainText('4 จุด');
  await expect(h.getByTestId('area-size')).not.toContainText(' 0 ตร.ม.');
  await h.getByRole('button', { name: 'บันทึก' }).click();
  await expect(h.locator('.save-bar')).toContainText('บันทึกแล้ว');

  const saved = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth(head) })).json();
  expect(saved.areaMode).toBe('polygon');
  expect(saved.areaPolygon).toHaveLength(4);
  expect(saved.areaMarginM).toBe(20);

  await h.reload();
  await expect(h.getByRole('radio', { name: /วาดขอบเขต/ })).toBeChecked();
  await expect(h.getByTestId('area-size')).toContainText('4 จุด');
});

test('clock-in opens only inside the boundary', async ({ browser, request }) => {
  const head = await register(request, 'Head');
  const nurse = await register(request, 'Nurse');
  const org = await (await request.post('/api/v1/orgs', { headers: auth(head), data: { name: 'เขต ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: auth(nurse), data: { inviteCode: org.inviteCode } });
  const sq = [
    [C.latitude + mLat(50), C.longitude - mLng(50)],
    [C.latitude + mLat(50), C.longitude + mLng(50)],
    [C.latitude - mLat(50), C.longitude + mLng(50)],
    [C.latitude - mLat(50), C.longitude - mLng(50)],
  ];
  const cur = await (await request.get(`/api/v1/orgs/${org.id}/attendance/settings`, { headers: auth(head) })).json();
  const put = await request.put(`/api/v1/orgs/${org.id}/attendance/settings`, {
    headers: auth(head),
    data: { ...cur, workdays: [1, 2, 3, 4, 5, 6, 7], areaMode: 'polygon', areaPolygon: sq, areaMarginM: 20, earlyOutLock: false },
  });
  expect(put.status()).toBe(200);

  const n = await open(browser, nurse, '/attendance', { latitude: C.latitude, longitude: C.longitude + mLng(350) });
  const btn = n.getByRole('button', { name: 'ลงเวลาเข้างาน' });
  await expect(n.getByTestId('area-status')).toContainText('ยังไม่ถึงพื้นที่ลงเวลา');
  await expect(n.locator('.area-map')).toBeVisible();
  // Outside is blocked until HRD explicitly authorizes this member.
  await expect(btn).toBeDisabled();
  await expect(n.getByText('คุณไม่ได้รับสิทธิ์ลงเวลานอกพื้นที่', { exact: false })).toBeVisible();
  const h = await open(browser, head, '/attendance/admin?tab=settings', C);
  const allowed = h.getByRole('group', { name: 'รายชื่อผู้มีสิทธิ์ลงเวลานอกพื้นที่' }).getByRole('checkbox', { name: 'Nurse', exact: true });
  await allowed.check();
  await h.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(h.locator('.save-bar')).toContainText('บันทึกแล้ว');
  await n.reload();
  await expect(btn).toBeEnabled();
  // An authorized member must still explain why; closing records nothing.
  await expect(btn).toHaveClass(/outside/);
  await btn.click();
  const why = n.getByRole('dialog', { name: 'ลงเวลาเข้างานนอกพื้นที่' });
  await expect(why).toBeVisible();
  await n.keyboard.press('Escape');
  await why.locator('..').click({ position: { x: 5, y: 5 } }); // tap outside the dialog
  await expect(why).toHaveCount(0);

  await n.context().setGeolocation(C);
  await expect(n.getByTestId('area-status')).toContainText('อยู่ในพื้นที่ลงเวลา');
  await expect(btn).toBeEnabled();
  await btn.click();
  await expect(n.locator('.clock-today')).toContainText('เข้า');
  await allowed.uncheck();
  await h.getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect(h.locator('.save-bar')).toContainText('บันทึกแล้ว');
  await n.context().setGeolocation({ latitude: C.latitude, longitude: C.longitude + mLng(350) });
  await n.reload();
  await expect(n.getByRole('button', { name: 'ลงเวลาออกงาน' })).toBeDisabled();
});
