import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';

// LINE-style: files with a coloured type card, a link with its preview, an
// announcement on top of a group chat, and files attached to an organization
// announcement.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function reg(request: APIRequestContext, name: string, slug: string) {
  const email = `${slug}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, token: b.accessToken as string, id: b.user.id as string, auth: { Authorization: 'Bearer ' + b.accessToken } };
}

async function signIn(browser: Browser, email: string, next: string) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  await page.goto('/login?next=' + encodeURIComponent(next));
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL((u) => u.pathname === next.split('?')[0]);
  return page;
}

test('files, link previews and announcements in a group chat', async ({ browser, request }) => {
  const a = await reg(request, 'สมศรี ใจดี', 'somsri');
  const b = await reg(request, 'Noo Boomja', 'noo');
  const org = await (await request.post('/api/v1/orgs', { headers: a.auth, data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  await request.post('/api/v1/orgs/join', { headers: b.auth, data: { inviteCode: org.inviteCode } });
  const conv = await (await request.post('/api/v1/conversations/group', { headers: a.auth, data: { orgId: org.id, name: 'รวมใจพี่น้องโรงพยาบาลสีชมพู', memberIds: [b.id] } })).json();
  let n = 0;
  const sendFile = async (name: string, mimeType: string, body: string) => {
    const f = await (await request.post(`/api/v1/files?conversationId=${conv.id}`, { headers: b.auth, multipart: { file: { name, mimeType, buffer: Buffer.from(body) } } })).json();
    await request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: b.auth, data: { type: 'file', fileId: f.id, clientMsgId: tag + 'f' + ++n } });
  };
  await sendFile('19-11-69 ส่ง รพช.สีชมพู.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'PK sheet');
  await sendFile('QR code PromptPay.pdf', 'application/pdf', '%PDF-1.4 x');
  await request.post(`/api/v1/conversations/${conv.id}/messages`, { headers: b.auth, data: { type: 'text', body: 'แบบฟอร์ม https://example.com/', clientMsgId: tag + 'l' } });

  const page = await signIn(browser, a.email, '/chats/' + conv.id);
  const xlsx = page.locator('.file-card', { hasText: '19-11-69 ส่ง รพช.สีชมพู.xlsx' });
  await expect(xlsx).toContainText('Excel');
  const pdf = page.locator('.file-card', { hasText: 'QR code PromptPay.pdf' });
  await expect(pdf).toContainText('PDF');
  await expect(pdf.getByRole('button', { name: /ดาวน์โหลด/ })).toBeVisible(); // PDFs open to read, with a separate download
  // The link preview needs the internet (example.com); without it there is simply no card.
  const preview = page.locator('.link-preview');
  if (await preview.isVisible({ timeout: 12_000 }).catch(() => false)) await expect(preview).toContainText('Example Domain');

  // An announcement written from the + panel shows on top for everyone.
  await page.getByRole('button', { name: 'เพิ่มเติม' }).click();
  await page.getByRole('menuitem', { name: 'ประกาศ' }).click();
  await page.getByLabel('ข้อความประกาศ').fill('คลาสเวทเทรนนิ่งพรุ่งนี้ เลื่อนเป็นวันอังคาร 17.00 น. ที่ฟิตเนส');
  await page.getByRole('dialog', { name: 'ประกาศในแชต' }).getByRole('button', { name: 'ประกาศ', exact: true }).click();
  const banner = page.locator('.chat-ann');
  await expect(banner).toContainText('คลาสเวทเทรนนิ่งพรุ่งนี้');
  const pb = await signIn(browser, b.email, '/chats/' + conv.id);
  await expect(pb.locator('.chat-ann')).toContainText('คลาสเวทเทรนนิ่งพรุ่งนี้', { timeout: 10_000 });
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chat-files-ann.png` });
  await banner.getByRole('button', { name: 'ประกาศในแชต' }).click();
  await banner.getByRole('button', { name: 'ยกเลิกประกาศ' }).click();
  await expect(banner).toHaveCount(0);
});

