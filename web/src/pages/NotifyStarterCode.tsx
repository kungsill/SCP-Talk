import { useState } from 'react';
import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import { saveBlob } from '../lib/download';
import type { NotifyApp } from '../lib/scpnotify';
// The same files as the admin workshop guide (tools/notify), bundled at build time.
import formsGs from '../../../tools/notify/GoogleFormsExample.gs?raw';
import selfServiceGs from '../../../tools/notify/workshop/gas/SelfService.gs?raw';
import connectHtml from '../../../tools/notify/workshop/gas/Connect.html?raw';
import notifyPhp from '../../../tools/notify/SCPNotify.php?raw';
import integrationPhp from '../../../tools/notify/workshop/php/integration.php?raw';
import schemaSql from '../../../tools/notify/workshop/php/schema.sql?raw';
import routesPhp from '../../../tools/notify/workshop/php/routes.example.php?raw';
import clientMjs from '../../../tools/notify/client.mjs?raw';
import messageMjs from '../../../tools/notify/workshop/common/message.mjs?raw';
import serviceMjs from '../../../tools/notify/workshop/node/service.mjs?raw';
import adminDemoMjs from '../../../tools/notify/workshop/node/admin-demo.mjs?raw';

// Starter code shown when a website is added to SCP Notify: one tab per way of
// connecting, filled in for this site. The key goes only into settings
// (Script Properties / .env / the test command), never into code files.

export type StarterTab = 'forms' | 'self' | 'php' | 'node' | 'test';
const tabs: { id: StarterTab; label: string }[] = [
  { id: 'forms', label: 'Google Forms' },
  { id: 'self', label: 'Apps Script ให้พนักงานเชื่อมเอง' },
  { id: 'php', label: 'PHP' },
  { id: 'node', label: 'Node.js' },
  { id: 'test', label: 'ทดสอบด้วยคำสั่ง' },
];

/** "…/forms/d/<id>/edit" -> the form's ID (not the /d/e/… published link). */
export function formIdFrom(link?: string): string {
  const m = /\/forms\/d\/(?!e\/)([A-Za-z0-9_-]{20,})/.exec(link ?? '');
  return m ? m[1] : '';
}

function stamp(app: NotifyApp, comment: string) {
  return `${comment} สร้างจาก SCP Talk สำหรับเว็บไซต์ "${app.name}" (${app.origin})\n`;
}

type File = { name: string; where: string; text: string; settings?: boolean };

