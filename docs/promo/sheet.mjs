// Contact sheet: node sheet.mjs <dir> <prefix> <out.png> <cols> <width>
import { readdirSync, writeFileSync } from 'node:fs';
import { chromium } from './lib.mjs';
const [dir, prefix, out, cols = 4, w = 440] = process.argv.slice(2);
const files = readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.png')).sort();
const html = `<body style="margin:0;font:12px sans-serif;display:grid;grid-template-columns:repeat(${cols},${w}px);gap:6px">` +
  files.map((f) => `<div><div>${f}</div><img src="${f}" style="width:${w}px"></div>`).join('') + '</body>';
const tmp = `${dir}/_sheet.html`;
writeFileSync(tmp, html);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: cols * (Number(w) + 6), height: 400 } });
await p.goto('file:///' + tmp);
await p.waitForTimeout(500);
await p.screenshot({ path: out, fullPage: true });
await b.close();
