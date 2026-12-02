import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// SCP Office online: a Drive .docx opens in WordSCP (WebAssembly) inside SCP
// Talk, Thai typed there is saved back to Drive as a new version.
// Needs the built apps (tools/build-office.ps1); skipped when the server has none.
const PASSWORD = 'Passw0rd!web';
const tag = Date.now().toString(36);

async function register(request: APIRequestContext, name: string) {
  const email = `${name.toLowerCase()}-${tag}@e2e.local`;
  const b = await (await request.post('/api/v1/auth/register', { data: { email, password: PASSWORD, displayName: name, platform: 'e2e' } })).json();
  return { email, token: b.accessToken as string };
}

/** The XML text inside an OOXML file (docx/xlsx/pptx), read through the zip's central directory. */
function zipText(zip: Buffer, only?: RegExp): string {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a zip');
  let p = zip.readUInt32LE(eocd + 16);
  const count = zip.readUInt16LE(eocd + 10);
  let out = '';
  for (let n = 0; n < count; n++) {
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString();
    p += 46 + nameLen + extraLen + commentLen;
    if (!name.endsWith('.xml') || (only && !only.test(name))) continue;
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    out += (method === 8 ? inflateRawSync(data) : data).toString('utf8');
  }
  return out;
}

async function signIn(page: Page, email: string, next: string) {
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto('/login?next=' + encodeURIComponent(next));
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
}

/** A user with an organization and one Drive file; returns what the tests need. */
async function withFile(request: APIRequestContext, key: string, name: string, fixture: string, mimeType: string) {
  const u = await register(request, key);
  const auth = { Authorization: 'Bearer ' + u.token };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'ออฟฟิศ ' + key + tag } })).json();
  const up = await request.post(`/api/v1/files?orgId=${org.id}&folderId=`, { headers: auth, multipart: { file: { name, mimeType, buffer: readFileSync(fixture) } } });
  expect(up.status(), await up.text()).toBe(201);
  return { ...u, auth, org, file: await up.json() };
}

async function installed(request: APIRequestContext, app: string) {
  const info = await (await request.get('/api/v1/server-info')).json();
  return !!info.officeApps?.includes(app);
}

