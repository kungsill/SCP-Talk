import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { BellRing, Check, Code2, Copy, ExternalLink, KeyRound, Plus, Send, Unplug } from 'lucide-react';
import { errorMessage } from '../lib/api';
import { scpNotify, type NotifyApp } from '../lib/scpnotify';
import { serverInfoOnce } from '../lib/features';
import { formatDate, formatTime } from '../lib/time';
import { useOrg } from './Layout';
import type { StarterTab } from './NotifyStarterCode';
// Admin-only, with the example files inside: loaded when first shown.
const NotifyStarterCode = lazy(() => import('./NotifyStarterCode').then((m) => ({ default: m.NotifyStarterCode })));

type Platform = 'gas' | 'php' | 'node' | 'other';
const platforms: Record<Platform, string> = { gas: 'Google Apps Script', php: 'PHP', node: 'Node.js', other: 'อื่น ๆ / ยังไม่ทราบ' };
const firstTab: Record<Platform, StarterTab> = { gas: 'forms', php: 'php', node: 'node', other: 'test' };

export function NotifyAdminPage() {
  const { org } = useOrg();
  const admin = org?.myRole === 'admin' || org?.myRole === 'owner';
  const [apps, setApps] = useState<NotifyApp[]>([]);
  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const [platform, setPlatform] = useState<Platform>('gas');
  const [created, setCreated] = useState<{ app: NotifyApp; token: string; website?: string } | null>(null);
  const [codeFor, setCodeFor] = useState<string | null>(null); // a site whose starter code is open
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const setup = useRef<HTMLElement>(null);
  const currentOrg = useRef(org?.id); currentOrg.current = org?.id;
  const [base, setBase] = useState(window.location.origin);
  useEffect(() => { let live = true; void serverInfoOnce().then(info => { if (live && info?.webUrl) { try { setBase(new URL(info.webUrl).origin); } catch { /* use current origin */ } } }); return () => { live = false; }; }, []);
  const load = useCallback(async () => {
    if (!admin || !org) return;
    const id = org.id;
    setLoading(true);
    try { const result = await scpNotify.apps(id); if (currentOrg.current === id) setApps(result); }
    catch (e) { if (currentOrg.current === id) setError(errorMessage(e)); }
    finally { if (currentOrg.current === id) setLoading(false); }
  }, [org?.id, admin]);
  useEffect(() => { setApps([]); setCreated(null); setError(''); setNotice(''); void load(); }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault(); if (!org) return;
    setError(''); setNotice('');
    let origin: string;
    try { const u = new URL(website.trim()); if (u.protocol !== 'https:' || u.username || u.password) throw new Error(); origin = u.origin; }
    catch { setError('วางลิงก์เว็บไซต์ที่ขึ้นต้นด้วย https:// เช่น ลิงก์เว็บ Apps Script ที่ลงท้าย /exec'); return; }
    if (created && !confirm('สร้างรายการใหม่จะซ่อนกุญแจที่แสดงอยู่ คัดลอกกุญแจเดิมไว้แล้วใช่ไหม?')) return;
    const id = org.id;
    setBusy(true);
    try {
      const result = await scpNotify.create(id, name.trim(), origin);
      if (currentOrg.current !== id) return;
      setCreated({ ...result, website: website.trim() }); setName(''); setWebsite(''); setCopied(''); await load();
      requestAnimationFrame(() => setup.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } catch (e) { if (currentOrg.current === id) setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  async function action(app: NotifyApp, kind: 'test' | 'rotate' | 'revoke') {
    if (kind === 'rotate' && !confirm(`สร้างกุญแจใหม่สำหรับ ${app.name}? กุญแจเดิมจะใช้ไม่ได้ ต้องนำกุญแจใหม่ไปใส่ในเว็บไซต์นั้น`)) return;
    if (kind === 'revoke' && !confirm(`ปิด ${app.name}? เว็บไซต์นี้จะส่งแจ้งเตือนถึงทุกคนไม่ได้อีก`)) return;
    setError(''); setNotice(''); setBusy(true);
    const id = org?.id;
    try {
      if (kind === 'test') {
        await scpNotify.test(app.id);
        if (currentOrg.current === id) setNotice('ส่งข้อความทดสอบเข้าบัญชีของคุณแล้ว กด “ดูข้อความของฉัน” เพื่อตรวจสอบ');
      } else if (kind === 'rotate') {
        const result = await scpNotify.rotate(app.id);
        if (currentOrg.current !== id) return;
        setCreated({ app, token: result.token }); setCopied('');
        requestAnimationFrame(() => setup.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      } else {
        await scpNotify.revokeApp(app.id);
        if (currentOrg.current !== id) return;
        if (created?.app.id === app.id) setCreated(null);
        setNotice(`ปิดการเชื่อมต่อ ${app.name} แล้ว`);
      }
      await load();
    } catch (e) { if (currentOrg.current === id) setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); setCopied(label); }
    catch { setError('คัดลอกอัตโนมัติไม่ได้ กดเลือกข้อความในช่องแล้วคัดลอกได้เลย'); }
  }
  if (!admin) return <section className="notify-page"><h1>SCP Notify สำหรับผู้ดูแล</h1><p role="alert">หน้านี้สำหรับผู้ดูแลและเจ้าขององค์กร</p><Link className="btn" to="/notify">ดูการแจ้งเตือนของฉัน</Link></section>;
  const active = apps.filter(a => !a.revoked);
  const selected = apps.filter(a => `${a.name} ${a.origin}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const config = created ? `SCP_NOTIFY_URL=${base}\nSCP_NOTIFY_TOKEN=${created.token}` : '';
  return <section className="notify-admin">
    <Link className="btn" to="/bots/admin">สร้างและจัดการบอตในหน้าแชต</Link>
    <header className="notify-admin-head"><div className="notify-admin-brand"><span className="notify-admin-icon"><BellRing size={26} aria-hidden /></span><div><h1>SCP Notify</h1><p className="muted">จัดการการแจ้งเตือนจากเว็บไซต์ของคุณ</p></div></div><Link className="btn ghost" to="/notify">ดูข้อความของฉัน <ExternalLink size={16} aria-hidden /></Link></header>
    <div className="notify-admin-stats"><div className="card"><strong>{active.length}</strong><span>เว็บไซต์ที่เปิดใช้งาน</span></div><div className="card"><strong>{active.reduce((n, a) => n + a.subscribers, 0)}</strong><span>การเชื่อมบัญชีผู้รับ</span></div><div className="card"><strong>{apps.reduce((n, a) => n + a.deliveries, 0)}</strong><span>ข้อความที่รับจากเว็บไซต์</span></div></div>
    <ol className="notify-steps"><li><span>1</span><div><strong>เพิ่มเว็บไซต์</strong><p>ตั้งชื่อและวางลิงก์เว็บของคุณ</p></div></li><li><span>2</span><div><strong>นำกุญแจไปเชื่อม</strong><p>คัดลอกชุดตั้งค่าให้ผู้พัฒนาเว็บไซต์</p></div></li><li><span>3</span><div><strong>รับแจ้งเตือน</strong><p>เจ้าหน้าที่กดยืนยันเชื่อมบัญชีจากเว็บนั้น</p></div></li></ol>
    {error && <p className="error" role="alert">{error}</p>}{notice && <div className="notify-admin-notice" role="status"><Check size={18} aria-hidden />{notice}</div>}
    <section className="card notify-admin-create" aria-label="เพิ่มเว็บไซต์แจ้งเตือน"><div><h2>เพิ่มเว็บไซต์ใหม่</h2><p className="muted small">เช่น จองเวรรีเฟอร์ วัน off พยาบาล หรือระบบแจ้งซ่อม</p></div>
      <form onSubmit={e => void create(e)} className="notify-form"><label>ชื่อเว็บไซต์<input ref={nameInput} required maxLength={80} value={name} onChange={e => setName(e.target.value)} placeholder="เช่น จองเวรรีเฟอร์" /></label><label>ลิงก์เว็บไซต์<input required type="url" value={website} onChange={e => setWebsite(e.target.value)} placeholder="วางลิงก์เว็บไซต์ หรือ Apps Script /exec" /></label><label>เว็บไซต์นี้ใช้<select value={platform} onChange={e => setPlatform(e.target.value as Platform)}>{Object.entries(platforms).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label><button className="btn primary" disabled={busy}><Plus size={18} aria-hidden />{busy ? 'กำลังดำเนินการ…' : 'สร้างช่องทางแจ้งเตือน'}</button></form>
      <p className="muted small">วางลิงก์เต็มได้ ระบบจะใช้โดเมนให้อัตโนมัติ สร้างแล้วต้องนำชุดตั้งค่าไปเชื่อมในเว็บไซต์ต้นทางหนึ่งครั้ง</p>
    </section>
    {created && <section className="card notify-admin-setup" ref={setup} aria-label="ชุดตั้งค่าเว็บไซต์"><div className="notify-admin-notice"><Check size={20} aria-hidden /><div><h2>ชุดตั้งค่า {created.app.name}</h2><p>กุญแจแสดงครั้งนี้ครั้งเดียว คัดลอกเก็บไว้ก่อนออกจากหน้า</p></div></div><label>ที่อยู่ SCP Notify<div className="notify-copy"><input readOnly value={base} onFocus={e => e.target.select()} /><button className="btn" onClick={() => void copy(base, 'ที่อยู่')}><Copy size={16} />คัดลอกที่อยู่</button></div></label><label>กุญแจเชื่อมต่อ<div className="notify-copy"><input readOnly aria-label="กุญแจเชื่อมต่อ SCP Notify" autoComplete="off" value={created.token} onFocus={e => e.target.select()} /><button className="btn" onClick={() => void copy(created.token, 'กุญแจ')}><Copy size={16} />คัดลอกกุญแจ</button></div></label><button className="btn primary" onClick={() => void copy(config, 'ชุดตั้งค่า')}><Copy size={16} />คัดลอกชุดตั้งค่าทั้งหมด</button>{copied && <p role="status">คัดลอก{copied}แล้ว</p>}
      <Suspense fallback={<p className="muted small">กำลังโหลดโค้ดเริ่มต้น…</p>}><NotifyStarterCode app={created.app} base={base} token={created.token} website={created.website} initial={firstTab[platform]} /></Suspense>
      <div className="actions"><button className="btn" disabled={busy} onClick={() => void action(created.app, 'test')}><Send size={16} />ส่งทดสอบให้ฉัน</button><button className="btn ghost" onClick={() => setCreated(null)}>คัดลอกแล้ว ซ่อนกุญแจ</button></div><p className="muted small">ปุ่มทดสอบตรวจการรับข้อความใน SCP Talk การเชื่อมเว็บต้นทางต้องนำชุดตั้งค่าไปติดตั้งก่อน</p>
    </section>}
    <section className="card notify-admin-list" aria-label="เว็บไซต์ทั้งหมด"><header><div><h2>เว็บไซต์ขององค์กร</h2><p className="muted small">{org?.name}</p></div><input type="search" aria-label="ค้นหาเว็บไซต์" placeholder="ค้นหาชื่อเว็บไซต์" value={query} onChange={e => setQuery(e.target.value)} /></header>
      {loading ? <p className="muted">กำลังโหลด…</p> : !selected.length ? <div className="notify-admin-empty"><BellRing size={30} aria-hidden /><p>{apps.length ? 'ไม่พบเว็บไซต์ที่ค้นหา' : 'เริ่มจากเพิ่มเว็บไซต์แรกของคุณด้านบน'}</p>{!apps.length && <button className="btn" onClick={() => nameInput.current?.focus()}>เพิ่มเว็บไซต์แรก</button>}</div> : selected.map(app => <article className="notify-app-card" key={app.id}><div className="notify-app-top"><div><h3>{app.name}</h3><p className="muted small">{app.origin}</p></div><span className={'sbadge ' + (app.revoked ? '' : 'ok')}>{app.revoked ? 'ปิดแล้ว' : app.deliveries ? 'รับข้อความแล้ว' : 'พร้อมเชื่อมต่อ'}</span></div><p className="small muted">{app.subscribers} การเชื่อมบัญชี · {app.deliveries} ข้อความ{app.lastSentAt ? ` · ล่าสุด ${formatDate(app.lastSentAt)} ${formatTime(app.lastSentAt)}` : ''}</p>{!app.revoked && <div className="actions"><button className="btn small" disabled={busy} onClick={() => void action(app, 'test')}><Send size={15} />ส่งทดสอบให้ฉัน</button><button className="btn ghost small" disabled={busy} onClick={() => void action(app, 'rotate')}><KeyRound size={15} />สร้างกุญแจใหม่</button><button className="btn ghost small" aria-expanded={codeFor === app.id} onClick={() => setCodeFor(codeFor === app.id ? null : app.id)}><Code2 size={15} />โค้ดเชื่อมต่อ</button><button className="btn ghost small" disabled={busy} onClick={() => void action(app, 'revoke')}><Unplug size={15} />ปิดการเชื่อมต่อ</button></div>}{codeFor === app.id && !app.revoked && <Suspense fallback={<p className="muted small">กำลังโหลด…</p>}><NotifyStarterCode app={app} base={base} /></Suspense>}</article>)}
    </section>
  </section>;
}
