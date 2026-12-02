import { test, expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import * as Y from 'yjs';
const password = 'Passw0rd!docs';
type Account = { id: string; email: string; token: string };
const headers = (a: Account) => ({ Authorization: 'Bearer ' + a.token });
async function setup(request: APIRequestContext) {
  const accounts: Account[] = [];
  for (const name of ['Ann', 'Ben', 'Cyd']) {
    const email = `docs-${name}-${crypto.randomUUID()}@e2e.local`;
    const response = await request.post('/api/v1/auth/register', {
      data: { email, password, displayName: name, platform: 'e2e' },
    });
    expect(response.status()).toBe(201);
    const result = await response.json();
    accounts.push({ id: result.user.id, email, token: result.accessToken });
  }
  const [ann, ben, cyd] = accounts;
  const org = await (await request.post('/api/v1/orgs', { headers: headers(ann), data: { name: 'Docs test' } })).json();
  for (const a of [ben, cyd])
    expect(
      (await request.post('/api/v1/orgs/join', { headers: headers(a), data: { inviteCode: org.inviteCode } })).ok(),
    ).toBeTruthy();
  return { ann, ben, cyd, org };
}
async function open(browser: Browser, a: Account, path: string) {
  const page = await (await browser.newContext()).newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL('**' + path);
  return page;
}
const field = (page: Page) => page.getByRole('textbox', { name: 'เนื้อหาเอกสาร', exact: true });
async function append(page: Page, text: string) {
  await field(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(text);
}

test('two editors converge, recover a version, comment, export and enforce viewer access', async ({ browser, request }) => {
  const { ann, ben, cyd, org } = await setup(request);
  const { doc } = await (
    await request.post('/api/v1/docs', {
      headers: headers(ann),
      data: { orgId: org.id, title: 'แผนประจำเดือน', visibility: 'private' },
    })
  ).json();
  const p = '/api/v1/docs/' + doc.id;
  expect(
    (
      await request.put(p + '/members', {
        headers: headers(ann),
        data: [
          { userId: ben.id, role: 'editor' },
          { userId: cyd.id, role: 'viewer' },
        ],
      })
    ).ok(),
  ).toBeTruthy();
  const a = await open(browser, ann, '/docs/' + doc.id);
  const b = await open(browser, ben, '/docs/' + doc.id);
  await field(a).fill('แผนเริ่มต้น');
  await expect(field(b)).toContainText('แผนเริ่มต้น');
  await Promise.all([append(a, ' งานจาก Ann'), append(b, ' งานจาก Ben')]);
  for (const page of [a, b]) {
    await expect(field(page)).toContainText('งานจาก Ann');
    await expect(field(page)).toContainText('งานจาก Ben');
  }
  await expect.poll(async () => (await field(a).innerText()) === (await field(b).innerText())).toBe(true);
  for (const q of ['งานจาก Ann', 'งานจาก Ben']) {
    await expect
      .poll(async () =>
        (
          await (
            await request.get('/api/v1/docs?orgId=' + org.id + '&q=' + encodeURIComponent(q), { headers: headers(ann) })
          ).json()
        ).map((d: { id: string }) => d.id),
      )
      .toContain(doc.id);
  }
  await a.getByRole('button', { name: 'ประวัติรุ่น', exact: true }).click();
  await a.getByLabel('ชื่อรุ่น').fill('รุ่นแรก');
  await a.getByRole('button', { name: 'บันทึกรุ่น', exact: true }).click();
  await expect(a.locator('.doc-comment', { hasText: 'รุ่นแรก' })).toBeVisible();
  await append(b, ' หลังบันทึก');
  await expect(field(a)).toContainText('หลังบันทึก');
  await a.locator('.doc-comment', { hasText: 'รุ่นแรก' }).getByRole('button', { name: 'กู้คืนรุ่นนี้' }).click();
  await expect(field(a)).not.toContainText('หลังบันทึก');
  await expect(field(b)).not.toContainText('หลังบันทึก');
  await expect(field(b)).toContainText('งานจาก Ben');
  await b.getByRole('button', { name: 'ความเห็น', exact: true }).click();
  await b.getByLabel('เพิ่มความเห็น').fill('ตรวจข้อมูลแล้ว');
  await b.getByRole('button', { name: 'ส่งความเห็น' }).click();
  await a.getByRole('button', { name: 'ความเห็น', exact: true }).click();
  const comment = a.locator('.doc-comment', { hasText: 'ตรวจข้อมูลแล้ว' });
  await expect(comment).toBeVisible();
  await comment.getByRole('button', { name: 'ปิดเรื่อง', exact: true }).click();
  await expect(comment).toContainText('ปิดเรื่องแล้ว');
  if (process.env.SHOTS) {
    await a.screenshot({ path: process.env.SHOTS + '/docs-desktop.png', fullPage: true });
    await a.setViewportSize({ width: 390, height: 844 });
    await a.screenshot({ path: process.env.SHOTS + '/docs-mobile.png', fullPage: true });
    await a.setViewportSize({ width: 1280, height: 720 });
    await a.emulateMedia({ colorScheme: 'dark' });
    await a.screenshot({ path: process.env.SHOTS + '/docs-dark.png', fullPage: true });
    await a.emulateMedia({ colorScheme: 'light' });
  }
  const downloaded = a.waitForEvent('download');
  await a.getByRole('button', { name: 'ส่งออกข้อความ' }).click();
  expect((await downloaded).suggestedFilename()).toBe('แผนประจำเดือน.txt');
  const c = await open(browser, cyd, '/docs/' + doc.id);
  await expect(field(c)).toHaveAttribute('contenteditable', 'false');
  expect(
    (await request.post(p + '/updates', { headers: headers(cyd), data: { update: 'AAA=', clientId: 'viewer' } })).status(),
  ).toBe(403);
  expect(
    (await request.patch(p, { headers: headers(ben), data: { title: 'ไม่ควรเปลี่ยน', visibility: 'org_edit' } })).status(),
  ).toBe(403);
  expect((await (await request.get(p, { headers: headers(ann) })).json()).doc.title).toBe('แผนประจำเดือน');
  await request.put(p + '/members', { headers: headers(ann), data: [{ userId: cyd.id, role: 'viewer' }] });
  await expect(field(b)).toHaveCount(0, { timeout: 10000 });
  expect((await request.get(p + '/updates', { headers: headers(ben) })).status()).toBe(404);
  await a.context().close();
  await b.context().close();
  await c.context().close();
});

test('Wiki tree inherits space access, rejects cycles and hides removed creators from search', async ({ browser, request }) => {
  const { ann, ben, cyd, org } = await setup(request);
  const space = await (
    await request.post('/api/v1/wiki/spaces', {
      headers: headers(ann),
      data: { orgId: org.id, name: 'คู่มือทีม', visibility: 'private' },
    })
  ).json();
  const sid = space.space.id;
  const sp = '/api/v1/wiki/spaces/' + sid;
  await request.patch(sp, {
    headers: headers(ann),
    data: {
      members: [
        { userId: ben.id, role: 'editor' },
        { userId: cyd.id, role: 'viewer' },
      ],
    },
  });
  const a = await open(browser, ann, '/wiki/' + sid);
  await a.getByLabel('ชื่อหน้า', { exact: true }).fill('บทนำ');
  await a.getByRole('button', { name: 'สร้างหน้า', exact: true }).click();
  await a.waitForURL('**/docs/*');
  const parent = a.url().split('/').pop()!;
  const { doc: child } = await (
    await request.post('/api/v1/docs', {
      headers: headers(ben),
      data: { orgId: org.id, title: 'ขั้นตอนลับ', spaceId: sid, parentId: parent },
    })
  ).json();
  await request.post('/api/v1/docs/' + child.id + '/updates', {
    headers: headers(ben),
    data: { update: Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())).toString('base64'), text: 'needle-secret', clientId: 'test' },
  });
  expect(
    (
      await request.patch('/api/v1/docs/' + parent, { headers: headers(ann), data: { title: 'ห้ามบันทึก', parentId: child.id } })
    ).status(),
  ).toBe(400);
  expect((await (await request.get('/api/v1/docs/' + parent, { headers: headers(ann) })).json()).doc.title).toBe('บทนำ');
  const search = () => request.get('/api/v1/docs?orgId=' + org.id + '&q=needle-secret', { headers: headers(ben) });
  expect((await (await search()).json()).map((d: { id: string }) => d.id)).toContain(child.id);
  await a.goto('/wiki/' + sid);
  await expect(a.locator('.wiki-tree').first()).toContainText('บทนำ');
  await expect(a.locator('.wiki-tree').first()).toContainText('ขั้นตอนลับ');
  await request.patch(sp, { headers: headers(ann), data: { members: [{ userId: cyd.id, role: 'viewer' }] } });
  expect((await request.get('/api/v1/docs/' + child.id, { headers: headers(ben) })).status()).toBe(404);
  expect(await (await search()).json()).toEqual([]);
  expect(
    (
      await request.post('/api/v1/docs', { headers: headers(cyd), data: { orgId: org.id, spaceId: sid, title: 'เขียนไม่ได้' } })
    ).status(),
  ).toBe(403);
  await request.delete(sp, { headers: headers(ann) });
  expect((await request.get('/api/v1/docs/' + parent, { headers: headers(ann) })).status()).toBe(404);
  await a.context().close();
});

