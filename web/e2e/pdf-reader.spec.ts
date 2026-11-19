import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

for (const phone of [false, true]) {
  test(`Thai manual reader on ${phone ? 'phone' : 'desktop'}`, async ({ browser, request }) => {
    const email = `pdf-${crypto.randomUUID()}@e2e.local`;
    const password = 'Passw0rd!pdf';
    const registered = await request.post('/api/v1/auth/register', {
      data: { email, password, displayName: 'ผู้ทดสอบคู่มือ', platform: 'e2e' },
    });
    expect(registered.ok()).toBeTruthy();
    const account = await registered.json();
    const headers = { Authorization: 'Bearer ' + account.accessToken };
    const org = await (await request.post('/api/v1/orgs', { headers, data: { name: 'ทดสอบคู่มือ' } })).json();
    const space = await (await request.post('/api/v1/wiki/spaces', {
      headers, data: { orgId: org.id, name: 'คู่มือ', visibility: 'org_view' },
    })).json();
    const name = 'คู่มือการใช้งาน SCP Talk.pdf';
    const upload = await request.post('/api/v1/files?wikiSpace=' + space.space.id, {
      headers, multipart: { file: { name, mimeType: 'application/pdf', buffer: readFileSync(new URL('../../docs/manual/' + name, import.meta.url)) } },
    });
    expect(upload.ok()).toBeTruthy();
    const file = await upload.json();
    expect((await request.post(`/api/v1/wiki/spaces/${space.space.id}/files`, { headers, data: { fileIds: [file.id] } })).ok()).toBeTruthy();

    const context = await browser.newContext(phone
      ? { viewport: { width: 393, height: 851 }, isMobile: true, hasTouch: true }
      : { viewport: { width: 1366, height: 820 } });
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto('/login?next=' + encodeURIComponent('/wiki/' + space.space.id));
      await page.getByLabel('อีเมล').fill(email);
      await page.getByLabel('รหัสผ่าน', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
      await page.getByRole('button', { name: new RegExp(name.replace('.pdf', '\\.pdf')) }).first().click();
      const reader = page.getByRole('dialog', { name: 'อ่านไฟล์ ' + name });
      await expect(reader.locator('.pdfv-count')).toHaveText('1 / 18');
      const slider = reader.getByRole('slider', { name: 'ไปหน้า' });
      // Jump beyond the initially rendered pages, then change reading modes.
      await slider.fill('12');
      await expect(reader.locator('.pdfv-count')).toHaveText('12 / 18');
      const canvas = reader.getByLabel('หน้า 12', { exact: true });
      await expect.poll(() => canvas.evaluate((el) => {
        const c = el as HTMLCanvasElement;
        const pixels = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let ink = 0;
        for (let i = 0; i < pixels.length; i += 16) {
          if (pixels[i + 3] > 0 && pixels[i] < 200) ink++;
        }
        return ink;
      })).toBeGreaterThan(100);
      await reader.getByRole('button', { name: 'เลื่อนลง' }).click();
      await expect.poll(() => canvas.evaluate((el) => {
        const track = el.closest('.pdfv-track')!;
        const padding = window.innerWidth < 700 ? 16 : 48;
        return Math.abs(el.getBoundingClientRect().width - (track.clientWidth - padding));
      })).toBeLessThan(2);
      await expect.poll(() => canvas.evaluate((el) => {
        const track = el.closest('.pdfv-track')!;
        return Math.abs(el.getBoundingClientRect().top - track.getBoundingClientRect().top);
      })).toBeLessThan(30);
      await expect(reader.locator('.pdfv-count')).toHaveText('12 / 18');
      await reader.getByRole('button', { name: 'สไลด์' }).click();
      await expect(reader.locator('.pdfv-count')).toHaveText('12 / 18');
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/manual-${phone ? 'phone' : 'desktop'}.png` });
      await page.keyboard.press('Escape');
      await expect(reader).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