test('open a Drive .docx in WordSCP, type Thai, save as a new version', async ({ page, request }) => {
  test.setTimeout(240_000);
  const info = await (await request.get('/api/v1/server-info')).json();
  test.skip(!info.officeApps?.includes('word'), 'WordSCP web is not built on this server');

  const ann = await register(request, 'Ann');
  const auth = { Authorization: 'Bearer ' + ann.token };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'ออฟฟิศ ' + tag } })).json();
  const up = await request.post(`/api/v1/files?orgId=${org.id}&folderId=`, {
    headers: auth,
    multipart: { file: { name: 'บันทึกข้อความ.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: readFileSync('e2e/fixtures/memo.docx') } },
  });
  expect(up.status(), await up.text()).toBe(201);
  const file = await up.json();

  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto('/login?next=/drive');
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(ann.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.locator('.drive-row', { hasText: 'บันทึกข้อความ.docx' }).getByRole('link', { name: 'แก้ไขออนไลน์' }).click();
  await page.waitForURL('**/edit/' + file.id + '**');
  await expect(page.locator('.office-title')).toContainText('บันทึกข้อความ.docx');
  await expect(page.getByRole('status')).toContainText('แก้ไขแล้วกด บันทึก', { timeout: 120_000 });

  // The memo is open in the framed app: type into its body and save.
  // The app opens the dropped file a moment after it is ready; on a cold start that can take a few seconds.
  await page.waitForTimeout(6000);
  const box = (await page.locator('iframe').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.62);
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  const typed = 'ทดสอบบันทึกออนไลน์ ' + tag;
  await page.keyboard.type(typed);
  await page.keyboard.press('Control+S');
  await expect(page.getByRole('status')).toContainText('บันทึกเป็นรุ่นใหม่แล้ว', { timeout: 30_000 });

  // Drive keeps both versions; the new one holds the typed Thai text.
  const versions = await (await request.get(`/api/v1/files/${file.id}/versions`, { headers: auth })).json();
  expect(versions.length).toBeGreaterThanOrEqual(1);
  const latest = Buffer.from(await (await request.get(`/api/v1/files/${file.id}`, { headers: auth })).body());
  const xml = zipText(latest, /^word\/document\.xml$/);
  expect(xml).toContain(tag);
  expect(xml).toContain('ทดสอบบันทึกออนไลน์');
  await page.screenshot({ path: test.info().outputPath('office-saved.png') });
});

test('GridSCP: Thai typed into a cell is saved back as a new version (Ctrl+S)', async ({ page, request }) => {
  test.setTimeout(240_000);
  test.skip(!(await installed(request, 'grid')), 'GridSCP web is not built on this server');
  const u = await withFile(request, 'grid', 'งบประมาณ.xlsx', 'e2e/fixtures/budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  await signIn(page, u.email, '/drive');
  await page.locator('.drive-row', { hasText: 'งบประมาณ.xlsx' }).getByRole('link', { name: 'แก้ไขออนไลน์' }).click();
  await expect(page.getByRole('status')).toContainText('แก้ไขแล้วกด บันทึก', { timeout: 120_000 });
  await page.waitForTimeout(2500);
  const box = (await page.locator('iframe').boundingBox())!;
  await page.mouse.click(box.x + 150, box.y + 330); // a cell below the table
  await page.keyboard.type('สรุป' + tag, { delay: 100 }); // a person's typing speed: the first key opens the cell
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+S');
  await expect(page.getByRole('status')).toContainText('บันทึกเป็นรุ่นใหม่แล้ว', { timeout: 30_000 });
  const latest = Buffer.from(await (await request.get(`/api/v1/files/${u.file.id}`, { headers: u.auth })).body());
  expect(zipText(latest)).toContain('สรุป' + tag);
});

test('PdfSCP: a Drive PDF opens through its own bridge and saves as a new version', async ({ page, request }) => {
  test.setTimeout(240_000);
  test.skip(!(await installed(request, 'pdf')), 'PdfSCP web is not built on this server');
  const u = await withFile(request, 'pdf', 'บันทึก.pdf', 'e2e/fixtures/memo.pdf', 'application/pdf');
  await signIn(page, u.email, '/drive');
  await page.locator('.drive-row', { hasText: 'บันทึก.pdf' }).getByRole('link', { name: 'แก้ไขออนไลน์' }).click();
  // PdfSCP's own bridge; comments are signed with the user's name.
  await expect(page.locator('iframe')).toHaveAttribute('src', '/office/pdf/?host=parent&author=pdf');
  await expect(page.getByRole('status')).toContainText('แก้ไขแล้วกด บันทึก', { timeout: 120_000 });
  await page.waitForTimeout(2500);
  const box = (await page.locator('iframe').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('Control+S');
  await expect(page.getByRole('status')).toContainText('บันทึกเป็นรุ่นใหม่แล้ว', { timeout: 30_000 });
  const versions = await (await request.get(`/api/v1/files/${u.file.id}/versions`, { headers: u.auth })).json();
  expect(versions.length).toBeGreaterThanOrEqual(1);
  const latest = Buffer.from(await (await request.get(`/api/v1/files/${u.file.id}`, { headers: u.auth })).body());
  expect(latest.subarray(0, 5).toString()).toBe('%PDF-');
});

test('DeckSCP: a .pptx shows Thai and Ctrl+S stores a new .pptx version', async ({ page, request }) => {
  test.setTimeout(240_000);
  test.skip(!(await installed(request, 'deck')), 'DeckSCP web is not built on this server');
  const u = await withFile(request, 'deck', 'แผนงาน.pptx', 'e2e/fixtures/plan.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  await signIn(page, u.email, '/drive');
  await page.locator('.drive-row', { hasText: 'แผนงาน.pptx' }).getByRole('link', { name: 'แก้ไขออนไลน์' }).click();
  await expect(page.getByRole('status')).toContainText('แก้ไขแล้วกด บันทึก', { timeout: 120_000 });
  await page.waitForTimeout(2500);
  const box = (await page.locator('iframe').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('Control+S');
  await expect(page.getByRole('status')).toContainText('บันทึกเป็นรุ่นใหม่แล้ว', { timeout: 30_000 });
  const latest = Buffer.from(await (await request.get(`/api/v1/files/${u.file.id}`, { headers: u.auth })).body());
  expect(zipText(latest, /^ppt\/slides\//)).toContain('แผนงานไตรมาส 1');
});

test('two people on one file: who else is editing, a warning before saving over, and before leaving unsaved', async ({ browser, request }) => {
  test.setTimeout(300_000);
  test.skip(!(await installed(request, 'word')), 'WordSCP web is not built on this server');
  const ann = await withFile(request, 'Annette', 'ร่วมกัน.docx', 'e2e/fixtures/memo.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const ben = await register(request, 'Benz');
  await request.post('/api/v1/orgs/join', { headers: { Authorization: 'Bearer ' + ben.token }, data: { inviteCode: ann.org.inviteCode } });

  const openEditor = async (email: string) => {
    const page = await (await browser.newContext()).newPage();
    await signIn(page, email, `/edit/${ann.file.id}?org=${ann.org.id}`);
    await expect(page.getByRole('status')).toContainText('แก้ไขแล้วกด บันทึก', { timeout: 120_000 });
    await page.waitForTimeout(6000); // the app opens the file a moment after it is ready
    return page;
  };
  const typeAndSave = async (page: Page, text: string) => {
    const box = (await page.locator('iframe').boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.62);
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type(text);
    await page.keyboard.press('Control+S');
  };

  const a = await openEditor(ann.email);
  const b = await openEditor(ben.email);
  // Ben is told Annette has the file open.
  await expect(b.locator('.office-others')).toContainText('Annette');

  await typeAndSave(a, 'ของแอนเน็ต');
  await expect(a.getByRole('status')).toContainText('บันทึกเป็นรุ่นใหม่แล้ว', { timeout: 30_000 });

  // Ben saves after her: asked first, because his copy is older than the stored version.
  let asked = '';
  b.once('dialog', (d) => {
    asked = d.message();
    void d.accept();
  });
  await typeAndSave(b, 'ของเบนซ์');
  await expect(b.getByRole('status')).toContainText('บันทึกเป็นรุ่นใหม่แล้ว', { timeout: 30_000 });
  expect(asked).toContain('บันทึกรุ่นใหม่');

  // More typing, then Back: unsaved work is not dropped without asking.
  await b.waitForTimeout(1500);
  const box = (await b.locator('iframe').boundingBox())!;
  await b.mouse.click(box.x + box.width / 2, box.y + box.height * 0.62);
  await b.keyboard.type('ยังไม่บันทึก');
  await expect(b.locator('.office-status')).toContainText('ยังไม่ได้บันทึก', { timeout: 10_000 });
  b.once('dialog', (d) => void d.dismiss());
  await b.getByRole('link', { name: 'กลับไปหน้าไฟล์' }).click();
  await expect(b).toHaveURL(/\/edit\//);
  b.once('dialog', (d) => void d.accept());
  await b.getByRole('link', { name: 'กลับไปหน้าไฟล์' }).click();
  await expect(b).toHaveURL(/\/drive/);
});

test('เอกสารใหม่: a blank Word / Excel / PowerPoint file is made in Drive and opens in SCP Office', async ({ page, request }) => {
  test.setTimeout(300_000);
  const info = await (await request.get('/api/v1/server-info')).json();
  test.skip(!['word', 'grid', 'deck'].every((a) => info.officeApps?.includes(a)), 'SCP Office web apps are not built on this server');
  const u = await register(request, 'Newdoc');
  const auth = { Authorization: 'Bearer ' + u.token };
  const org = await (await request.post('/api/v1/orgs', { headers: auth, data: { name: 'เอกสารใหม่ ' + tag } })).json();
  if (info.termsVersion) await request.post('/api/v1/me/terms', { headers: auth, data: { version: info.termsVersion } });
  await signIn(page, u.email, '/docs');
  await page.waitForURL((url) => url.pathname === '/docs');

  const make = async (kind: string, title: string, fileName: string) => {
    await page.goto('/docs');
    await page.getByRole('button', { name: 'เอกสารใหม่' }).click();
    const dlg = page.getByRole('dialog', { name: 'เอกสารใหม่' });
    await dlg.getByText(kind, { exact: true }).click();
    await expect(dlg.getByLabel('เก็บไว้ที่ (เมนูไฟล์)')).toHaveValue('');
    await expect(dlg.getByText('ใครเห็นได้บ้าง')).toHaveCount(0);
    await dlg.getByLabel('ชื่อเอกสาร').fill(title);
    await dlg.getByRole('button', { name: 'สร้างเอกสาร' }).click();
    await page.waitForURL('**/edit/**from=docs**');
    await expect(page.locator('.office-title')).toContainText(fileName);
    await expect(page.getByRole('status')).toContainText('แก้ไขแล้วกด บันทึก', { timeout: 120_000 });
    return new URL(page.url()).pathname.split('/').pop()!;
  };

  // Word: the blank file opens, Thai typed there is saved back to Drive.
  const id = await make('Word', 'บันทึกข้อความ/ใหม่', 'บันทึกข้อความ ใหม่.docx'); // no '/' in a file name
  // On a cold start the app takes a few seconds after "ready" before it takes typing.
  await page.waitForTimeout(10_000);
  const box = (await page.locator('iframe').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.4);
  await page.keyboard.type('เรียน ผู้อำนวยการ ' + tag);
  await page.screenshot({ path: test.info().outputPath('new-word.png') });
  await page.keyboard.press('Control+S');
  await expect(page.getByRole('status')).toContainText('บันทึกเป็นรุ่นใหม่แล้ว', { timeout: 30_000 });
  const saved = Buffer.from(await (await request.get(`/api/v1/files/${id}`, { headers: auth })).body());
  expect(zipText(saved, /^word\/document\.xml$/)).toContain(tag);
  await page.getByRole('link', { name: 'กลับไปหน้าเอกสาร' }).click();
  await page.waitForURL('**/docs');

  await make('Excel', 'งบประมาณ ' + tag, `งบประมาณ ${tag}.xlsx`);
  await make('PowerPoint', 'นำเสนอ ' + tag, `นำเสนอ ${tag}.pptx`);

  // All three are Drive files at the top level, named from the title.
  const list = await (await request.get(`/api/v1/orgs/${org.id}/drive?folder=&q=`, { headers: auth })).json();
  const names = list.files.map((f: { name: string }) => f.name);
  expect(names).toEqual(expect.arrayContaining(['บันทึกข้อความ ใหม่.docx', `งบประมาณ ${tag}.xlsx`, `นำเสนอ ${tag}.pptx`]));
});

test('on a phone, Word / Excel / PowerPoint open in the reading view; แก้ไข switches to the editor', async ({ page, request }) => {
  const word = await withFile(request, 'phone', 'บันทึกข้อความ.docx', 'e2e/fixtures/memo.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const put = async (name: string, fixture: string, mimeType: string) => {
    const up = await request.post(`/api/v1/files?orgId=${word.org.id}&folderId=`, { headers: word.auth, multipart: { file: { name, mimeType, buffer: readFileSync(fixture) } } });
    expect(up.status(), await up.text()).toBe(201);
    return (await up.json()).id as string;
  };
  const sheet = await put('งบประมาณ.xlsx', 'e2e/fixtures/budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const deck = await put('แผนงาน.pptx', 'e2e/fixtures/plan.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  const at = (id: string) => `/edit/${id}?org=${word.org.id}&folder=`;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login?next=' + encodeURIComponent(at(word.file.id)));
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(word.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();

  // Word: the document's text, flowing to the phone's width; no editor loaded.
  const doc = page.getByTestId('office-reader-word');
  await expect(doc).toContainText('บันทึกข้อความ', { timeout: 20_000 });
  await expect(doc).toContainText('ส่วนราชการ');
  expect(await doc.evaluate((el) => el.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await expect(page.locator('.office-stage iframe')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'ดาวน์โหลด' })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone-word.png` });

  // The editor is one tap away (when the server has it).
  const info = await (await request.get('/api/v1/server-info')).json();
  if (info.officeApps?.includes('word')) {
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'แก้ไข' }).click();
    await expect(page.locator('.office-stage iframe')).toHaveCount(1);
    await page.getByRole('button', { name: 'กลับไปโหมดอ่าน' }).click();
    await expect(doc).toContainText('บันทึกข้อความ', { timeout: 20_000 });
  }

  // Excel: a table with column letters and row numbers.
  await page.goto(at(sheet));
  const table = page.getByRole('table', { name: 'budget' });
  await expect(table).toBeVisible({ timeout: 20_000 });
  await expect(table.getByRole('row').nth(1)).toContainText('รายการ');
  await expect(table.getByRole('cell', { name: 'ถุงมือยาง' })).toBeVisible();
  await expect(table.getByRole('cell', { name: '250' })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone-excel.png` });

  // PowerPoint: one card per slide with its text.
  await page.goto(at(deck));
  await expect(page.getByRole('region', { name: 'สไลด์ 2' })).toContainText('แผนงานไตรมาส 1', { timeout: 20_000 });
  await expect(page.getByText('สไลด์ 1 / 2')).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone-slides.png` });
});
