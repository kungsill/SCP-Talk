import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';

// Profile picture: pick a photo (any shape), it becomes a square picture that
// colleagues see in the directory; remove it to go back to the initial.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string, key: string) {
  const email = `${key}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, id: b.user.id as string, token: b.accessToken as string };
}

async function signIn(browser: Browser, email: string, path: string) {
  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + path);
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}

test('profile picture: upload a wide photo, colleagues see it, remove it', async ({ browser, request }) => {
  const ann = await register(request, 'Ann Photo', 'ann');
  const ben = await register(request, 'Ben Photo', 'ben');
  const org = await (await request.post('/api/v1/orgs', { headers: { Authorization: 'Bearer ' + ann.token }, data: { name: 'รูป ' + tag } })).json();
  await request.post('/api/v1/orgs/join', { headers: { Authorization: 'Bearer ' + ben.token }, data: { inviteCode: org.inviteCode } });

  const a = await signIn(browser, ann.email, '/me');
  // Any picture will do: a wide screenshot of the page itself.
  const photo = await a.screenshot({ clip: { x: 0, y: 0, width: 600, height: 300 } });
  await a.getByLabel('เปลี่ยนรูปโปรไฟล์').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: photo });
  await a.getByRole('button', { name: 'ใช้รูปนี้' }).click();
  await expect(a.getByRole('status')).toContainText('เปลี่ยนรูปโปรไฟล์แล้ว');
  const img = a.locator('.me-card .chat-avatar img');
  await expect(img).toBeVisible();
  // Cropped to a square and shrunk before upload.
  const size = await img.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight]);
  expect(size).toEqual([300, 300]);
  // Changing it again shows the new picture at once (not the browser's cached old one).
  const photo2 = await a.screenshot({ clip: { x: 0, y: 0, width: 200, height: 200 } });
  await a.getByLabel('เปลี่ยนรูปโปรไฟล์').setInputFiles({ name: 'me2.png', mimeType: 'image/png', buffer: photo2 });
  await a.getByRole('button', { name: 'ใช้รูปนี้' }).click();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 10_000 }).toBe(200);
  await expect(a.locator('.user-chip .chat-avatar img, .mtop .chat-avatar img').first()).toBeVisible();

  const b = await signIn(browser, ben.email, '/contacts');
  await expect(b.locator('.people li', { hasText: 'Ann Photo' }).locator('.chat-avatar img')).toBeVisible();

  // Chats show it too: the direct chat in the list and its header, and Ann's
  // messages in a group.
  const auth = (u: { token: string }) => ({ Authorization: 'Bearer ' + u.token });
  const dm = await (await request.post('/api/v1/conversations/direct', { headers: auth(ann), data: { userId: ben.id } })).json();
  const group = await (await request.post('/api/v1/conversations/group', { headers: auth(ann), data: { orgId: org.id, name: 'กลุ่ม ' + tag, memberIds: [ben.id] } })).json();
  await request.post(`/api/v1/conversations/${group.id}/messages`, { headers: auth(ann), data: { clientMsgId: 'g-' + tag, body: 'สวัสดีทีม' } });
  await b.goto('/chats/' + dm.id);
  await expect(b.locator('.chat-item', { hasText: 'Ann Photo' }).locator('.chat-avatar img')).toBeVisible();
  await expect(b.locator('.conv-head .chat-avatar img')).toBeVisible();
  await b.goto('/chats/' + group.id);
  await expect(b.locator('.msg', { hasText: 'สวัสดีทีม' }).locator('.chat-avatar img')).toBeVisible();

  await a.getByRole('button', { name: 'ลบรูป' }).click();
  await expect(a.getByRole('status')).toContainText('ลบรูปโปรไฟล์แล้ว');
  await expect(a.locator('.me-card .chat-avatar img')).toHaveCount(0);
  await expect(a.locator('.me-card .chat-avatar')).toHaveText('A');
  expect((await request.get(`/api/v1/users/${ann.id}/avatar`, { headers: { Authorization: 'Bearer ' + ben.token } })).status()).toBe(404);
});
