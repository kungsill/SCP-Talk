import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium } from '../../web/node_modules/playwright/index.mjs';

const root = new URL('../../', import.meta.url);
const relative = value => new URL(value, root);
const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function inline(value) {
  return escape(value).replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(https:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
}
function markdown(input) {
  const lines = input.replace(/\r/g,'').split('\n'); const html = []; let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.startsWith('```')) {
      const lang = line.slice(3); const block = []; i++;
      while (i < lines.length && !lines[i].startsWith('```')) block.push(lines[i++]);
      i++; html.push(`<div class="language">${escape(lang)}</div><pre>${escape(block.join('\n'))}</pre>`); continue;
    }
    if (/^#{1,3} /.test(line)) {
      const level = line.indexOf(' '); const heading = line.slice(level+1);
      html.push(`<h${level}>${inline(heading)}</h${level}>`); i++; continue;
    }
    if (line.startsWith('|')) {
      const rows = []; while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      const cells = row => row.slice(1,-1).split('|').map(cell => inline(cell.trim()));
      html.push('<table><thead><tr>' + cells(rows[0]).map(cell=>`<th>${cell}</th>`).join('') + '</tr></thead><tbody>');
      for (const row of rows.slice(1).filter(row => !/^\|[\s:|-]+\|$/.test(row))) html.push('<tr>'+cells(row).map(cell=>`<td>${cell}</td>`).join('')+'</tr>');
      html.push('</tbody></table>'); continue;
    }
    const list = /^\d+\. /.test(line) ? 'ol' : line.startsWith('- ') ? 'ul' : null;
    if (list) {
      html.push(`<${list}>`);
      while (i<lines.length && (list==='ol' ? /^\d+\. /.test(lines[i]) : lines[i].startsWith('- '))) html.push('<li>'+inline(lines[i++].replace(/^(?:\d+\.|-) /,''))+'</li>');
      html.push(`</${list}>`); continue;
    }
    const paragraph=[];
    while (i<lines.length && lines[i].trim() && !/^(?:#|\||```|\d+\. |- )/.test(lines[i])) paragraph.push(lines[i++]);
    if (!paragraph.length) paragraph.push(lines[i++]);
    html.push('<p>'+inline(paragraph.join(' '))+'</p>');
  }
  return html.join('\n');
}

const sources = [
  ['tools/notify/GoogleFormsExample.gs','Apps Script: แทนโค้ดเดิมทั้งไฟล์ของฟอร์ม',[
    ['const SCP_FORM_ID','กำหนดฟอร์มที่จะรับ event อย่าใช้ ID ของ Apps Script แทน'],
    ['function createConnection','แอดมินสร้างลิงก์สำหรับอีเมลที่ตั้งไว้'],
    ['function confirmConnection','ตรวจว่าเชื่อมจริงและรหัสตรงกันก่อนบันทึกผู้รับ'],
    ['function onFormSubmit','Google เรียกเมื่อส่งฟอร์มจริง ห้ามกด Run ตรง ๆ'],
    ['const email = String(e.response','อีเมล Verified คือผู้รับ ไม่ใช่ชื่อที่กรอก'],
    ['body: [','ข้อความแต่ละสมาชิกคือหนึ่งบรรทัด แก้สำนวนได้ที่นี่'],
    ['function retryPending','ส่งคิว/เก็บงานที่ยังไม่เชื่อม ไม่ fallback ไปผู้ดูแล'],
    ['function scpRequireAdmin_','ป้องกันฟังก์ชันตั้งค่าเมื่อเปิด portal ร่วมกัน'],
  ]],
  ['tools/notify/workshop/gas/SelfService.gs','Apps Script: เพิ่ม Script ชื่อ SelfService',[
    ['function doGet','เปิดหน้า Connect; ถ้าเว็บมี doGet เดิมให้รวมเส้นทาง ไม่ประกาศซ้ำ'],
    ['function scpPortalBegin','ผู้ใช้ขอลิงก์ของตนจากอีเมลที่ Google ยืนยัน'],
    ['function scpPortalConfirm','ตรวจและบันทึกผู้รับของตนโดยไม่ต้องให้แอดมินรัน'],
    ['function portalEmail_','ตรวจอีเมลผู้เข้าใช้ การเปิด portal และรายชื่ออนุญาต'],
    ['function portalKey_','คีย์แบบเดียวกับ Forms จึงใช้ mapping ร่วมกันได้'],
    ['function portalRequest_','อ่าน token ฝั่ง server และเรียก API โดยไม่คืน token ให้หน้าเว็บ'],
  ]],
  ['tools/notify/workshop/gas/Connect.html','Apps Script: เพิ่ม HTML ชื่อ Connect',[
    ['google.script.run.withSuccessHandler(info','ถาม server ว่าใครเข้าเว็บ ไม่ให้พิมพ์ผู้รับเอง'],
    ['function begin()','ขอลิงก์แล้วแสดงให้กด ลดปัญหา popup ถูกบล็อก'],
    ['function confirmLink()','ผู้ใช้กลับมากดยืนยันสถานะหลังอนุญาตที่ SCP Talk'],
  ]],
  ['tools/notify/workshop/gas/BusinessEvents.gs','Apps Script: เพิ่ม Script ชื่อ BusinessEvents สำหรับเว็บที่ไม่ใช่ Forms',[
    ['function queueBusinessEvent_','ต่อหลังบันทึกรายการที่ตรวจเจ้าของแล้ว ใช้ _ ไม่เปิดให้ browser เรียก'],
    ["body: ['สวัสดีครับ คุณ'",'แก้ข้อความหลายบรรทัดของการจองตรงนี้'],
    ['function businessRetryPending','ส่งงานในคิวและเก็บ marker ของงานที่ส่งแล้ว'],
    ['function installBusinessTrigger','แอดมินติดตั้ง trigger ลองส่งทุก 5 นาทีครั้งเดียว'],
  ]],
  ['tools/notify/workshop/common/message.mjs','Node: แม่แบบข้อความกลาง',[
    ['export const oneLine','ทำชื่อ/หัวข้อสั้นให้เป็นบรรทัดเดียว'],
    ['export function buildMessage','รับข้อมูลจากระบบต้นทางและคืนข้อความ ไม่เลือกผู้รับ'],
    ["const body = lines.join",'รวมบรรทัดเป็นข้อความเดียวสำหรับ body'],
  ]],
  ['tools/notify/client.mjs','Node: ตัวเชื่อม API ที่ใช้ร่วมกัน',[
    ['constructor','ตั้ง URL/token ฝั่งเซิร์ฟเวอร์และตรวจ HTTPS'],
    ['async call','ส่ง JSON พร้อม Bearer token และกำหนด timeout'],
    ['connect(externalId)','สร้างลิงก์ผูกผู้ใช้'],
    ['status(connectionId)','ตรวจผลการยืนยัน'],
    ['send({','ส่งข้อความโดยใช้ recipientId และ eventId'],
  ]],
  ['tools/notify/workshop/node/service.mjs','Node: mapping และคิวตัวอย่างแบบ process เดียว',[
    ['export class FileStore','เก็บสถานะในไฟล์นอก webroot ตัวอย่างนี้ไม่ใช้หลาย writer พร้อมกัน'],
    ['async connect','อ่านรหัสผู้ใช้ที่ backend ตรวจแล้ว สร้างลิงก์และเก็บ pending'],
    ['async confirm','ตรวจสถานะและรหัสก่อนบันทึกผู้รับ'],
    ['enqueue({','สร้าง event ID แยกคนและเก็บเนื้อหาที่คงเดิม'],
    ['async flush','ส่งงานหลังบันทึกคิว จัด backoff และหยุดเมื่อถอนสิทธิ์'],
  ]],
  ['tools/notify/workshop/node/admin-demo.mjs','Node: รันบน CLI ของแอดมิน',[
    ['const [command','อ่านคำสั่ง รหัสพนักงาน ชื่อแสดง และรหัสรายการจาก CLI'],
    ["if (command === 'connect')",'สร้างลิงก์ให้เจ้าของบัญชีที่เลือกด้วยแอดมิน'],
    ["} else if (command === 'send')",'สร้างข้อความทดสอบและลองส่งคิว'],
  ]],
  ['tools/notify/SCPNotify.php','PHP: คัดลอกไปข้าง integration.php',[
    ['private function call','ติดต่อ API ด้วย cURL; token อยู่ใน server'],
    ['public function connect','สร้าง connection ให้เจ้าของบัญชี'],
    ['public function status','ตรวจสถานะของ connection ที่เก็บไว้'],
    ['public function send','ส่ง title/body/url โดยไม่ต้องประกอบ JSON เอง'],
  ]],
  ['tools/notify/workshop/php/schema.sql','PHP: รัน migration นี้กับ MySQL/MariaDB ของต้นทาง',[
    ['CREATE TABLE scp_notify_links','ตาราง mapping ผู้ใช้ต้นทางกับ connection/recipient'],
    ['CREATE TABLE scp_notify_outbox','ตารางคิว payload คงเดิมและสถานะการลองส่ง'],
  ]],
  ['tools/notify/workshop/php/integration.php','PHP: private/includes ของเว็บไซต์',[
    ['public function begin','สร้างลิงก์แล้วเก็บ pending ของบัญชีที่ตรวจแล้ว'],
    ['public function confirm','ยืนยัน mapping ของบัญชีเดิมและป้องกันลิงก์ถูกเปลี่ยนระหว่างตรวจ'],
    ['public function enqueue','ต้องเรียกภายใน transaction ของการจอง'],
    ['$body = implode','แก้คำทักทายและหลายบรรทัดของ PHP ตรงนี้'],
    ['public function flush','cron ส่งหลัง commit โดย claim งานและกู้ worker ที่ดับ'],
  ]],
  ['tools/notify/workshop/php/routes.example.php','PHP: อ่านตัวอย่างจุดต่อ ไม่เปิดเป็น route สำเร็จรูป',[
    ['if (!isset','ตั้งใจหยุดถ้ายังไม่มี PDO/บัญชีที่พิสูจน์แล้วจากเว็บจริง'],
    ['// ใน route POST /scp/connect','เรียกหลังตรวจ session/CSRF เดิมของเว็บ'],
    ['// ใน transaction เดิม','ใช้เจ้าของรายการและรหัสจองจากข้อมูลจริง'],
  ]],
  ['tools/notify/workshop/php/bootstrap.example.php','PHP: ตั้ง environment ให้ worker อ่านฐานข้อมูลเดียวกับเว็บไซต์',[
    ['foreach (','ตรวจว่าตั้งข้อมูลบริการและ PDO ก่อนสร้าง worker'],
    ['$pdo = new PDO','สร้าง connection ของ cron แยกจาก request แต่ชี้ฐานข้อมูลเดียวกัน'],
  ]],
  ['tools/notify/workshop/php/worker.php','PHP: เรียกด้วย cron ทุกนาที ไม่วางเป็น route สาธารณะ',[
    ["if (PHP_SAPI !== 'cli')",'ปฏิเสธการเรียกผ่านเว็บ'],
    ["echo 'Accepted messages:",'ส่งคิวที่บันทึกแล้วโดยไม่รับผู้รับจาก browser'],
  ]],
  ['tools/notify/workshop/ipd/schema.prisma.txt','IPD: เพิ่มท้าย schema.prisma แล้ว migrate/generate',[
    ['model ScpNotifyLink','mapping แยกจาก LineConnection เดิม'],
    ['model ScpNotifyOutbox','outbox ที่บันทึกใน transaction ธุรกิจ'],
  ]],
  ['tools/notify/workshop/ipd/scp-notify.ts','IPD: web/src/server/scp-notify.ts',[
    ['async function request','เรียก SCP API ฝั่ง server กุญแจไม่ส่งไป component'],
    ['export async function beginScp','ตรวจบัญชียัง active และสร้างลิงก์'],
    ['export async function confirmScp','ตรวจผลและบันทึก recipient ของบัญชีเดิม'],
    ['export async function queueScp','สร้างคิวแยกผู้รับที่มีการเชื่อมใน transaction เดียวกับรายการจริง'],
    ['export async function flushScp','worker claim งานและลองส่งด้วย payload เดิม'],
  ]],
  ['tools/notify/workshop/ipd/route.ts.example','IPD: web/src/app/api/profile/scp-link/route.ts',[
    ['export const POST','ใช้ user.userId จาก route wrapper เดิม ไม่รับรหัสจาก client'],
    ['export const PATCH','ยืนยัน mapping ของบัญชีที่กำลังเข้าสู่ระบบ'],
  ]],
  ['tools/notify/workshop/ipd/ProfileScpLink.tsx','IPD: component แล้วเพิ่มใน JSX หน้าโปรไฟล์',[
    ['export function ProfileScpLink','UI ปุ่มเชื่อมและสถานะ ไม่มี token ฝังอยู่'],
    ['async function call','เรียก route ภายในเว็บด้วย cookie ของบัญชีที่เข้าสู่ระบบ'],
    ['return <section','ส่วนที่ผู้ใช้เห็น: สร้างลิงก์ เปิด SCP และตรวจสถานะ'],
  ]],
  ['tools/notify/workshop/external/channels.mjs','Node: sender ภายนอกหลังผูกผู้รับแล้ว',[
    ['async function post','HTTP ร่วม พร้อม timeout/ไม่ follow redirect และไม่เปิดเผย token ใน error'],
    ['export function sendLine','ใช้ LINE user ID ส่วนตัวที่ต้นทางผูกแล้ว'],
    ['export async function sendTelegram','ตัวอย่างส่ง private chat เท่านั้น ไม่ใช่ขั้นตอนผูกบัญชีครบวงจร'],
    ['export async function sendMoph','รูปแบบตาม IPD จำกัดปลายทาง ไม่ยืนยัน credential จริงในคู่มือ'],
  ]],
];

const tutorial = await readFile(relative('tools/notify/workshop/START-HERE.md'),'utf8');
const appendix = [];
for (const [filename, placement, notes] of sources) {
  const text = await readFile(relative(filename),'utf8'); const lines = text.replace(/\r/g,'').trimEnd().split('\n');
  const explanations = notes.map(([marker, explanation]) => {
    const index = lines.findIndex(line=>line.includes(marker));
    if (index < 0) throw new Error('คำอธิบายไม่ตรงไฟล์: '+filename+' / '+marker);
    return `<tr><td>${index+1}</td><td>${escape(explanation)}</td></tr>`;
  }).join('');
  appendix.push(`<h2 class="source-heading">ไฟล์: ${escape(filename)}</h2><p>${escape(placement)}</p><table><thead><tr><th>บรรทัด</th><th>ทำอะไร / แก้ตรงไหน</th></tr></thead><tbody>${explanations}</tbody></table><table class="source"><thead><tr><th>#</th><th>โค้ดเต็ม — เลขบรรทัดตรงกับไฟล์ใน ZIP</th></tr></thead><tbody>${lines.map((line,n)=>`<tr><td class="number">${n+1}</td><td><code>${escape(line)||' '}</code></td></tr>`).join('')}</tbody></table>`);
}
const html = `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>สอนติดตั้ง SCP Notify พร้อมโค้ดและคำอธิบาย</title><style>
@page{size:A4;margin:18mm 14mm}*{box-sizing:border-box}body{margin:0;color:#28232d;background:#f5f3f7;font:10.5pt/1.65 'Leelawadee UI',Tahoma,sans-serif}main{max-width:980px;margin:auto;background:white;padding:36px}h1{font-size:26pt;color:#a91b68;line-height:1.4}h2{font-size:18pt;line-height:1.4;margin:8mm 0 4mm;break-before:page;break-after:avoid}h3{font-size:12pt;break-after:avoid}p{margin:0 0 3mm}li{margin-bottom:2mm}ol,ul{padding-left:7mm}table{border-collapse:collapse;width:100%;margin:4mm 0;font-size:9.5pt}th,td{border:1px solid #e0dce5;padding:2mm;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#f7eaf2}thead{display:table-header-group}tr{break-inside:avoid}a{color:#a91b68;overflow-wrap:anywhere}code,pre{font-family:Consolas,'Leelawadee UI',Tahoma,monospace;font-size:9pt}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f6f3f8;padding:3mm;line-height:1.6}pre,.source{tab-size:2}.source{table-layout:fixed;font-size:8.5pt;line-height:1.5}.source th:first-child,.source .number{width:11mm;color:#8f8899;text-align:right}.source td{padding:.8mm 1.7mm}.source code{white-space:pre-wrap;overflow-wrap:anywhere;font-size:8.5pt}.source-heading{font-size:15pt}.language{font-size:8pt;color:#746b7c;margin-top:3mm}button{background:#b92377;color:white;border:0;padding:12px;border-radius:8px;cursor:pointer}input,textarea{width:100%;font:inherit;padding:8px;border:1px solid #ddd;border-radius:6px}#sample{white-space:pre-wrap;background:#f9eff5;padding:18px}.preview{border:1px solid #ddd;padding:18px;margin-bottom:24px}@media print{body{background:white}main{padding:0;max-width:none}.screen{display:none}h1{margin-top:0}a{color:inherit}}
</style></head><body><main><div class="screen"><button onclick="window.print()">พิมพ์ / บันทึก PDF</button><div class="preview"><h3>ลองข้อความหลายบรรทัด (ตัวอย่างนี้ไม่ส่งจริง)</h3><label>ชื่อผู้รับ <input id="name" value="สมใจ"></label><label>รายละเอียด <textarea id="detail" rows="3">หน่วยงาน: หอผู้ป่วยใน\nเวร: เช้า\nสถานะ: บันทึกแล้ว</textarea></label><pre id="sample"></pre></div></div>${markdown(tutorial)}<h1 style="break-before:page">ภาคผนวกโค้ด พร้อมเลขบรรทัด</h1><p>ใช้ตารางคำอธิบายแต่ละไฟล์ควบคู่โค้ดเต็ม ตัวอย่างที่ต้องใช้ฐานข้อมูลหรือ session เดิมต้องทำบทติดตั้งก่อน ไม่คัดลอกไฟล์ที่มีคำว่า example ไปเปิดเป็น route สาธารณะทันที</p>${appendix.join('\n')}</main><script>function preview(){const name=document.getElementById('name').value.replace(/[\\r\\n]/g,' ').trim()||'ผู้ใช้งาน';document.getElementById('sample').textContent=['สวัสดีครับ คุณ'+name,'จองเวรสำเร็จ','',''+document.getElementById('detail').value,'ขอบคุณครับ'].join('\\n')}document.getElementById('name').addEventListener('input',preview);document.getElementById('detail').addEventListener('input',preview);preview();</script></body></html>`;
const htmlURL = relative('docs/manual/scp-notify-workshop.html');
const pdfURL = relative('docs/manual/สอนติดตั้ง SCP Notify พร้อมโค้ดและคำอธิบาย.pdf');
await writeFile(htmlURL,html,'utf8');
const browser = await chromium.launch({channel:'chrome'});
try {
  const page = await browser.newPage({viewport:{width:1050,height:1100}});
  await page.goto(htmlURL.href); await page.evaluate(()=>document.fonts.ready);
  await page.pdf({path:fileURLToPath(pdfURL),preferCSSPageSize:true,printBackground:true,displayHeaderFooter:true,
    headerTemplate:'<div></div>', footerTemplate:'<div style="font:9px Tahoma;width:100%;margin:0 42px;color:#777;display:flex;justify-content:space-between"><span>SCP Notify · 19/11/2569</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>'});
  const resources = {
    'pdf.mjs':['text/javascript',await readFile(relative('web/node_modules/pdfjs-dist/build/pdf.mjs'))],
    'worker.mjs':['text/javascript',await readFile(relative('web/node_modules/pdfjs-dist/build/pdf.worker.mjs'))],
    'manual.pdf':['application/pdf',await readFile(pdfURL)],
  };
  await page.route('https://workshop.test/**',route=>{
    const resource=resources[new URL(route.request().url()).pathname.slice(1)];
    return route.fulfill(resource?{contentType:resource[0],body:resource[1]}:{contentType:'text/html',body:'<canvas></canvas>'});
  });
  await page.goto('https://workshop.test/');
  const check=await page.evaluate(async()=>{
    const pdfjs=await import('/pdf.mjs');pdfjs.GlobalWorkerOptions.workerSrc='/worker.mjs';
    window.doc=await pdfjs.getDocument('/manual.pdf').promise;const counts=[];
    for(let n=1;n<=window.doc.numPages;n++){const p=await window.doc.getPage(n);const t=(await p.getTextContent()).items.map(i=>i.str).join(' ');counts.push(t.length);}
    return {pages:window.doc.numPages,minimumPageCharacters:Math.min(...counts)};
  });
  if(check.minimumPageCharacters<100)throw new Error('ตรวจพบหน้าว่าง/เนื้อหาตกหล่น');
  const review=relative('.local/notify-workshop-review/');await mkdir(review,{recursive:true});
  for(const n of [1,3,Math.ceil(check.pages/2),check.pages-1]){
    await page.evaluate(async n=>{const p=await window.doc.getPage(n);const v=p.getViewport({scale:1.2});const c=document.querySelector('canvas');c.width=v.width;c.height=v.height;await p.render({canvasContext:c.getContext('2d'),viewport:v}).promise;},n);
    await page.locator('canvas').screenshot({path:fileURLToPath(new URL('page-'+n+'.png',review))});
  }
  console.log(JSON.stringify({pdf:fileURLToPath(pdfURL),...check,sourceFiles:sources.length}));
} finally{await browser.close();}

// Explicit allowlist: never package a source site's config, database, or credentials.
const packageFiles=[...sources.map(s=>s[0]),'tools/notify/workshop/START-HERE.md','tools/notify/workshop/workshop.test.mjs','tools/notify/google-forms-example.test.mjs',
  'tools/notify/README.md','tools/notify/google-forms-example.md','tools/notify/refer-line-connection.md','tools/notify/ipd-notify-connection.md','docs/17-chat-bots.md',
  'docs/manual/scp-notify-workshop.html','docs/manual/สอนติดตั้ง SCP Notify พร้อมโค้ดและคำอธิบาย.pdf',
  'docs/manual/scp-notify-admin.html','docs/manual/คู่มือแอดมิน SCP Notify และการเชื่อมต่อทุกวิธี.pdf',
  'docs/manual/scp-notify-google-apps-script.html','docs/manual/คู่มือ SCP Notify กับ Google Apps Script.pdf',
  'docs/manual/ipd-notify.html','docs/manual/คู่มือเสริม IPD Notify สำหรับแอดมิน.pdf'];
const staging=relative('.local/notify-workshop-package/');const manifest=[];
for(const filename of [...new Set(packageFiles)]){
  const dest=new URL(filename,staging);await mkdir(new URL('./',dest),{recursive:true});await copyFile(relative(filename),dest);
  const data=await readFile(dest);manifest.push({file:filename,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')});
}
await writeFile(new URL('MANIFEST.json',staging),JSON.stringify(manifest,null,2),'utf8');
await writeFile(new URL('START-HERE.txt',staging),'เริ่มอ่าน tools/notify/workshop/START-HERE.md หรือเปิด docs/manual/scp-notify-workshop.html\nPDF มีขั้นตอนติดตั้งและโค้ดเต็มพร้อมเลขบรรทัด\nชุดนี้ไม่มีกุญแจจริง ตั้งค่าของเว็บไซต์คุณก่อนทดสอบ\n','utf8');
console.log('Staged files:',manifest.length);