function filesFor(tab: StarterTab, app: NotifyApp, base: string, token: string, website: string): { steps: string[]; files: File[] } {
  const key = token || 'scpn_… (กุญแจที่คัดลอกไว้ตอนสร้าง)';
  const site = app.origin.replace(/\/+$/, '');
  if (tab === 'forms') {
    const formId = formIdFrom(website);
    const code = stamp(app, '//') + formsGs.replace(/const SCP_FORM_ID = '[^']*';/, `const SCP_FORM_ID = '${formId || 'ใส่_FORM_ID_ของฟอร์มนี้'}';`);
    return {
      steps: [
        'Google Forms › การตั้งค่า › การตอบกลับ › รวบรวมอีเมล: เลือก “ยืนยันแล้ว (Verified)” และเพิ่มคำถาม “ชื่อ-นามสกุล” ไว้ทักทาย',
        'เมนู ⋮ › ตัวแก้ไขสคริปต์ ลบโค้ดเดิมในไฟล์ Code.gs แล้ววางไฟล์แรกด้านล่าง' + (formId ? ` (ใส่ Form ID ${formId} ให้แล้ว)` : ' แล้วแก้บรรทัด SCP_FORM_ID เป็นรหัสฟอร์ม (ตัวอักษรระหว่าง /d/ กับ /edit ในลิงก์แก้ไขฟอร์ม)'),
        'Project Settings › Script Properties: เพิ่มค่าตามไฟล์ “Script Properties.txt” (กรอบสีเหลือง) เปลี่ยนอีเมลเป็นของคนที่จะเชื่อม',
        'Run createConnection → ส่งลิงก์ใน Execution log ให้เจ้าของอีเมลยืนยันใน 10 นาที → Run confirmConnection → testLinkedAccount → installTriggers (ครั้งเดียว)',
      ],
      files: [
        { name: 'Code.gs', where: 'Apps Script ของฟอร์ม', text: code },
        { name: 'Script Properties.txt', where: 'Project Settings › Script Properties (ไม่ใช่ในโค้ด)', settings: true, text: `SCP_NOTIFY_URL = ${base}\nSCP_NOTIFY_TOKEN = ${key}\nSCP_LINK_EMAIL = อีเมล-google-ของคนที่จะเชื่อม@gmail.com\n` },
      ],
    };
  }
  if (tab === 'self') {
    return {
      steps: [
        'ใช้ในโปรเจกต์เดียวกับ Google Forms (แท็บแรก) กด ＋ › Script ตั้งชื่อ SelfService แล้ววางไฟล์ SelfService.gs',
        'กด ＋ › HTML ตั้งชื่อ Connect (ต้องตรงชื่อนี้) แล้ววางไฟล์ Connect.html',
        'Script Properties เพิ่ม SCP_ALLOWED_EMAILS = อีเมลที่อนุญาต คั่นด้วยจุลภาค',
        'Deploy › New deployment › Web app · Execute as: User accessing the web app · Who has access: Anyone with Google account แล้วแจกลิงก์ /exec ให้พนักงาน',
      ],
      files: [
        { name: 'SelfService.gs', where: 'Apps Script › ＋ Script', text: stamp(app, '//') + selfServiceGs },
        { name: 'Connect.html', where: 'Apps Script › ＋ HTML (ชื่อ Connect)', text: `<!-- ${stamp(app, '').trim()} -->\n` + connectHtml },
        { name: 'Script Properties.txt', where: 'Project Settings › Script Properties', settings: true, text: `SCP_NOTIFY_URL = ${base}\nSCP_NOTIFY_TOKEN = ${key}\nSCP_ALLOWED_EMAILS = a@gmail.com,b@gmail.com\n` },
      ],
    };
  }
  if (tab === 'php') {
    const routes = routesPhp.replaceAll('https://refer.kpsnana.com/my.php', site + '/');
    return {
      steps: [
        'รัน schema.sql ในฐานข้อมูล MySQL ของเว็บ (phpMyAdmin) ได้ตารางผูกบัญชีและคิวรอส่ง',
        'วาง SCPNotify.php และ integration.php ไว้ด้วยกันในโฟลเดอร์ที่ปิด direct access เช่น includes/scp/',
        'ใส่ค่าในไฟล์ .env ของเซิร์ฟเวอร์ (ไม่ใส่ในโค้ด) และเปิด extension cURL',
        'ทำตาม routes.example.php: ปุ่มเชื่อมบัญชี, enqueue() ก่อน commit ของรายการจริง และ cron เรียก flush() ทุก 1 นาที',
      ],
      files: [
        { name: '.env', where: 'เซิร์ฟเวอร์เว็บ (นอก public)', settings: true, text: `SCP_NOTIFY_URL=${base}\nSCP_NOTIFY_TOKEN=${key}\n` },
        { name: 'schema.sql', where: 'phpMyAdmin / MySQL', text: schemaSql },
        { name: 'SCPNotify.php', where: 'includes/scp/', text: notifyPhp.replace('<?php\n', '<?php\n' + stamp(app, '//')) },
        { name: 'integration.php', where: 'includes/scp/', text: integrationPhp.replace('<?php\n', '<?php\n' + stamp(app, '//')) },
        { name: 'routes.example.php', where: 'ดูเป็นตัวอย่างจุดต่อในเว็บเดิม', text: routes },
      ],
    };
  }
  if (tab === 'node') {
    const service = serviceMjs.replace("from '../../client.mjs'", "from './client.mjs'").replace("from '../common/message.mjs'", "from './message.mjs'");
    const usage = `${stamp(app, '//')}// ตัวอย่างจุดต่อ: วางในโค้ดฝั่งเซิร์ฟเวอร์ที่ตรวจ session แล้ว
import { FileStore, NotifyService } from './scp/service.mjs';
const notify = new NotifyService(new FileStore(process.env.SCP_DATA_FILE ?? './private/scp-notify.json'));

// ปุ่ม "รับแจ้งเตือนผ่าน SCP Talk": เปิด connectUrl ที่ได้
export async function connectRoute(session) {
  return (await notify.connect(String(session.userId))).connectUrl;
}
// ปุ่ม "ตรวจการเชื่อมต่อ" หลังผู้ใช้กดยืนยันใน SCP Talk
export async function confirmRoute(session) {
  return notify.confirm(String(session.userId));
}
// หลังบันทึกรายการสำเร็จ: ข้อความหลายบรรทัด ทักทายตามชื่อ
export function afterBooking(booking, user) {
  notify.enqueue({
    userId: String(user.id), recordId: String(booking.id), type: 'booking.created',
    name: user.displayName, subject: 'จองเวรสำเร็จ', date: booking.dateText,
    detail: ['หน่วยงาน: ' + booking.ward, 'สถานะ: บันทึกแล้ว'].join('\\n'),
    url: '${site}/',
  });
}
// ตั้งให้ทำงานทุก 1 นาที (cron / setInterval ใน process เดียว)
export const sendQueued = () => notify.flush();
`;
    return {
      steps: [
        'คัดลอก client.mjs, message.mjs, service.mjs ไว้ในโฟลเดอร์เดียวกันฝั่งเซิร์ฟเวอร์ เช่น src/server/scp/ (Node 22+ ไม่ต้องลง package)',
        'ใส่ค่าใน .env ของเซิร์ฟเวอร์ (ไม่ใส่ในโค้ดที่ส่งไปเบราว์เซอร์)',
        'ลองจากเครื่องแอดมิน: node admin-demo.mjs connect USER → ยืนยันใน SCP Talk → confirm USER → send USER "ชื่อ" B-001',
        'ในเว็บจริง ทำตาม usage.mjs: ปุ่มเชื่อม, enqueue() หลังบันทึกรายการ และ flush() ทุก 1 นาที',
      ],
      files: [
        { name: '.env', where: 'เซิร์ฟเวอร์ Node.js', settings: true, text: `SCP_NOTIFY_URL=${base}\nSCP_NOTIFY_TOKEN=${key}\nSCP_DATA_FILE=./private/scp-notify.json\n` },
        { name: 'client.mjs', where: 'src/server/scp/', text: stamp(app, '//') + clientMjs },
        { name: 'message.mjs', where: 'src/server/scp/', text: messageMjs },
        { name: 'service.mjs', where: 'src/server/scp/', text: service },
        { name: 'admin-demo.mjs', where: 'src/server/scp/ (เครื่องแอดมินเท่านั้น)', text: adminDemoMjs },
        { name: 'usage.mjs', where: 'ตัวอย่างจุดต่อในเว็บเดิม', text: usage },
      ],
    };
  }
  const ps = `# ${stamp(app, '').trim()}
# PowerShell: ทดสอบเชื่อมบัญชีของคุณเองและส่งข้อความหลายบรรทัด (ไม่ต้องเขียนเว็บ)
$base = "${base}"
$h = @{ Authorization = "Bearer ${key}" }
# 1) สร้างลิงก์เชื่อม แล้วเปิดลิงก์ที่ได้ด้วยบัญชี SCP Talk ของคุณ กดยืนยันภายใน 10 นาที
$c = Invoke-RestMethod -Method Post -Uri "$base/api/v1/notify/connections" -Headers $h -ContentType "application/json" -Body '{"externalId":"test-admin"}'
$c.connectUrl
# 2) หลังกดยืนยัน: ตรวจสถานะ ต้องได้ connected
$s = Invoke-RestMethod -Uri "$base/api/v1/notify/connections/$($c.id)" -Headers $h
$s.status
# 3) ส่งข้อความหลายบรรทัดถึงตัวเอง
$msg = @{ recipientId = $s.recipientId; eventId = "test:" + [guid]::NewGuid(); title = "ทดสอบ ${app.name.replace(/"/g, '')}"; body = "สวัสดีครับ คุณผู้ทดสอบ\`nบรรทัดที่สอง: รายละเอียด\`nขอบคุณครับ"; url = "${site}/" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$base/api/v1/notify/send" -Headers $h -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($msg))
`;
  return {
    steps: [
      'เปิด PowerShell บนคอมพิวเตอร์ของคุณ วางคำสั่งทีละช่วง (1 → 2 → 3)',
      'ช่วงที่ 1 จะได้ลิงก์ เปิดด้วยบัญชี SCP Talk ของคุณแล้วกด “ยืนยันรับแจ้งเตือน”',
      'ช่วงที่ 3 ส่งข้อความหลายบรรทัดถึงตัวเอง ตรวจที่กระดิ่งใน SCP Talk',
      'คำสั่งนี้มีกุญแจ ใช้บนเครื่องของคุณเท่านั้น อย่าส่งในแชตหรือเก็บในเอกสารที่แชร์',
    ],
    files: [{ name: 'test-scp-notify.ps1', where: 'PowerShell บนเครื่องแอดมิน', settings: true, text: ps }],
  };
}

