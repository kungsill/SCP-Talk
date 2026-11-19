import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Award, BarChart3, Building2, CheckCircle2, ChevronDown, ChevronLeft, Clock, Download, ExternalLink, FileUp, GraduationCap, IdCard, RefreshCw, Search, Upload, X } from 'lucide-react';
import { ApiError, errorMessage, trainingApi, type TrainingCourse, type TrainingDept, type TrainingMe, type TrainingSummaryRow } from '../lib/api';
import { saveBlob } from '../lib/download';
import { useOrg } from './Layout';

// Online training, inside the knowledge base: send course evidence (PDF) and
// follow progress. Same functions as the hospital's evidence site, without its
// login: the server links the member's account to their training record.

/** Course names from the training sheet carry <br>/<span>: show them as text. */
export const plain = (s: string) =>
  s
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Only real web links open (http/https; "www." gets https). */
function webLink(link?: string): string | null {
  const v = (link ?? '').trim();
  if (/^https?:\/\//i.test(v)) return v;
  if (/^www\./i.test(v)) return 'https://' + v;
  return null;
}

// Which course levels need SCB Academy sign-in first, by role (as in the evidence site).
const LOGIN_LEVELS: Record<string, number[]> = {
  เจ้าหน้าที่ทั่วไป: [5],
  'หัวหน้ากลุ่มงาน/หัวหน้างาน': [5],
  'รอง ผอ.': [5, 6],
  กลุ่มงานสุขภาพดิจิทัล: [5],
};

/** After a new upload: a course needs SCB sign-in until one SCB course has been sent. */
function refreshNeedsLogin(me: TrainingMe, uploaded: string[]): TrainingMe {
  const levels = LOGIN_LEVELS[me.user.role] ?? [];
  const registered = me.courses.some((c) => levels.includes(c.lamdub ?? -1) && uploaded.includes(c.name));
  const fix = (c: TrainingCourse) => ({ ...c, needsLogin: levels.includes(c.lamdub ?? -1) && !registered });
  return { ...me, uploadedCourses: uploaded, courses: me.courses.map(fix), requirements: me.requirements.map((r) => ({ options: r.options.map(fix) })) };
}

type Tab = 'upload' | 'progress' | 'overview';

export function TrainingPage() {
  const { org } = useOrg();
  const [me, setMe] = useState<TrainingMe | null>(null);
  const [state, setState] = useState<'loading' | 'need-id' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('upload');
  const [academyFor, setAcademyFor] = useState<string | null>(null); // course link waiting on the SCB reminder

  const load = useCallback(async () => {
    if (!org) return;
    setState('loading');
    setError('');
    try {
      setMe(await trainingApi.me(org.id));
      setState('ready');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'need_national_id') setState('need-id');
      else {
        setError(errorMessage(e));
        setState('error');
      }
    }
  }, [org]);
  useEffect(() => {
    void load();
  }, [load]);

  function openCourse(link: string | undefined, needsLogin?: boolean) {
    const url = webLink(link);
    if (!url) return;
    if (needsLogin) setAcademyFor(url);
    else window.open(url, '_blank', 'noopener');
  }

  return (
    <section className="training-page">
      <Link to="/wiki" className="back-link">
        <ChevronLeft size={16} aria-hidden /> คลังความรู้
      </Link>
      <header className="page-head">
        <div>
          <h1>อบรมออนไลน์</h1>
          <p className="muted small page-sub">ส่งหลักฐานการอบรม และติดตามความก้าวหน้าของบุคลากร</p>
        </div>
        {me?.academyUrl && (
          <a className="btn" href={me.academyUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={16} aria-hidden /> เข้าสู่ระบบ SCB Academy
          </a>
        )}
      </header>

      {state === 'loading' && <p className="muted">กำลังเชื่อมต่อระบบอบรม… (ครั้งแรกอาจใช้เวลาหลายวินาที)</p>}
      {state === 'error' && (
        <div className="card training-error" role="alert">
          <p className="error">{error}</p>
          <button className="btn small" onClick={() => void load()}>
            <RefreshCw size={15} aria-hidden /> ลองอีกครั้ง
          </button>
        </div>
      )}
      {state === 'need-id' && <LinkNationalId onDone={() => void load()} />}

      {state === 'ready' && me && org && (
        <>
          <div className="card training-who">
            <span className="training-who-icon" aria-hidden>
              <GraduationCap size={22} />
            </span>
            <div>
              <strong>{me.user.name}</strong>
              <div className="training-chips">
                <span className="chip">สิทธิ์: {me.user.role || '—'}</span>
                <span className="chip">กลุ่มงาน: {me.user.group || '—'}</span>
              </div>
            </div>
          </div>

          <div className="seg training-tabs" role="tablist" aria-label="อบรมออนไลน์">
            <button role="tab" aria-selected={tab === 'upload'} className={tab === 'upload' ? 'active' : ''} onClick={() => setTab('upload')}>
              <Upload size={15} aria-hidden /> ส่งหลักฐาน
            </button>
            <button role="tab" aria-selected={tab === 'progress'} className={tab === 'progress' ? 'active' : ''} onClick={() => setTab('progress')}>
              <BarChart3 size={15} aria-hidden /> ความคืบหน้า
            </button>
            {me.overview && (
              <button role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>
                <Building2 size={15} aria-hidden /> ภาพรวมองค์กร
              </button>
            )}
          </div>

          {tab === 'upload' && (
            <>
              <Pending me={me} onOpen={openCourse} />
              <UploadForm orgId={org.id} me={me} onUploaded={(name) => setMe(refreshNeedsLogin(me, me.uploadedCourses.includes(name) ? me.uploadedCourses : [...me.uploadedCourses, name]))} />
            </>
          )}
          {tab === 'progress' && <Progress orgId={org.id} onOpen={openCourse} />}
          {tab === 'overview' && me.overview && <Overview orgId={org.id} />}
        </>
      )}

      {academyFor && me && (
        <div className="dialog-backdrop" onClick={() => setAcademyFor(null)}>
          <div className="dialog card training-academy" role="dialog" aria-label="คำแนะนำก่อนเข้าเรียน" onClick={(e) => e.stopPropagation()}>
            <h2>คำแนะนำก่อนเข้าเรียน</h2>
            <p className="error">ต้องเข้าสู่ระบบ SCB Academy ก่อนเข้าอบรมในหัวข้อนี้</p>
            <ol>
              <li>หากยังไม่เคยเข้าสู่ระบบ กรุณาเข้าสู่ระบบก่อน</li>
              <li>หากเข้าสู่ระบบแล้ว ไปหน้าอบรมได้เลย</li>
            </ol>
            <div className="training-academy-actions">
              <button
                className="btn primary"
                onClick={() => {
                  window.open(me.academyUrl, '_blank', 'noopener');
                  setAcademyFor(null);
                }}
              >
                เข้าสู่ระบบ SCB Academy ก่อน
              </button>
              <button
                className="btn ok"
                onClick={() => {
                  window.open(academyFor, '_blank', 'noopener');
                  setAcademyFor(null);
                }}
              >
                ไปหน้าอบรม (ล็อกอินแล้ว)
              </button>
              <button className="btn ghost" onClick={() => setAcademyFor(null)}>
                ยกเลิก
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** Once per account: the national ID that keys the training record. */
function LinkNationalId({ onDone }: { onDone: () => void }) {
  const [id, setId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await trainingApi.linkNationalId(id);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="card form training-link" onSubmit={submit}>
      <h2>
        <IdCard size={20} aria-hidden /> ยืนยันเลขบัตรประชาชน (ครั้งเดียว)
      </h2>
      <p className="muted small">ข้อมูลการอบรมของโรงพยาบาลผูกกับเลขบัตรประชาชน ยืนยันครั้งเดียว ครั้งต่อไปเข้าได้ทันทีโดยไม่ต้องเข้าสู่ระบบอีก เลขนี้เก็บแบบเข้ารหัสและใช้กับระบบอบรมเท่านั้น</p>
      <label>
        เลขบัตรประชาชน 13 หลัก
        <input inputMode="numeric" autoComplete="off" maxLength={17} required value={id} onChange={(e) => setId(e.target.value)} placeholder="x-xxxx-xxxxx-xx-x" />
      </label>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      <button className="btn primary" disabled={busy}>
        {busy ? 'กำลังตรวจสอบ…' : 'ยืนยัน'}
      </button>
    </form>
  );
}

/** What is still due, with a button to each course. */
function Pending({ me, onOpen }: { me: TrainingMe; onOpen: (link?: string, needsLogin?: boolean) => void }) {
  const total = me.requirements.length;
  const due = me.requirements.filter((r) => !r.options.some((o) => me.uploadedCourses.includes(o.name)));
  if (total === 0) return <div className="card training-pending none">สิทธิ์ของคุณไม่มีหลักสูตรบังคับอบรม</div>;
  if (due.length === 0)
    return (
      <div className="card training-pending done">
        <CheckCircle2 size={20} aria-hidden /> ยอดเยี่ยม! ส่งหลักฐานครบทุกหลักสูตรแล้ว ({total}/{total})
      </div>
    );
  return (
    <section className="card training-pending" aria-label="หลักสูตรที่ต้องส่ง">
      <header>
        <h2>
          <Clock size={18} aria-hidden /> ต้องส่งอีก {due.length} หลักสูตร
        </h2>
        <span className="chip warn">
          ทำไปแล้ว {total - due.length}/{total}
        </span>
      </header>
      <ul>
        {due.map((r, i) => {
          const first = r.options[0];
          return (
            <li key={i}>
              <div className="grow">
                {r.options.length === 1 ? (
                  <strong>{plain(first.name)}</strong>
                ) : (
                  <>
                    <strong>เลือก 1 เรื่อง:</strong>
                    <ul className="training-options">
                      {r.options.map((o) => (
                        <li key={o.name}>{plain(o.name)}</li>
                      ))}
                    </ul>
                  </>
                )}
                {first?.needsLogin && <span className="training-scb">ต้องเข้าสู่ระบบ SCB Academy ก่อนเข้าอบรม</span>}
              </div>
              {webLink(first?.link) && (
                <button className="btn small primary" onClick={() => onOpen(first.link, first.needsLogin)}>
                  คลิกเข้าอบรม
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function UploadForm({ orgId, me, onUploaded }: { orgId: string; me: TrainingMe; onUploaded: (course: string) => void }) {
  const [course, setCourse] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [inputKey, setInputKey] = useState(0);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    if (!course) return setMsg({ ok: false, text: 'กรุณาเลือกหลักสูตรก่อน' });
    if (!file) return setMsg({ ok: false, text: 'กรุณาแนบไฟล์ PDF หลักฐานด้วย' });
    if (file.type && file.type !== 'application/pdf') return setMsg({ ok: false, text: 'รองรับเฉพาะไฟล์ .pdf เท่านั้น' });
    if (file.size > 5 * 1024 * 1024) return setMsg({ ok: false, text: 'ขนาดไฟล์เกิน 5MB กรุณาลดขนาด' });
    setBusy(true);
    try {
      await trainingApi.upload(orgId, course, file);
      onUploaded(course);
      setMsg({ ok: true, text: 'อัปโหลดสำเร็จ จัดเก็บหลักฐานเรียบร้อยแล้ว' });
      setCourse('');
      setFile(null);
      setInputKey((k) => k + 1);
    } catch (err) {
      setMsg({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="card form training-upload" onSubmit={submit} aria-label="ส่งหลักฐานการอบรม">
      <h2>
        <FileUp size={18} aria-hidden /> ส่งหลักฐานการอบรม
      </h2>
      <label>
        1. เลือกหลักสูตรที่ต้องการส่งหลักฐาน
        <select value={course} onChange={(e) => setCourse(e.target.value)}>
          <option value="">-- กรุณาเลือกหลักสูตร --</option>
          {me.courses.map((c) => (
            <option key={c.name} value={c.name}>
              {plain(c.name)}
              {me.uploadedCourses.includes(c.name) ? ' (ส่งแล้ว)' : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="training-drop">
        <span>2. แนบไฟล์หลักฐาน (PDF ขนาดไม่เกิน 5MB)</span>
        <span className="training-drop-box">
          <Upload size={26} aria-hidden />
          <strong>{file ? file.name : 'แตะเพื่อเลือกไฟล์ PDF'}</strong>
        </span>
        <input key={inputKey} type="file" accept=".pdf,application/pdf" aria-label="ไฟล์หลักฐาน PDF" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </label>
      {msg && (
        <p className={msg.ok ? 'ok-text' : 'error'} role={msg.ok ? 'status' : 'alert'}>
          {msg.text}
        </p>
      )}
      <button className="btn primary training-submit" disabled={busy}>
        <CheckCircle2 size={17} aria-hidden /> {busy ? 'กำลังอัปโหลด…' : 'ยืนยันการอัปโหลดไฟล์'}
      </button>
    </form>
  );
}

function Bar({ pct }: { pct: number }) {
  const cls = pct >= 100 ? 'done' : pct >= 50 ? 'mid' : 'low';
  return (
    <span className="training-bar" aria-hidden>
      <span className={cls} style={{ width: Math.max(0, Math.min(100, pct)) + '%' }} />
    </span>
  );
}

/** The progress table the member's role allows, with details per person. */
function Progress({ orgId, onOpen }: { orgId: string; onOpen: (link?: string, needsLogin?: boolean) => void }) {
  const [rows, setRows] = useState<TrainingSummaryRow[] | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<TrainingSummaryRow | null>(null);
  const [q, setQ] = useState('');
  const load = useCallback(() => {
    setRows(null);
    setError('');
    trainingApi
      .summary(orgId)
      .then((r) => setRows(r.summary))
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);
  useEffect(load, [load]);
  const shown = (rows ?? []).filter((r) => !q || (r.name + ' ' + (r.group ?? '')).toLowerCase().includes(q.toLowerCase()));
  return (
    <section className="card training-progress" aria-label="ความคืบหน้า">
      <header>
        <h2>สรุปความคืบหน้ารายบุคคล</h2>
        <button className="btn small ghost" onClick={load} disabled={!rows && !error}>
          <RefreshCw size={15} aria-hidden /> รีเฟรช
        </button>
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!rows && !error && <p className="muted">กำลังประมวลผลข้อมูล โปรดรอสักครู่…</p>}
      {rows && rows.length > 5 && (
        <label className="search">
          <Search size={17} aria-hidden />
          <input type="search" aria-label="ค้นหาชื่อหรือกลุ่มงาน" placeholder="ค้นหาชื่อหรือกลุ่มงาน" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      {rows && rows.length === 0 && <p className="muted">ไม่มีข้อมูลให้แสดง</p>}
      {shown.length > 0 && (
        <div className="table-wrap">
          <table className="training-table">
            <thead>
              <tr>
                <th>ชื่อ-นามสกุล</th>
                <th>กลุ่มงาน</th>
                <th>ความคืบหน้า</th>
                <th aria-label="รายละเอียด" />
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => (
                <tr key={i}>
                  <td>
                    <strong>{r.name}</strong>
                    <div className="muted small">{r.role}</div>
                  </td>
                  <td>{r.group}</td>
                  <td className="training-pct">
                    <span>
                      <b>{r.percent}%</b> <span className="muted small">{r.doneCount}/{r.total}</span>
                    </span>
                    <Bar pct={r.percent} />
                  </td>
                  <td>
                    <button className="btn small" onClick={() => setOpen(r)}>
                      ดูรายละเอียด
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && (
        <div className="dialog-backdrop" onClick={() => setOpen(null)}>
          <div className="dialog card training-detail" role="dialog" aria-label={'ประวัติการอบรม ' + open.name} onClick={(e) => e.stopPropagation()}>
            <header>
              <h2>
                ประวัติการอบรม <span className="brand-text">{open.name}</span>
              </h2>
              <button className="icon-btn" aria-label="ปิด" onClick={() => setOpen(null)}>
                <X size={18} aria-hidden />
              </button>
            </header>
            {open.total === 0 && <p className="muted">ไม่ต้องอบรมหลักสูตรใดๆ</p>}
            {open.pendingList?.length > 0 && (
              <div className="training-list due">
                <h3>หลักสูตรที่ยังค้าง ({open.pendingList.length})</h3>
                <ul>
                  {open.pendingList.map((c, i) => (
                    <li key={i}>
                      <span className="grow">
                        {plain(c.name)}
                        {c.needsLogin && <span className="training-scb">ต้องเข้าสู่ระบบ SCB Academy ก่อนเข้าอบรม</span>}
                      </span>
                      {webLink(c.link) && (
                        <button className="btn small primary" onClick={() => onOpen(c.link, c.needsLogin)}>
                          ไปหน้าอบรม
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {open.doneList?.length > 0 && (
              <div className="training-list done">
                <h3>อัปโหลดแล้ว ({open.doneList.length})</h3>
                <ul>
                  {open.doneList.map((d, i) => (
                    <li key={i}>
                      <span className="grow">{plain(d.course)}</span>
                      {webLink(d.url) && (
                        <a className="btn small" href={webLink(d.url)!} target="_blank" rel="noopener noreferrer">
                          เปิดดูไฟล์หลักฐาน
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

type Member = TrainingDept['members'][number];
const mPct = (m: Member) => (m.totalCourses > 0 ? (m.completedCourses.length / m.totalCourses) * 100 : 0);
const dPct = (d: TrainingDept) => (d.members.length ? d.members.reduce((a, m) => a + mPct(m), 0) / d.members.length : 0);
const fmt = new Intl.NumberFormat('th-TH');

/** Every department and person (admins): by department, or by chosen courses with a CSV export. */
function Overview({ orgId }: { orgId: string }) {
  const [depts, setDepts] = useState<TrainingDept[] | null>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState<'dept' | 'course'>('dept');
  const load = useCallback(
    (fresh = false) => {
      setError('');
      trainingApi
        .overview(orgId, fresh)
        .then((r) => setDepts(r.depts))
        .catch((e) => setError(errorMessage(e)));
    },
    [orgId],
  );
  useEffect(() => load(), [load]);
  const stats = useMemo(() => {
    let people = 0,
      complete = 0,
      sum = 0;
    for (const d of depts ?? [])
      for (const m of d.members) {
        people++;
        const p = mPct(m);
        sum += p;
        if (p >= 100) complete++;
      }
    return { people, complete, avg: people ? sum / people : 0 };
  }, [depts]);
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!depts) return <p className="muted">กำลังโหลดข้อมูล…</p>;
  return (
    <section className="training-overview" aria-label="ภาพรวมองค์กร">
      <div className="training-kpis">
        <div className="card">
          <span className="muted small">กลุ่มงานทั้งหมด</span>
          <b>{fmt.format(depts.length)}</b>
        </div>
        <div className="card">
          <span className="muted small">บุคลากรทั้งหมด</span>
          <b>{fmt.format(stats.people)}</b>
        </div>
        <div className="card">
          <span className="muted small">ผ่านครบทุกหลักสูตร</span>
          <b>{fmt.format(stats.complete)}</b>
          <span className="muted small">{stats.people ? Math.round((stats.complete / stats.people) * 100) : 0}% ของทั้งหมด</span>
        </div>
        <div className="card">
          <span className="muted small">ภาพรวมความสำเร็จ</span>
          <b>{stats.avg.toFixed(1)}%</b>
        </div>
      </div>
      <div className="card training-org">
        <div>
          <strong>ความคืบหน้าองค์กร</strong>
          <b>{stats.avg.toFixed(1)}%</b>
        </div>
        <Bar pct={stats.avg} />
      </div>
      <div className="training-over-head">
        <div className="seg" role="tablist" aria-label="มุมมอง">
          <button role="tab" aria-selected={view === 'dept'} className={view === 'dept' ? 'active' : ''} onClick={() => setView('dept')}>
            ดูตามกลุ่มงาน
          </button>
          <button role="tab" aria-selected={view === 'course'} className={view === 'course' ? 'active' : ''} onClick={() => setView('course')}>
            ดูตามหลักสูตร
          </button>
        </div>
        <button className="btn small ghost" onClick={() => load(true)}>
          <RefreshCw size={15} aria-hidden /> รีเฟรช
        </button>
      </div>
      {view === 'dept' ? <ByDept depts={depts} /> : <ByCourse depts={depts} />}
    </section>
  );
}

function ByDept({ depts }: { depts: TrainingDept[] }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'pct' | 'name'>('pct');
  const list = useMemo(() => {
    const s = q.toLowerCase().trim();
    let l = depts.map((d) => (s ? { ...d, members: d.members.filter((m) => m.name.toLowerCase().includes(s) || d.name.toLowerCase().includes(s)) } : d)).filter((d) => !s || d.members.length);
    l = [...l].sort((a, b) => (sort === 'pct' ? dPct(b) - dPct(a) : a.name.localeCompare(b.name, 'th')));
    return l;
  }, [depts, q, sort]);
  return (
    <>
      <div className="training-controls">
        <label className="search">
          <Search size={17} aria-hidden />
          <input type="search" aria-label="ค้นหาชื่อหรือกลุ่มงาน" placeholder="ค้นหาชื่อ หรือกลุ่มงาน" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="seg">
          <button className={sort === 'pct' ? 'active' : ''} onClick={() => setSort('pct')}>
            % สูง-ต่ำ
          </button>
          <button className={sort === 'name' ? 'active' : ''} onClick={() => setSort('name')}>
            ก-ฮ
          </button>
        </div>
      </div>
      {list.length === 0 && <p className="muted">ไม่พบข้อมูลที่ค้นหา</p>}
      <div className="training-depts">
        {list.map((d) => {
          const p = dPct(d);
          return (
            <details key={d.name} className="card training-dept" open={!!q}>
              <summary>
                <span className="grow">
                  <strong>{d.name}</strong>
                  <span className="muted small">
                    {fmt.format(d.members.length)} คน · เฉลี่ย {p.toFixed(1)}%
                  </span>
                </span>
                <b className={'training-ring ' + (p >= 80 ? 'done' : p >= 50 ? 'mid' : 'low')}>{Math.round(p)}%</b>
                <ChevronDown size={18} aria-hidden className="training-chev" />
              </summary>
              <Bar pct={p} />
              <div className="table-wrap">
                <table className="training-table">
                  <thead>
                    <tr>
                      <th>ชื่อ-นามสกุล</th>
                      <th>ระดับสิทธิ์</th>
                      <th>ความสำเร็จ</th>
                      <th>หลักสูตรที่ผ่าน (คลิกดูหลักฐาน)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.members.map((m, i) => {
                      const mp = Math.round(mPct(m));
                      return (
                        <tr key={i}>
                          <td>
                            <span className={'training-dot ' + (mp >= 100 ? 'done' : mp > 0 ? 'mid' : 'low')} aria-hidden />
                            {m.name}
                          </td>
                          <td>{m.role || '—'}</td>
                          <td className="training-pct">
                            <span className="small">
                              {m.completedCourses.length}/{m.totalCourses} · {mp}%
                            </span>
                            <Bar pct={mp} />
                          </td>
                          <td>
                            <div className="training-badges">
                              {m.completedCourses.length === 0 && <span className="muted small">ยังไม่ผ่านหลักสูตร</span>}
                              {m.completedCourses.map((c, j) =>
                                webLink(c.url) ? (
                                  <a key={j} className="chip" href={webLink(c.url)!} target="_blank" rel="noopener noreferrer">
                                    ↗ {plain(c.name)}
                                  </a>
                                ) : (
                                  <span key={j} className="chip">
                                    {plain(c.name)}
                                  </span>
                                ),
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          );
        })}
      </div>
    </>
  );
}

function ByCourse({ depts }: { depts: TrainingDept[] }) {
  const courses = useMemo(() => {
    const names = new Set<string>();
    depts.forEach((d) => d.members.forEach((m) => m.completedCourses.forEach((c) => names.add(c.name))));
    return [...names].sort((a, b) => plain(a).localeCompare(plain(b), 'th'));
  }, [depts]);
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const visible = courses.filter((c) => !q || plain(c).toLowerCase().includes(q.toLowerCase()));
  const selected = courses.filter((c) => chosen.has(c));
  const passes = (m: Member, c: string) => m.completedCourses.some((x) => x.name === c);
  const rows = depts.map((d) => ({ dept: d.name, members: d.members.map((m) => ({ m, n: selected.filter((c) => passes(m, c)).length })) }));
  const all = rows.flatMap((r) => r.members);
  const passAll = all.filter((r) => selected.length && r.n === selected.length).length;
  const pct = all.length ? Math.round((passAll / all.length) * 100) : 0;

  function exportCsv() {
    const header = ['กลุ่มงาน', 'ชื่อ-นามสกุล', 'ระดับสิทธิ์', ...selected.map(plain), 'สรุป'];
    const lines = [header];
    for (const r of rows)
      for (const { m, n } of r.members)
        lines.push([r.dept, m.name, m.role || '—', ...selected.map((c) => (passes(m, c) ? 'ผ่านแล้ว' : 'ยังไม่ผ่าน')), n === selected.length ? 'ผ่านครบ' : n > 0 ? `ผ่าน ${n}/${selected.length}` : 'ยังไม่ผ่าน']);
    const csv = '﻿' + lines.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const label = selected.length === 1 ? plain(selected[0]) : `${selected.length}หลักสูตร`;
    void saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `หลักสูตร_${label.replace(/[/\\:*?"<>|]/g, '_')}_${new Date().toLocaleDateString('th-TH').replace(/\//g, '-')}.csv`);
  }

  return (
    <>
      <section className="card training-courses" aria-label="เลือกหลักสูตร">
        <header>
          <strong>เลือกหลักสูตร</strong>
          <div className="training-course-actions">
            <button className="btn small ghost" onClick={() => setChosen(new Set([...chosen, ...visible]))}>
              เลือกทั้งหมด
            </button>
            <button className="btn small ghost" onClick={() => setChosen(new Set())}>
              ล้างทั้งหมด
            </button>
            <button className="btn small ok" onClick={exportCsv} disabled={!selected.length}>
              <Download size={15} aria-hidden /> Export Excel
            </button>
          </div>
        </header>
        <label className="search">
          <Search size={17} aria-hidden />
          <input type="search" aria-label="ค้นหาหลักสูตร" placeholder="ค้นหาหลักสูตร" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="training-checks">
          {visible.length === 0 && <span className="muted small">ไม่พบหลักสูตร</span>}
          {visible.map((c) => (
            <label key={c} className="check">
              <input
                type="checkbox"
                checked={chosen.has(c)}
                onChange={(e) => {
                  const next = new Set(chosen);
                  if (e.target.checked) next.add(c);
                  else next.delete(c);
                  setChosen(next);
                }}
              />
              {plain(c)}
            </label>
          ))}
        </div>
      </section>
      {selected.length === 0 ? (
        <div className="empty-state card">
          <Award size={32} aria-hidden />
          <p>เลือกหลักสูตรเพื่อดูรายละเอียด เลือกได้หลายหลักสูตรพร้อมกัน</p>
        </div>
      ) : (
        <>
          <div className="card training-org">
            <div className="training-course-chips">
              <span className="chip">👥 {all.length} คน</span>
              <span className="chip ok">ผ่านครบ {passAll} คน</span>
              <span className="chip danger">ยังไม่ผ่าน {all.length - passAll} คน</span>
              <b>{pct}%</b>
            </div>
            <Bar pct={pct} />
          </div>
          <div className="card table-wrap">
            <table className="training-table">
              <thead>
                <tr>
                  <th>กลุ่มงาน</th>
                  <th>ชื่อ-นามสกุล</th>
                  <th>ระดับสิทธิ์</th>
                  {selected.map((c) => (
                    <th key={c} className="training-course-th">
                      {plain(c)}
                    </th>
                  ))}
                  <th>สรุป</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) =>
                  r.members.map(({ m, n }, i) => (
                    <tr key={r.dept + i}>
                      {i === 0 && (
                        <td rowSpan={r.members.length} className="training-dept-cell">
                          {r.dept}
                        </td>
                      )}
                      <td>{m.name}</td>
                      <td>{m.role || '—'}</td>
                      {selected.map((c) => (
                        <td key={c} className="center">
                          {passes(m, c) ? <span className="ok-text">✓</span> : <span className="muted">—</span>}
                        </td>
                      ))}
                      <td className="center">
                        {n === selected.length ? <span className="ok-text">ผ่านครบ</span> : n > 0 ? <span className="warn-text">{`${n}/${selected.length}`}</span> : <span className="error-text">ยังไม่ผ่าน</span>}
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
