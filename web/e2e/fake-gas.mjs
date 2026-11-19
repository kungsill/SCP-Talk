// A stand-in for the hospital's online-training Apps Script web apps, for the
// e2e test server (SCP_TRAINING_URL=http://127.0.0.1:18090/exec,
// SCP_TRAINING_DASHBOARD_URL=http://127.0.0.1:18090/dash). Like Apps Script, a
// POST runs the action and answers with a redirect that is fetched with GET.
//   node e2e/fake-gas.mjs [port]
import http from 'node:http';

const port = Number(process.argv[2] ?? 18090);
const results = new Map();
const uploads = new Map(); // idCard -> Set(course)
let n = 0;

const courses = [
  { name: 'พ.ร.บ.คุ้มครองข้อมูลส่วนบุคคล<br>(PDPA) สำหรับบุคลากร', link: 'https://example.org/pdpa', lamdub: 1 },
  { name: 'ความปลอดภัยไซเบอร์<br>ขั้นพื้นฐาน', link: 'https://example.org/cyber', lamdub: 5 },
  { name: 'การป้องกันและควบคุมการติดเชื้อ', link: 'https://example.org/ic', lamdub: 2 },
  { name: 'การใช้ AI ในงานสาธารณสุข', link: 'https://example.org/ai', lamdub: 3 },
];

function login(id) {
  const done = uploads.get(id) ?? new Set();
  const scb = !courses.some((c) => c.lamdub === 5 && done.has(c.name));
  const withLogin = (c) => ({ ...c, needsLogin: c.lamdub === 5 && scb });
  return {
    status: 'success',
    user: { name: 'สมศรี ใจดี', role: 'เจ้าหน้าที่ทั่วไป', group: 'กลุ่มงานการพยาบาล', idCard: id },
    requirements: [
      { options: [withLogin(courses[0])] },
      { options: [withLogin(courses[1])] },
      { options: [withLogin(courses[2]), withLogin(courses[3])] },
    ],
    courses: courses.map(withLogin),
    uploadedCourses: [...done],
  };
}

const people = [
  ['สมศรี ใจดี', 'งานการพยาบาลผู้ป่วยนอก', 3, 3],
  ['วิชัย รักงาน', 'งานการพยาบาลผู้ป่วยนอก', 1, 3],
  ['มานี มีสุข', 'งานการพยาบาลผู้ป่วยในหญิง', 2, 3],
  ['ประยุทธ์ ขยัน', 'งานธุรการ-สารบรรณ', 0, 3],
  ['สุดา ตั้งใจ', 'งานธุรการ-สารบรรณ', 3, 3],
];
const done = (k) => courses.slice(0, k).map((c, i) => ({ name: c.name, url: 'https://drive.google.com/file/d/example' + i }));

function summary() {
  return {
    status: 'success',
    summary: people.map(([name, group, d, t]) => ({
      name, group, role: 'เจ้าหน้าที่ทั่วไป', doneCount: d, total: t, percent: Math.round((d / t) * 100),
      pendingList: courses.slice(d, t).map((c) => ({ name: c.name, link: c.link, needsLogin: false })),
      doneList: done(d).map((c) => ({ course: c.name, url: c.url })),
    })),
  };
}

function overview() {
  const depts = new Map();
  for (const [name, group, d, t] of people) {
    if (!depts.has(group)) depts.set(group, []);
    depts.get(group).push({ name, id: '1101700230701', role: 'เจ้าหน้าที่ทั่วไป', totalCourses: t, completedCourses: done(d) });
  }
  return { success: true, depts: [...depts].map(([name, members]) => ({ name, members })) };
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (obj) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
    };
    if (url.pathname === '/echo') return send(results.get(url.searchParams.get('k')) ?? '{}');
    if (url.pathname === '/dash') return send(overview());
    if (req.method !== 'POST' || url.pathname !== '/exec') {
      res.statusCode = 404;
      return res.end();
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let out;
      try {
        const p = JSON.parse(body);
        if (p.action === 'login') out = p.passcode === '10999' ? login(p.idCard) : { status: 'error', message: 'รหัสผ่านไม่ถูกต้อง' };
        else if (p.action === 'upload') {
          if (!String(p.fileData).startsWith('data:application/pdf;base64,')) out = { status: 'error', message: 'ไฟล์ไม่ถูกต้อง' };
          else {
            if (!uploads.has(p.idCard)) uploads.set(p.idCard, new Set());
            uploads.get(p.idCard).add(p.courseName);
            out = { status: 'success' };
          }
        } else if (p.action === 'getDashboard') out = summary();
        else out = { status: 'error', message: 'unknown action' };
      } catch {
        out = { status: 'error', message: 'bad request' };
      }
      const k = String(++n);
      results.set(k, JSON.stringify(out));
      res.statusCode = 302;
      res.setHeader('Location', '/echo?k=' + k);
      res.end();
    });
  })
  .listen(port, '127.0.0.1', () => console.log('fake training scripts on', port));
