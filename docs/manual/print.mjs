// Print the manuals to A4 PDF (Thai fonts render in Chromium).
// Run from the repo:  node docs/manual/print.mjs   (after python docs/manual/split.py)
import { chromium } from '../../web/node_modules/playwright/index.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const jobs = [
  ['manual-staff.html', 'คู่มือการใช้งาน SCP Talk.pdf'],
  ['manual-hrd.html', 'คู่มือสำหรับงาน HRD และผู้ดูแล.pdf'],
];
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [html, pdf] of jobs) {
  await page.goto(pathToFileURL(join(here, html)).href, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  if (!(await page.evaluate(() => document.fonts.check('16px Sarabun')))) console.warn('Sarabun did not load; using the system Thai font');
  await page.pdf({
    path: join(here, pdf),
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: '<div style="width:100%;font-size:8px;color:#888;text-align:center;font-family:sans-serif">SCP Talk · <span class="pageNumber"></span> / <span class="totalPages"></span></div>',
  });
  console.log('printed', pdf);
}
await browser.close();
