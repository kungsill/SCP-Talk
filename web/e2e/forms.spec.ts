import { expect, test, type APIRequestContext, type Browser } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { SurveyInput } from '../src/lib/forms';

const password = 'Passw0rd!forms';
type Account = { id: string; email: string; token: string };
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });
async function setup(request: APIRequestContext) {
  const accounts: Account[] = [];
  for (const name of ['Ann', 'Ben', 'Cyd', 'Outsider']) {
    const email = `form-${name}-${crypto.randomUUID()}@e2e.local`;
    const response = await request.post('/api/v1/auth/register', {
      data: { email, password, displayName: name, platform: 'e2e' },
    });
    expect(response.status()).toBe(201);
    const result = await response.json();
    accounts.push({ id: result.user.id, email, token: result.accessToken });
  }
  const [ann, ben, cyd, outsider] = accounts;
  const org = await (await request.post('/api/v1/orgs', { headers: auth(ann), data: { name: 'ทีมแบบฟอร์ม' } })).json();
  for (const a of [ben, cyd])
    expect(
      (await request.post('/api/v1/orgs/join', { headers: auth(a), data: { inviteCode: org.inviteCode } })).ok(),
    ).toBeTruthy();
  return { ann, ben, cyd, outsider, org };
}
async function open(browser: Browser, a: Account, path: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/login?next=' + encodeURIComponent(path));
  await page.getByLabel('อีเมล').fill(a.email);
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ', exact: true }).click();
  await page.waitForURL('**' + path);
  return page;
}
function definition(patch: Partial<SurveyInput> = {}): SurveyInput {
  const data = {
    title: 'สำรวจทีม',
    description: 'ทดสอบภายใน',
    fields: [{ key: 'unit', label: 'หน่วยงาน', type: 'text', required: true }],
    status: 'open',
    audience: 'org',
    allowMultiple: false,
    members: [],
    ...patch,
  };
  return {
    title: data.title,
    description: data.description,
    fields: data.fields,
    status: data.status,
    audience: data.audience,
    allowMultiple: data.allowMultiple,
    members: data.members,
  };
}

