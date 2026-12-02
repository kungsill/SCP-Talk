import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { errorMessage, notifications, type AppNotification } from '../lib/api';
import { scpNotify } from '../lib/scpnotify';
import { subscribe } from '../lib/realtime';
import { formatDate, formatTime } from '../lib/time';
import { useOrg } from './Layout';

export function externalNotifyURL(value?: string): string | undefined {
  if (!value) return;
  try { const u = new URL(value); if (u.protocol === 'https:' && !u.username && !u.password) return u.href; } catch { /* malformed */ }
}

export function NotifyConsentPage() {
  const { code = '' } = useParams();
  const [info, setInfo] = useState<Awaited<ReturnType<typeof scpNotify.inspect>> | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setInfo(null); setError(''); setDone(false);
    scpNotify.inspect(code).then(setInfo).catch(() => setError('ลิงก์หมดอายุ ถูกใช้แล้ว หรือบัญชีนี้ไม่มีสิทธิ์เชื่อม กรุณาสร้างลิงก์ใหม่จากเว็บไซต์ต้นทาง'));
  }, [code]);
  async function approve() {
    setBusy(true); setError('');
    try { await scpNotify.approve(code); setDone(true); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  return <section className="notify-page"><h1>SCP Notify</h1>
    {error && <p className="error" role="alert">{error}</p>}
    {done ? <div className="card notify-card" role="status"><h2>เชื่อมต่อแล้ว</h2><p>กลับไปที่เว็บไซต์ต้นทางเพื่อใช้งานต่อ คุณยกเลิกการรับแจ้งเตือนได้ที่ SCP Notify</p><Link className="btn" to="/notify">ดูเว็บไซต์ที่เชื่อมต่อ</Link></div>
      : info ? <div className="card notify-card"><h2>รับแจ้งเตือนจาก {info.name}</h2>
        <p className="muted">{info.origin}</p><p>บัญชีในเว็บไซต์ต้นทาง: <strong>{info.externalId}</strong></p>
        <p>อนุญาตให้เว็บไซต์นี้ส่งแจ้งเตือนเข้าบัญชี SCP Talk ของคุณ เช่น ผลจองเวรหรือผลขอวัน off</p>
        <p>ตรวจว่าบัญชีต้นทางเป็นของคุณก่อนยืนยัน คุณยกเลิกการรับแจ้งเตือนได้ทุกเมื่อ</p>
        <button className="btn primary" disabled={busy} onClick={() => void approve()}>ยืนยันรับแจ้งเตือน</button><Link className="btn ghost" to="/notify">ยกเลิก</Link>
      </div> : !error && <p>กำลังตรวจสอบลิงก์…</p>}
  </section>;
}

export function NotifyPage() {
  const { org } = useOrg();
  const admin = org?.myRole === 'admin' || org?.myRole === 'owner';
  const [items, setItems] = useState<AppNotification[]>([]);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const n = await notifications.list('notify.external');
      setItems(n.items.filter(i => i.type === 'notify.external'));
    } catch (e) { setError(errorMessage(e)); }
  }, [org?.id, admin]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => subscribe(ev => { if (ev.type === 'notification.new' || ev.type === 'hello') void load(); }), [load]);
  async function read(id: string) { try { await notifications.read(id); await load(); } catch (e) { setError(errorMessage(e)); } }
  return <section className="notify-page">
    <div className="page-head">
      <div><h1>SCP Notify</h1><p className="muted">รับแจ้งเตือนจากเว็บจองเวร วัน off และระบบอื่นของโรงพยาบาล</p></div>
      <div className="actions">
        <Link className="btn ghost small" to="/me">จัดการเว็บไซต์ที่เชื่อมต่อ</Link>
        {admin && <Link className="btn small" to="/notify/admin">จัดการ SCP Notify สำหรับผู้ดูแล</Link>}
      </div>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    <section className="card notify-card" aria-label="การแจ้งเตือนจากเว็บไซต์"><h2>การแจ้งเตือนล่าสุด</h2>
      {!items.length && <p className="muted">ยังไม่มีการแจ้งเตือนจากเว็บไซต์</p>}
      {items.map(n => <article className="notify-entry" key={n.id}><strong>{n.title}</strong><p className="notify-body">{n.body}</p><span className="muted small">{formatDate(n.createdAt)} {formatTime(n.createdAt)}</span>
        <div className="actions">{n.data?.conversationId && <Link className="btn small" to={'/chats/' + encodeURIComponent(n.data.conversationId)} onClick={() => void read(n.id)}>เปิดแชตบอต</Link>}{externalNotifyURL(n.data?.externalUrl) && <a className="btn small" href={externalNotifyURL(n.data?.externalUrl)} target="_blank" rel="noopener noreferrer" onClick={() => void read(n.id)}>เปิดดูรายละเอียด</a>}
        {!n.read && <button className="btn ghost small" onClick={() => void read(n.id)}>อ่านแล้ว</button>}</div>
      </article>)}
    </section>
  </section>;
}