test('unsent edits in an open tab merge after a network interruption and survive reload', async ({ browser, request }) => {
  const { ann, ben, org } = await setup(request);
  const { doc } = await (
    await request.post('/api/v1/docs', {
      headers: headers(ann),
      data: { orgId: org.id, title: 'เน็ตขาด', visibility: 'org_edit' },
    })
  ).json();
  const a = await open(browser, ann, '/docs/' + doc.id);
  const b = await open(browser, ben, '/docs/' + doc.id);
  await field(a).fill('เริ่ม ');
  await expect(field(b)).toContainText('เริ่ม');
  await expect(b.getByRole('status')).toHaveText('บันทึกแล้ว');
  await b.context().setOffline(true);
  await append(b, 'แก้ระหว่างเน็ตขาด');
  await expect(b.getByRole('status')).toContainText('ยังไม่บันทึก');
  await append(a, 'แก้จากออนไลน์');
  await b.context().setOffline(false);
  for (const page of [a, b]) {
    await expect(field(page)).toContainText('แก้ระหว่างเน็ตขาด');
    await expect(field(page)).toContainText('แก้จากออนไลน์');
  }
  await expect(b.getByRole('status')).toHaveText('บันทึกแล้ว');
  await b.reload();
  await expect(field(b)).toContainText('แก้ระหว่างเน็ตขาด');
  await expect(field(b)).toContainText('แก้จากออนไลน์');
  await a.context().close();
  await b.context().close();
});

