import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Bot, Plus, Trash2 } from 'lucide-react';
import { bots, type ChatBot, type BotInput, type BotAction } from '../lib/bots';
import { errorMessage } from '../lib/api';
import { scpNotify, type NotifyApp } from '../lib/scpnotify';
import { useOrg } from './Layout';
import { Avatar } from './Avatar';

const blank = (): BotInput => ({ appId: '', name: '', description: '', welcome: 'สวัสดีครับ เลือกเมนูด้านล่างเพื่อเริ่มใช้งานได้เลย', enabled: true, actions: [] });
export function BotsPage({ manage = false }: { manage?: boolean }) {
  const { org } = useOrg();
  const admin = org?.myRole === 'owner' || org?.myRole === 'admin';
  const navigate = useNavigate();
  const [items, setItems] = useState<ChatBot[]>([]);
  const [apps, setApps] = useState<NotifyApp[]>([]);
  const [draft, setDraft] = useState<BotInput>(blank);
  const [editing, setEditing] = useState<string>();
  const [photo, setPhoto] = useState<File | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const orgRef = useRef(org?.id); orgRef.current = org?.id;
  const load = useCallback(async () => {
    if (!org || (manage && !admin)) return;
    const id = org.id;
    try { const [b, a] = await Promise.all([bots.list(id), manage ? scpNotify.apps(id) : Promise.resolve([])]); if (orgRef.current === id) { setItems(b); setApps(a.filter(x => !x.revoked)); } }
    catch (e) { if (orgRef.current === id) setError(errorMessage(e)); }
  }, [org?.id, manage, admin]);
  useEffect(() => { setItems([]); setApps([]); setDraft(blank()); setEditing(undefined); setPhoto(null); setError(''); setNotice(''); void load(); }, [load]);
  async function save(e: FormEvent) {
    e.preventDefault(); setError(''); setNotice(''); setBusy(true); const id = org?.id;
    let saved: ChatBot | undefined;
    try {
      saved = await bots.save(draft, editing);
      if (orgRef.current !== id) return;
      setEditing(saved.id);
      if (photo) await bots.avatar(saved.id, photo);
      setNotice('บันทึกบอตแล้ว เจ้าหน้าที่เปิดคุยได้จากเมนูบอตในหน้าแชต'); setDraft(blank()); setEditing(undefined); setPhoto(null); await load();
    } catch (e) { if (orgRef.current === id) { setError((saved ? 'บันทึกบอตแล้ว แต่รูปยังอัปโหลดไม่สำเร็จ: ' : '') + errorMessage(e)); await load(); } }
    finally { setBusy(false); }
  }
  async function open(b: ChatBot) {
    setBusy(true); setError('');
    try { const r = await bots.open(b.id); navigate('/chats/' + r.conversationId); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  }
  async function remove(b: ChatBot) {
    if (!window.confirm(`ลบบอต "${b.name}"? บอตจะหายจากรายการ และห้องแชตกับบอตนี้จะหายจากแชตของทุกคน ลบแล้วกู้คืนไม่ได้\n\nเว็บไซต์ใน SCP Notify ยังอยู่ ถ้าไม่ใช้แล้วให้ลบที่หน้าจัดการเว็บไซต์ Notify`)) return;
    setBusy(true); setError(''); setNotice(''); const id = org?.id;
    try {
      await bots.remove(b.id);
      if (orgRef.current !== id) return;
      if (editing === b.id) { setDraft(blank()); setEditing(undefined); setPhoto(null); }
      setNotice(`ลบบอต "${b.name}" แล้ว`); await load();
    } catch (e) { if (orgRef.current === id) setError(errorMessage(e)); }
    finally { setBusy(false); }
  }
  function action(index: number, patch: Partial<BotAction>) { setDraft(d => ({ ...d, actions: d.actions.map((a, i) => i === index ? { ...a, ...patch } : a) })); }
  if (manage && !admin) return <section className="notify-page"><h1>จัดการบอต</h1><p role="alert">หน้านี้สำหรับผู้ดูแลและเจ้าขององค์กร</p><Link to="/bots">ดูบอตขององค์กร</Link></section>;
  const available = apps.filter(a => a.id === draft.appId || !items.some(b => b.appId === a.id));
  return <section className="notify-admin">
    <header className="notify-admin-head"><div className="notify-admin-brand"><span className="notify-admin-icon"><Bot size={27} /></span><div><h1>{manage ? 'จัดการบอตแชต' : 'บอตขององค์กร'}</h1><p className="muted">เลือกบอตเพื่อเปิดคุยและใช้เมนูของเว็บไซต์</p></div></div><div className="actions"><Link className="btn ghost" to="/chats">กลับหน้าแชต</Link>{admin && <Link className="btn" to={manage ? '/notify/admin' : '/bots/admin'}>{manage ? 'จัดการเว็บไซต์ Notify' : 'สร้างและจัดการบอต'}</Link>}</div></header>
    {error && <p className="error" role="alert">{error}</p>}{notice && <p className="notice" role="status">{notice}</p>}
    {manage && <section className="card notify-card" aria-label="ตั้งค่าบอต"><h2>{editing ? 'แก้ไขบอต' : 'สร้างบอตใหม่'}</h2>
      {!apps.length ? <p>เริ่มจาก<Link to="/notify/admin">เพิ่มเว็บไซต์ใน SCP Notify</Link>ก่อน แล้วกลับมาเลือกเว็บไซต์ให้บอต</p> : <form className="notify-form" onSubmit={e => void save(e)}>
        <label>เว็บไซต์ที่เชื่อม<select required value={draft.appId} disabled={!!editing} onChange={e => setDraft({ ...draft, appId: e.target.value })}><option value="">เลือกเว็บไซต์</option>{available.map(a => <option value={a.id} key={a.id}>{a.name} — {a.origin}</option>)}</select></label>
        <label>ชื่อบอต<input required maxLength={80} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder="เช่น บอตเวรรีเฟอร์" /></label>
        <label>คำอธิบายสั้น<input maxLength={200} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} placeholder="จองเวร ดูรายการ และรับแจ้งเตือนรีเฟอร์" /></label>
        <label>รูปบอต (ไม่บังคับ)<input type="file" accept="image/jpeg,image/png,image/webp" aria-label="รูปบอต" onChange={e => { const f = e.target.files?.[0] ?? null; if (f && f.size > 10 * 1024 * 1024) { setError('รูปใหญ่เกิน 10 MB'); e.target.value = ''; return; } setPhoto(f); }} /></label>
        <label>ข้อความต้อนรับ<textarea required maxLength={2000} rows={3} value={draft.welcome} onChange={e => setDraft({ ...draft, welcome: e.target.value })} /></label>
        <div className="bot-editor-actions"><h3>เมนูด้านล่างแชต ({draft.actions.length}/6)</h3><button className="btn small" type="button" disabled={draft.actions.length >= 6} onClick={() => setDraft({ ...draft, actions: [...draft.actions, { label: '', type: 'reply', reply: '', keyword: '' }] })}><Plus size={16} />เพิ่มปุ่มเมนู</button></div>
        {draft.actions.map((a, i) => <fieldset key={i} className="bot-menu-editor"><legend>เมนู {i + 1}</legend><label>ชื่อปุ่ม<input required maxLength={40} value={a.label} onChange={e => action(i, { label: e.target.value })} /></label><label>เมื่อกดปุ่ม<select value={a.type} onChange={e => action(i, { type: e.target.value as BotAction['type'] })}><option value="reply">ตอบข้อความ</option><option value="link">เปิดเว็บไซต์</option></select></label>{a.type === 'link' ? <label>ลิงก์เปิดหน้าเว็บ<input required type="url" value={a.url ?? ''} onChange={e => action(i, { url: e.target.value })} placeholder="https://…" /></label> : <label>ข้อความตอบกลับ<textarea required maxLength={4000} value={a.reply ?? ''} onChange={e => action(i, { reply: e.target.value })} /></label>}<label>คำสั่งที่พิมพ์ได้ (ไม่บังคับ)<input maxLength={40} value={a.keyword ?? ''} onChange={e => action(i, { keyword: e.target.value })} placeholder="เช่น ช่วยเหลือ" /></label><button className="btn ghost small" type="button" aria-label={'ลบเมนู ' + (i + 1)} onClick={() => setDraft({ ...draft, actions: draft.actions.filter((_, n) => n !== i) })}><Trash2 size={15} />ลบเมนู</button></fieldset>)}
        <label className="bot-enabled"><input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />เปิดให้เจ้าหน้าที่ใช้บอต</label>
        <p className="muted small">เมนูเปิดเว็บใช้ได้เฉพาะโดเมนของเว็บไซต์ที่เลือก การรับแจ้งเตือนส่วนตัวต้องเชื่อมบัญชีจากเว็บต้นทางผ่าน SCP Notify ก่อน</p>
        <div className="actions"><button className="btn primary" disabled={busy}>{busy ? 'กำลังบันทึก…' : 'บันทึกบอต'}</button>{editing && <button type="button" className="btn ghost" onClick={() => { setDraft(blank()); setEditing(undefined); setPhoto(null); }}>ยกเลิกแก้ไข</button>}</div>
      </form>}
    </section>}
    <section className="bot-directory" aria-label="รายการบอต">{!items.length && <div className="card notify-card"><p className="muted">ยังไม่มีบอตที่เปิดให้ใช้งาน</p></div>}{items.map(b => <article className="card notify-card bot-directory-card" key={b.id}><div className="bot-directory-head"><Avatar name={b.name} userId={b.userId} fileId={b.avatarFileId} /><div><h2>{b.name} <span className="bot-badge">BOT</span></h2><p className="muted small">{b.description || b.origin}</p></div></div><p className="bot-welcome-preview">{b.welcome}</p><p className="muted small">{b.actions.length} เมนู · {b.enabled ? 'พร้อมใช้งาน' : 'หยุดให้บริการ'}</p><div className="actions"><button className="btn primary" disabled={busy || !b.enabled} onClick={() => void open(b)}>เปิดคุยกับบอต</button>{manage && <button className="btn" disabled={busy} onClick={() => { setDraft({ appId: b.appId, name: b.name, description: b.description, welcome: b.welcome, actions: b.actions, enabled: b.enabled }); setEditing(b.id); setPhoto(null); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>แก้ไขบอต</button>}{manage && <button className="btn danger" disabled={busy} aria-label={'ลบบอต ' + b.name} onClick={() => void remove(b)}><Trash2 size={15} />ลบบอต</button>}</div></article>)}</section>
  </section>;
}