test('an organization announcement with attached files', async ({ browser, request }) => {
  const hrd = await reg(request, 'งาน HRD', 'hrd');
  const nurse = await reg(request, 'พยาบาล', 'nurse');
  const org = await (await request.post('/api/v1/orgs', { headers: hrd.auth, data: { name: 'โรงพยาบาลสีชมพู' } })).json();
  await request.post('/api/v1/orgs/join', { headers: nurse.auth, data: { inviteCode: org.inviteCode } });

  const page = await signIn(browser, hrd.email, '/announcements');
  await page.getByRole('button', { name: 'ประกาศใหม่' }).click();
  const dlg = page.getByRole('dialog', { name: 'ประกาศใหม่' });
  await dlg.getByLabel('หัวข้อ').fill('ยืนยัน PromptPay ผูกกับเลขประจำตัวประชาชน');
  await dlg.getByLabel('รายละเอียด').fill('เจ้าหน้าที่ที่มีรายชื่อในไฟล์ กรุณายืนยันที่ https://forms.gle/QhL6N3gWLgirYNNH6');
  await dlg.getByLabel('แนบไฟล์ในประกาศ').setInputFiles([
    { name: '19-11-69 ส่ง รพช.สีชมพู.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('PK sheet') },
    { name: 'QR code PromptPay.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 qr') },
  ]);
  await expect(dlg.locator('.ann-attach-list li')).toHaveCount(2);
  // A link from outside, typed without https:// and given a name.
  await dlg.getByRole('button', { name: 'แนบลิงก์' }).click();
  await dlg.getByLabel('ลิงก์', { exact: true }).fill('forms.gle/QhL6N3gWLgirYNNH6');
  await dlg.getByLabel('ชื่อลิงก์').fill('แบบยืนยัน PromptPay');
  await dlg.getByRole('button', { name: 'เพิ่มลิงก์' }).click();
  await expect(dlg.locator('.ann-attach-list li', { hasText: 'แบบยืนยัน PromptPay' })).toContainText('https://forms.gle/QhL6N3gWLgirYNNH6');
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ann-new-files.png` });
  await dlg.getByRole('button', { name: 'ประกาศ', exact: true }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator('.ann-card', { hasText: 'ยืนยัน PromptPay' })).toContainText('ไฟล์แนบ 2 ไฟล์');
  await expect(page.locator('.ann-card', { hasText: 'ยืนยัน PromptPay' })).toContainText('ลิงก์ 1 ลิงก์');

  // The nurse opens it: files to open, the link works.
  const pn = await signIn(browser, nurse.email, '/announcements');
  const popup = pn.getByRole('dialog', { name: /ยืนยัน PromptPay/ });
  if (!(await popup.isVisible({ timeout: 3_000 }).catch(() => false))) await pn.locator('.ann-card', { hasText: 'ยืนยัน PromptPay' }).first().click();
  await expect(popup.locator('.file-card')).toHaveCount(2);
  const card = popup.locator('.ann-links .link-preview');
  await expect(card).toHaveAttribute('href', 'https://forms.gle/QhL6N3gWLgirYNNH6');
  await expect(card).toHaveAttribute('target', '_blank');
  await expect(popup.locator('.file-card').first()).toContainText('Excel');
  await expect(popup.locator('.ann-body').getByRole('link', { name: 'https://forms.gle/QhL6N3gWLgirYNNH6' })).toHaveAttribute('target', '_blank');
  const download = pn.waitForEvent('download');
  await popup.locator('.file-card', { hasText: '.xlsx' }).locator('.file-card-main').click();
  expect((await download).suggestedFilename()).toContain('.xlsx');
  if (process.env.SHOTS) await pn.screenshot({ path: `${process.env.SHOTS}/ann-detail-files.png` });
});
