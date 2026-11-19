// Run from any directory with the project's portable Node or Node 22+.
import { chromium } from '../../web/node_modules/playwright/index.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const admin = process.argv.includes('--admin');
const ipd = process.argv.includes('--ipd');
const workshop = process.argv.includes('--workshop'); // ชุดฝึกติดตั้งพร้อมโค้ดรายบรรทัด
const pages = ipd ? 2 : admin || workshop ? 10 : 6;
let input = new URL('../../docs/manual/scp-notify-google-apps-script.html', import.meta.url);
const output = new URL('../../docs/manual/' + (workshop ? 'คู่มือชุดฝึกติดตั้ง SCP Notify.pdf' : ipd ? 'คู่มือเสริม IPD Notify สำหรับแอดมิน.pdf' : admin ? 'คู่มือแอดมิน SCP Notify และการเชื่อมต่อทุกวิธี.pdf' : 'คู่มือ SCP Notify กับ Google Apps Script.pdf'), import.meta.url);
if (ipd) {
  const base = await readFile(input, 'utf8');
  const body = await readFile(new URL('../../docs/manual/ipd-notify-content.html', import.meta.url), 'utf8');
  const content = base.slice(0, base.indexOf('<body>'))
    .replace(/<title>[^<]*<\/title>/, '<title>คู่มือเสริม IPD Notify สำหรับแอดมิน</title>')
    + '<body>' + body + '</body></html>';
  input = new URL('../../docs/manual/ipd-notify.html', import.meta.url);
  await writeFile(input, content, 'utf8');
}
if (workshop) {
  // Code boxes come from the real files, so the line numbers in the guide always match them.
  const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const base = await readFile(input, 'utf8');
  let body = await readFile(new URL('../../docs/manual/notify-workshop-content.html', import.meta.url), 'utf8');
  const listings = [...body.matchAll(/<pre class="code" data-file="([^"]+)"(?: data-lines="(\d+)-(\d+)")?><\/pre>/g)];
  for (const [tag, file, from, to] of listings) {
    const lines = (await readFile(new URL('../../' + file, import.meta.url), 'utf8')).replace(/\r\n/g, '\n').split('\n');
    const first = from ? Number(from) : 1;
    const last = to ? Number(to) : lines.length - (lines.at(-1) === '' ? 1 : 0);
    if (first < 1 || last > lines.length || first > last) throw new Error(`bad line range ${file} ${from}-${to}`);
    const rows = lines.slice(first - 1, last).map((line, i) => `<span class="l"><span class="ln">${first + i}</span><span>${escape(line) || ' '}</span></span>`).join('');
    body = body.replace(tag, `<div class="code-name">${escape(file.replace('tools/notify/', ''))}${from ? ` · บรรทัด ${first}–${last}` : ''}</div><pre class="code">${rows}</pre>`);
  }
  const extra = `<style>
.code-name { font: bold 8.5pt Consolas, monospace; color: #8b1a57; margin: 3mm 0 1mm; }
pre.code { font: 7.6pt/1.42 Consolas, monospace; background: #f7f6fa; border: 1px solid #e3e0ea; border-radius: 2mm; padding: 2mm 2.5mm; margin: 0 0 3mm; white-space: pre-wrap; break-inside: avoid; }
pre.code .l { display: grid; grid-template-columns: 7mm 1fr; }
pre.code .ln { color: #9a94a6; text-align: right; padding-right: 2mm; user-select: none; }
pre.code .l > span:last-child { overflow-wrap: anywhere; }
pre.tree { font: 8.3pt/1.5 Consolas, monospace; background: #fbf9fc; border: 1px solid #e3e0ea; border-radius: 2mm; padding: 3mm; margin: 2mm 0 3mm; white-space: pre; overflow: hidden; }
pre.phone { font: 10pt/1.6 'Leelawadee UI', Tahoma, sans-serif; background: #fff; border: 1px solid #e3e0ea; border-left: 1.2mm solid #b82173; border-radius: 2mm; padding: 3mm 4mm; margin: 2mm 0 3mm; white-space: pre-wrap; max-width: 110mm; }
.sheet { font-size: 9.3pt; line-height: 1.5; }
.sheet h1 { font-size: 22pt; margin: 3mm 0 4mm; }
.sheet h2 { font-size: 15pt; margin: 1mm 0 2.5mm; }
.sheet h3 { font-size: 10.5pt; margin: 2.5mm 0 1.2mm; }
.sheet p { margin: 0 0 2mm; }
.sheet ol, .sheet ul { margin: 1mm 0 2.5mm; }
.sheet li { margin: 0.8mm 0; }
.sheet table { font-size: 8.5pt; margin: 2mm 0; }
.sheet th, .sheet td { padding: 1.2mm 2mm; line-height: 1.4; }
.sheet .box { padding: 2.5mm 3mm; margin: 2.5mm 0; }
pre.code { font-size: 6.9pt; line-height: 1.3; padding: 1.5mm 2.2mm; }
pre.tree { font-size: 7.8pt; line-height: 1.4; padding: 2mm 3mm; }
</style>`;
  const content = base.slice(0, base.indexOf('<body>'))
    .replace(/<title>[^<]*<\/title>/, '<title>คู่มือชุดฝึกติดตั้ง SCP Notify</title>')
    .replace('</head>', extra + '</head>')
    + '<body>' + body + '</body></html>';
  input = new URL('../../docs/manual/notify-workshop.html', import.meta.url);
  await writeFile(input, content, 'utf8');
}
if (admin) {
  let content = await readFile(input, 'utf8');
  const appendix = await readFile(new URL('../../docs/manual/scp-notify-admin-appendix.html', import.meta.url), 'utf8');
  content = content.replaceAll(' / 6', ' / 10')
    .replace('<h1>SCP Notify<br>กับ Google Apps Script</h1>', '<h1>คู่มือแอดมิน SCP Notify<br>การเชื่อมต่อทุกวิธี</h1>')
    .replace('<title>คู่มือ SCP Notify กับ Google Apps Script — เชื่อมบัญชีและส่งแยกคน</title>', '<title>คู่มือแอดมิน SCP Notify และการเชื่อมต่อทุกวิธี</title>')
    .replace('<li>ตรวจรับงานและแก้ปัญหา — หน้า 6</li>', '<li>ตรวจรับงานและแก้ปัญหา — หน้า 6</li><li>เว็บ Apps Script / PHP / Node.js — หน้า 7–8</li><li>Refer–LINE / ช่องทางอื่น / บอตแชต — หน้า 9–10</li>')
    .replace('</body>', appendix + '\n</body>');
  input = new URL('../../docs/manual/scp-notify-admin.html', import.meta.url);
  await writeFile(input, content, 'utf8');
}
const review = new URL('../../.local/notify-manual-review/', import.meta.url);
await mkdir(review, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1100 } });
  await page.goto(input.href);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: fileURLToPath(output), preferCSSPageSize: true, printBackground: true });
  const resources = {
    'pdf.mjs': ['text/javascript', await readFile(new URL('../../web/node_modules/pdfjs-dist/build/pdf.mjs', import.meta.url))],
    'worker.mjs': ['text/javascript', await readFile(new URL('../../web/node_modules/pdfjs-dist/build/pdf.worker.mjs', import.meta.url))],
    'manual.pdf': ['application/pdf', await readFile(output)],
  };
  await page.route('https://manual.test/**', route => {
    const resource = resources[new URL(route.request().url()).pathname.slice(1)];
    return route.fulfill(resource ? { contentType: resource[0], body: resource[1] } : { contentType: 'text/html', body: '<canvas></canvas>' });
  });
  await page.goto('https://manual.test/');
  const checks = await page.evaluate(async expectedPages => {
    const pdfjs = await import('/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/worker.mjs';
    window.manualDocument = await pdfjs.getDocument('/manual.pdf').promise;
    const result = [];
    for (let n = 1; n <= window.manualDocument.numPages; n++) {
      const pdfPage = await window.manualDocument.getPage(n);
      const text = (await pdfPage.getTextContent()).items.map(item => item.str).join(' ');
      result.push({ page: n, characters: text.length, footer: text.includes(`${n} / ${expectedPages}`) });
    }
    return result;
  }, pages);
  if (checks.length !== pages || checks.some(check => check.characters < 500 || !check.footer)) {
    throw new Error('PDF pagination/content check failed: ' + JSON.stringify(checks));
  }
  for (const n of (workshop ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : ipd ? [1, 2] : admin ? [7, 8, 9, 10] : [3, 4, 5])) {
    await page.evaluate(async n => {
      const pdfPage = await window.manualDocument.getPage(n);
      const viewport = pdfPage.getViewport({ scale: 1.2 });
      const canvas = document.querySelector('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    }, n);
    await page.locator('canvas').screenshot({ path: fileURLToPath(new URL(`page-${n}.png`, review)) });
  }
  console.log(JSON.stringify({ output: fileURLToPath(output), pages: checks }, null, 2));
} finally {
  await browser.close();
}