test('new document from the list, rename it in place, find it again', async ({ browser, request }) => {
  const { ann } = await setup(request);
  const a = await open(browser, ann, '/docs');
  await a.getByRole('button', { name: 'เอกสารใหม่' }).click();
  const dlg = a.getByRole('dialog', { name: 'เอกสารใหม่' });
  await dlg.getByLabel('ชื่อเอกสาร').fill('ร่างแผนอบรม');
  await dlg.getByText('เฉพาะคนที่เลือก', { exact: true }).click();
  await expect(dlg.getByRole('radio', { name: /^เฉพาะคนที่เลือก/ })).toBeChecked();
  await dlg.getByRole('button', { name: 'สร้างเอกสาร' }).click();
  await a.waitForURL('**/docs/*');
  const title = a.getByLabel('ชื่อเอกสาร');
  await expect(title).toHaveValue('ร่างแผนอบรม');
  await title.fill('แผนอบรมระบบใหม่');
  await title.press('Enter');
  await expect(a.getByRole('heading', { level: 1 })).toHaveText('แผนอบรมระบบใหม่');
  await a.getByRole('link', { name: 'เอกสารทั้งหมด' }).click();
  const row = a.locator('.doc-row', { hasText: 'แผนอบรมระบบใหม่' });
  await expect(row).toContainText('เฉพาะคนที่เลือก');
  await a.getByLabel('ค้นหาเอกสารและ Wiki ที่ฉันมีสิทธิ์').fill('อบรม');
  await expect(row).toBeVisible();
});

test('writing on a phone: no bottom menu, and the toolbar stays in view down a long document', async ({ browser, request }) => {
  const { ann, org } = await setup(request);
  const { doc } = await (await request.post('/api/v1/docs', { headers: headers(ann), data: { orgId: org.id, title: 'เขียนบนมือถือ' } })).json();
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  await page.goto('/login?next=' + encodeURIComponent(`/docs/${doc.id}`));
  await page.getByLabel('อีเมล').fill(ann.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL(`**/docs/${doc.id}`);
  await field(page).click();
  await expect(page.getByRole('navigation', { name: 'เมนูหลัก' })).toHaveCount(0);
  for (let i = 1; i <= 30; i++) {
    await page.keyboard.insertText('บรรทัดที่ ' + i);
    await page.keyboard.press('Enter');
  }
  const bar = page.getByRole('toolbar', { name: 'จัดรูปแบบเอกสาร' });
  const box = await bar.boundingBox();
  expect(box && box.y >= 0 && box.y < 120).toBe(true);
  await expect(bar.getByRole('button', { name: 'ตัวหนา' })).toBeVisible();
});