function FileBlock({ file, open }: { file: File; open: boolean }) {
  const [copied, setCopied] = useState(false);
  const lines = file.text.split('\n').length;
  return (
    <details className={'starter-file' + (file.settings ? ' settings' : '')} open={open}>
      <summary>
        <FileCode2 size={17} aria-hidden />
        <span className="grow">
          <strong>{file.name}</strong>
          <span className="muted small">วางที่: {file.where} · {lines} บรรทัด</span>
        </span>
        <button
          type="button"
          className="btn small"
          onClick={(e) => {
            e.preventDefault();
            void navigator.clipboard?.writeText(file.text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />} {copied ? 'คัดลอกแล้ว' : 'คัดลอก'}
        </button>
        <button
          type="button"
          className="btn small ghost"
          aria-label={'ดาวน์โหลด ' + file.name}
          onClick={(e) => {
            e.preventDefault();
            void saveBlob(new Blob([file.text], { type: 'text/plain;charset=utf-8' }), file.name);
          }}
        >
          <Download size={15} aria-hidden />
        </button>
      </summary>
      <pre className="starter-code">{file.text}</pre>
    </details>
  );
}

export function NotifyStarterCode({ app, base, token, website, initial = 'forms' }: { app: NotifyApp; base: string; token?: string; website?: string; initial?: StarterTab }) {
  const [tab, setTab] = useState<StarterTab>(initial);
  const { steps, files } = filesFor(tab, app, base, token ?? '', website ?? '');
  return (
    <section className="starter" aria-label={'โค้ดเชื่อมต่อ ' + app.name}>
      <h3>โค้ดเริ่มต้นสำหรับเชื่อม “{app.name}”</h3>
      <p className="muted small">
        เลือกวิธีที่ตรงกับเว็บไซต์ โค้ดใส่ที่อยู่ SCP Talk และโดเมนของเว็บนี้ให้แล้ว
        {token ? ' กุญแจอยู่เฉพาะในไฟล์ตั้งค่า (สีเหลือง) ห้ามวางกุญแจในโค้ด' : ' กุญแจไม่แสดงซ้ำ ใส่กุญแจที่คัดลอกไว้ (หรือกด “สร้างกุญแจใหม่”) ในไฟล์ตั้งค่า'} รายละเอียดทีละบรรทัดอยู่ในคู่มือชุดฝึกติดตั้ง SCP Notify (คลังความรู้ของผู้ดูแล)
      </p>
      <div className="seg starter-tabs" role="tablist" aria-label="วิธีเชื่อมต่อ">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <ol className="starter-steps">
        {steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      <div className="starter-files">
        {files.map((f, i) => (
          <FileBlock key={tab + f.name} file={f} open={i === 0} />
        ))}
      </div>
    </section>
  );
}
