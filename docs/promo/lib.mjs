import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
export const { chromium } = createRequire('C:/SCPTalk/web/package.json')('@playwright/test');
export const BASE = 'http://127.0.0.1:8095';
export const PW = readFileSync('C:/SCPTalk/.local/demo/password.txt', 'utf8').trim();
export const SHOTS = 'C:/SCPTalk/docs/promo/shots';
export async function token(email) {
  const r = await fetch(BASE + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW, platform: 'web' }) });
  const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j.accessToken;
}
export async function api(tok, method, path, body) {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + tok }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status + ' ' + t); return t ? JSON.parse(t) : null;
}
export async function open(browser, who, path, phone = false) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'th-TH' }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'th-TH' });
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE + '/login?next=' + encodeURIComponent(path));
  await page.getByLabel('เลขบัตรประชาชนหรืออีเมล').fill(who + '@scp.demo');
  await page.getByLabel('รหัสผ่าน', { exact: true }).fill(PW);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.waitForTimeout(1200);
  return page;
}