test('build, open, respond, protect results, export safe CSV and close a form', async ({ browser, request }) => {
  const { ann, ben, cyd, outsider, org } = await setup(request);
  const a = await open(browser, ann, '/forms/new');
  await a.getByLabel('ชื่อฟอร์ม', { exact: true }).fill('สำรวจเวร');
  await a.getByLabel('คำอธิบาย', { exact: true }).fill('ข้อมูลสำหรับจัดเวร');
  await a.getByLabel('คำถามที่ 1', { exact: true }).fill('หน่วยงาน');
  await a.getByRole('button', { name: 'เพิ่มคำถาม', exact: true }).click();
  await a.getByLabel('คำถามที่ 2', { exact: true }).fill('อุณหภูมิ');
  await a.getByRole('combobox', { name: 'ชนิดคำถามที่ 2', exact: true }).selectOption('number');
  await a.getByRole('button', { name: 'เพิ่มคำถาม', exact: true }).click();
  await a.getByLabel('คำถามที่ 3', { exact: true }).fill('เวร');
  await a.getByRole('combobox', { name: 'ชนิดคำถามที่ 3', exact: true }).selectOption('select');
  await a.getByLabel('ตัวเลือกคำถามที่ 3 (บรรทัดละข้อ)').fill('เช้า\nบ่าย\nดึก');
  await a.getByLabel('สิทธิ์ฟอร์ม Cyd', { exact: true }).selectOption('analyst');
  await a.getByRole('button', { name: 'บันทึกฟอร์ม', exact: true }).click();
  await a.waitForURL(/\/forms\/[a-f0-9-]+$/);
  const id = a.url().split('/').pop()!;
  const path = '/api/v1/forms/' + id;
  expect((await request.get(path, { headers: auth(ben) })).status()).toBe(404);
  await a.getByRole('button', { name: 'เปิดรับคำตอบ', exact: true }).click();
  await expect(a.locator('.form-status')).toHaveText('เปิดรับคำตอบ');
  const b = await open(browser, ben, '/forms/' + id);
  await b.getByLabel('หน่วยงาน *', { exact: true }).fill('=1+1');
  await b.getByLabel('อุณหภูมิ *', { exact: true }).fill('-2.5');
  await b.getByRole('combobox', { name: 'เวร *', exact: true }).selectOption('เช้า');
  await b.getByRole('button', { name: 'ส่งคำตอบ', exact: true }).click();
  await expect(b.getByRole('status')).toContainText('บันทึกคำตอบแล้ว');
  await expect(b.locator('.form-receipt')).toContainText('=1+1');
  await expect(b.getByRole('button', { name: 'ส่งคำตอบ', exact: true })).toHaveCount(0);
  expect((await request.get(path + '/responses', { headers: auth(ben) })).status()).toBe(403);
  expect((await request.get(path + '/responses?format=csv', { headers: auth(ben) })).status()).toBe(403);
  expect((await request.get(path, { headers: auth(outsider) })).status()).toBe(404);
  const c = await open(browser, cyd, '/forms/' + id);
  await expect(c.getByRole('link', { name: 'แก้ไขฟอร์ม', exact: true })).toHaveCount(0);
  await c.getByRole('button', { name: 'ดูตารางคำตอบ', exact: true }).click();
  await expect(c.locator('tbody')).toContainText('Ben');
  await expect(c.locator('tbody')).toContainText('-2.5');
  const download = c.waitForEvent('download');
  await c.getByRole('button', { name: 'ส่งออก CSV', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('สำรวจเวร.csv');
  const csv = await readFile((await file.path())!, 'utf8');
  expect(csv.startsWith('\uFEFF')).toBeTruthy();
  expect(csv).toContain("'=1+1");
  expect(csv).toContain('หน่วยงาน');
  expect(csv).toContain('เช้า');
  if (process.env.SHOTS) {
    await c.screenshot({ path: process.env.SHOTS + '/forms-results-desktop.png', fullPage: true });
    await b.setViewportSize({ width: 390, height: 844 });
    await b.screenshot({ path: process.env.SHOTS + '/forms-receipt-mobile.png', fullPage: true });
  }
  const current = await (await request.get(path, { headers: auth(ann) })).json();
  const original = definition({ ...current.form, members: current.members });
  expect((await request.put(path, { headers: auth(cyd), data: original })).status()).toBe(403);
  expect(
    (
      await request.put(path, {
        headers: auth(ann),
        data: { ...original, title: 'ต้องไม่เปลี่ยน', fields: [{ ...original.fields[0], label: 'เปลี่ยนย้อนหลัง' }] },
      })
    ).status(),
  ).toBe(409);
  expect((await (await request.get(path, { headers: auth(ann) })).json()).form.title).toBe('สำรวจเวร');
  await a.getByRole('link', { name: 'แก้ไขฟอร์ม', exact: true }).click();
  await expect(a.getByLabel('คำถามที่ 1', { exact: true })).toBeDisabled();
  await a.goto('/forms/' + id);
  await a.getByRole('button', { name: 'ปิดรับคำตอบ', exact: true }).click();
  await expect(a.locator('.form-status')).toHaveText('ปิดรับคำตอบ');
  expect(
    (
      await request.post(path + '/responses', { headers: auth(ben), data: { clientId: crypto.randomUUID(), answers: {} } })
    ).status(),
  ).toBe(409);
  expect(
    (
      await request.post('/api/v1/forms', {
        headers: auth(ann),
        data: { orgId: org.id, ...definition(), members: [{ userId: outsider.id, role: 'analyst' }] },
      })
    ).status(),
  ).toBe(400);
  await a.context().close();
  await b.context().close();
  await c.context().close();
});

test('selected respondents are checked on every request, without exposing other answers', async ({ request }) => {
  const { ann, ben, cyd, org } = await setup(request);
  const input = definition({ audience: 'selected', members: [{ userId: ben.id, role: 'respondent' }] });
  const created = await request.post('/api/v1/forms', { headers: auth(ann), data: { orgId: org.id, ...input } });
  expect(created.status()).toBe(201);
  const { form } = await created.json();
  const path = '/api/v1/forms/' + form.id;
  expect((await request.get(path, { headers: auth(cyd) })).status()).toBe(404);
  expect(
    (await (await request.get('/api/v1/forms?orgId=' + org.id, { headers: auth(cyd) })).json()).map((f: { id: string }) => f.id),
  ).not.toContain(form.id);
  expect(
    (
      await request.post(path + '/responses', {
        headers: auth(ben),
        data: { clientId: crypto.randomUUID(), answers: { unit: 'ห้องตรวจ' } },
      })
    ).status(),
  ).toBe(201);
  const mine = await (await request.get(path + '/responses?mine=1', { headers: auth(ben) })).json();
  expect(mine.total).toBe(1);
  expect(mine.responses[0].userId).toBe(ben.id);
  await request.put(path, { headers: auth(ann), data: { ...input, members: [{ userId: cyd.id, role: 'analyst' }] } });
  expect((await request.get(path, { headers: auth(ben) })).status()).toBe(404);
  expect((await request.get(path + '/responses?mine=1', { headers: auth(ben) })).status()).toBe(404);
  expect(
    (
      await request.post(path + '/responses', {
        headers: auth(ben),
        data: { clientId: crypto.randomUUID(), answers: { unit: 'ตอบใหม่' } },
      })
    ).status(),
  ).toBe(404);
  expect((await (await request.get(path + '/responses', { headers: auth(cyd) })).json()).total).toBe(1);
});

test('concurrent submissions, idempotent retries, pagination, validation and complete CSV export', async ({ request }) => {
  const { ann, ben, org } = await setup(request);
  const input = definition();
  const { form } = await (await request.post('/api/v1/forms', { headers: auth(ann), data: { orgId: org.id, ...input } })).json();
  const path = '/api/v1/forms/' + form.id;
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const responses = await Promise.all(
    ids.map((clientId) =>
      request.post(path + '/responses', { headers: auth(ben), data: { clientId, answers: { unit: 'คำตอบ' } } }),
    ),
  );
  expect(responses.map((r) => r.status()).sort()).toEqual([201, 409]);
  const accepted = responses.findIndex((r) => r.status() === 201);
  const saved = await responses[accepted].json();
  await request.put(path, { headers: auth(ann), data: { ...input, status: 'closed' } });
  const retry = await request.post(path + '/responses', {
    headers: auth(ben),
    data: { clientId: ids[accepted], answers: { unit: 'ไม่เขียนทับ' } },
  });
  expect(retry.status()).toBe(200);
  expect((await retry.json()).id).toBe(saved.id);
  expect((await (await request.get(path + '/responses', { headers: auth(ann) })).json()).total).toBe(1);
  const multiple = definition({ allowMultiple: true });
  const { form: multi } = await (
    await request.post('/api/v1/forms', { headers: auth(ann), data: { orgId: org.id, ...multiple } })
  ).json();
  const target = '/api/v1/forms/' + multi.id;
  const clientId = crypto.randomUUID();
  const pair = await Promise.all(
    [1, 2].map(() => request.post(target + '/responses', { headers: auth(ben), data: { clientId, answers: { unit: 'เดิม' } } })),
  );
  expect(pair.map((r) => r.status()).sort()).toEqual([200, 201]);
  for (const answers of [{}, { unit: 'x', unknown: 'y' }])
    expect(
      (
        await request.post(target + '/responses', { headers: auth(ben), data: { clientId: crypto.randomUUID(), answers } })
      ).status(),
    ).toBe(400);
  for (let i = 0; i < 100; i++)
    expect(
      (
        await request.post(target + '/responses', {
          headers: auth(ben),
          data: { clientId: crypto.randomUUID(), answers: { unit: 'ชุด ' + i } },
        })
      ).status(),
    ).toBe(201);
  const first = await (await request.get(target + '/responses', { headers: auth(ann) })).json();
  const second = await (await request.get(target + '/responses?page=2', { headers: auth(ann) })).json();
  expect(first.total).toBe(101);
  expect(first.responses).toHaveLength(100);
  expect(second.responses).toHaveLength(1);
  const csv = await (await request.get(target + '/responses?format=csv', { headers: auth(ann) })).text();
  expect(csv.trim().split('\n')).toHaveLength(102);
  expect((await request.put(target, { headers: auth(ann), data: { ...multiple, allowMultiple: false } })).status()).toBe(409);
});
