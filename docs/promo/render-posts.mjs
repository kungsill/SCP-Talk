// Render each <section class="post"> in posts.html to out/posts/<id>.png (1080x1350, Facebook feed 4:5).
import { mkdirSync } from 'node:fs';
import { chromium } from './lib.mjs';

const OUT = 'C:/SCPTalk/docs/promo/out/posts';
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1 });
await p.goto('file:///C:/SCPTalk/docs/promo/posts.html');
await p.evaluate(() => document.fonts.ready);
await p.waitForTimeout(800);
for (const id of await p.$$eval('section.post', (s) => s.map((x) => x.id))) {
  await p.locator('#' + id).screenshot({ path: `${OUT}/${id}.png` });
  console.log(id);
}
await b.close();
