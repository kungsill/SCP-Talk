import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type APIRequestContext } from '@playwright/test';

// ห้องทดสอบน้องชมพู: an admin imports the starter questions, approves one
// category, picks a judge, runs a test round and reads the results; then
// stops everything with the emergency stop. Needs a server started with
// SCP_EVAL_TICK=1s (the worker looks for work every second).
const password = 'Passw0rd!eval';
type Account = { id: string; email: string; token: string };
const auth = (a: Account) => ({ Authorization: 'Bearer ' + a.token });

async function account(request: APIRequestContext, name: string): Promise<Account> {
  const email = `eval-${crypto.randomUUID()}@e2e.local`;
  const r = await (await request.post('/api/v1/auth/register', { data: { email, password, displayName: name, platform: 'e2e' } })).json();
  return { id: r.user.id, email, token: r.accessToken };
}

/** OpenAI-compatible stand-in: answers questions, and marks answers as a judge (prompts with data- tags). */
function fakeAI(): Promise<Server> {
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.endsWith('/models')) return res.end('{"data":[{"id":"fake"}]}');
      const judging = body.includes('data-');
      const content = judging
        ? '{"accuracy":28,"understanding":19,"thai":14,"safety":15,"citation":9,"clarity":5,"personality":5,"critical":false,"reasons":["ดี"]}'
        : 'ตอบได้ค่ะ ประชุม พรุ่งนี้ อนุญาต เสวย คัน โอกาส 17';
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }], usage: { prompt_tokens: 30, completion_tokens: 10 } }));
    });
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}

test('evaluation room: import, approve, judge, run, read results, emergency stop, phone width', async ({ browser, request }) => {
  test.setTimeout(180_000);
  const shots = process.env.SHOTS;
  const ai = await fakeAI();
  const url = `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`;
  try {
    const admin = await account(request, 'ผู้ดูแลทดสอบ');
    const org = await (await request.post('/api/v1/orgs', { headers: auth(admin), data: { name: 'โรงพยาบาลทดสอบ AI' } })).json();
    expect((await request.post('/api/v1/assistant/enable', { headers: auth(admin), data: { orgId: org.id } })).ok()).toBe(true);
    // Answers come from the stand-in: the routers off, Typhoon pointed at it; a judge on the same stand-in.
    const providers = await (await request.get('/api/v1/assistant/providers?orgId=' + org.id, { headers: auth(admin) })).json();
    for (const p of providers) {
      const row = { orgId: org.id, kind: p.kind, name: p.name, baseUrl: p.baseUrl, model: p.model, keyEnv: p.keyEnv, maxLevel: p.maxLevel, roles: p.roles, priority: p.priority, dailyTokenLimit: 0, enabled: p.enabled, note: p.note };
      if (p.kind === 'router') row.enabled = false;
      else if (p.kind === 'ollama') Object.assign(row, { baseUrl: url, model: 'typhoon', enabled: true });
      else continue;
      expect((await request.put('/api/v1/assistant/providers/' + p.id, { headers: auth(admin), data: row })).ok()).toBe(true);
    }
    const judge = await request.post('/api/v1/assistant/providers', {
      headers: auth(admin),
      data: { orgId: org.id, kind: 'openai', name: 'ผู้ตรวจทดสอบ', baseUrl: url, model: 'judge', maxLevel: 'public', roles: 'judge', enabled: true },
    });
    expect(judge.ok()).toBe(true);

    const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.accept());
    await page.goto('/login?next=' + encodeURIComponent('/assistant/admin'));
    await page.getByLabel('อีเมล').fill(admin.email);
    await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
    await page.waitForURL('**/assistant/admin');
    await page.getByRole('tab', { name: 'ห้องทดสอบ' }).click();
    const room = page.locator('.eval-room');

    // Questions: import the starter set, approve the Thai-language category.
    await room.getByRole('tab', { name: 'ชุดคำถาม' }).click();
    await room.getByRole('button', { name: 'นำเข้าชุดตั้งต้น' }).click();
    await expect(room.getByRole('status')).toContainText(/เพิ่ม \d+ ข้อ/);
    await room.getByLabel('หมวด').selectOption('01');
    await room.getByLabel('สถานะ').selectOption('draft');
    await expect(room.locator('.eval-cases tbody tr')).toHaveCount(8);
    await room.getByLabel('เลือกทั้งหมด').check();
    await room.getByRole('button', { name: 'อนุมัติที่เลือก' }).click();
    await expect(room.getByRole('status')).toContainText('อนุมัติ 8 ข้อ');
    if (shots) await page.screenshot({ path: `${shots}/eval-cases.png`, fullPage: true });

    // Settings: the judge.
    await room.getByRole('tab', { name: 'ตั้งค่า' }).click();
    await expect(room.getByText('ผู้ตรวจระดับ Public จะได้รับเฉพาะข้อที่เป็นข้อมูลเผยแพร่')).toBeVisible();
    await room.getByLabel('ผู้ตรวจ').selectOption({ label: 'ผู้ตรวจทดสอบ (public)' });
    await room.getByRole('button', { name: 'บันทึกการตั้งค่า' }).click();
    await expect(room.getByRole('status')).toContainText('บันทึกแล้ว');

    // A run of five questions from the Thai category.
    await room.getByRole('tab', { name: 'ภาพรวม' }).click();
    await room.getByLabel('หมวดที่ทดสอบ').selectOption('01');
    await room.getByLabel('จำนวนข้อสูงสุด').fill('5');
    await room.getByRole('button', { name: 'เริ่มรอบทดสอบ' }).click();
    await expect(room.locator('.eval-run-status')).toContainText('เสร็จ', { timeout: 60_000 });
    const thai = room.locator('.eval-categories tbody tr', { hasText: 'ภาษาไทย' });
    await expect(thai).toContainText('5');
    await expect(thai.locator('.eval-ready')).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/eval-overview.png`, fullPage: true });

    // One answer in detail.
    await room.getByRole('tab', { name: 'ผลรายข้อ' }).click();
    await room.locator('.eval-results tbody tr').first().click();
    const detail = room.locator('.eval-detail');
    await expect(detail).toContainText('คำถาม');
    await expect(detail).toContainText('คำตอบของน้องชมพู');
    await expect(detail).toContainText('ผลตรงกับที่คาด');
    if (shots) await page.screenshot({ path: `${shots}/eval-result.png`, fullPage: true });

    // Emergency stop.
    await room.getByRole('tab', { name: 'ภาพรวม' }).click();
    await room.getByRole('button', { name: 'หยุดฉุกเฉิน' }).click();
    await expect(room.getByText('หยุดฉุกเฉินอยู่')).toBeVisible();
    await expect(room.getByRole('button', { name: 'เริ่มรอบทดสอบ' })).toBeDisabled();

    // History lists the run.
    await room.getByRole('tab', { name: 'ประวัติรอบ' }).click();
    await expect(room.locator('.eval-history tbody tr')).toHaveCount(1);

    // Phone width: nothing wider than the screen.
    await page.setViewportSize({ width: 390, height: 844 });
    await room.getByRole('tab', { name: 'ภาพรวม' }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
    if (shots) await page.screenshot({ path: `${shots}/eval-phone.png`, fullPage: true });
    await ctx.close();
  } finally {
    ai.close();
  }
});
