import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BellRing, CheckCheck, Download, Link2, Megaphone, Paperclip, Pin, PinOff, Plus, Trash2, Users, X } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { announcements, drive, errorMessage, type Announcement, type AnnouncementLink, type AnnouncementReceipt } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { formatDate, formatTime } from '../lib/time';
import { useOrg } from './Layout';
import { Loading } from './Loading';
import { TermsCard } from './Terms';
import { AnnouncementFiles, AnnouncementLinks, LinkedText, normalizeLink } from './AnnouncementParts';
import { fileKind, fileSize } from './FileCard';
import { useSession } from '../lib/session';
import { DeptPicker, type Dept } from './DeptPicker';

function NewAnnouncement({ orgId, onDone, onCancel }: { orgId: string; onDone: () => void; onCancel: () => void }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [requireAck, setRequireAck] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [toAll, setToAll] = useState(true);
  const [deps, setDeps] = useState<Dept[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [links, setLinks] = useState<AnnouncementLink[]>([]);
  const [addingLink, setAddingLink] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkName, setLinkName] = useState('');
  const [linkError, setLinkError] = useState('');
  function addLink() {
    const url = normalizeLink(linkUrl);
    if (!url) return setLinkError('ลิงก์ไม่ถูกต้อง เช่น https://forms.gle/...');
    if (links.length >= 10) return setLinkError('แนบลิงก์ได้ไม่เกิน 10 ลิงก์');
    setLinks([...links, { url, title: linkName.trim() || undefined }]);
    setLinkUrl('');
    setLinkName('');
    setLinkError('');
  }
  const [progress, setProgress] = useState('');
  useEffect(() => {
    drive
      .departments(orgId)
      .then(setDeps)
      .catch(() => undefined);
  }, [orgId]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!toAll && chosen.size === 0) return setError('เลือกหน่วยงานอย่างน้อย 1 หน่วย');
    setBusy(true);
    setError('');
    try {
      const fileIds: string[] = [];
      for (const [i, f] of files.entries()) {
        setProgress(`กำลังอัปโหลดไฟล์ ${i + 1}/${files.length}…`);
        fileIds.push((await drive.upload(`announcementOrg=${encodeURIComponent(orgId)}`, f)).id);
      }
      setProgress('');
      await announcements.create(orgId, { title: title.trim(), body, requireAck, pinned, departmentIds: toAll ? [] : [...chosen], fileIds, links });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setProgress('');
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      <label>
        หัวข้อ
        <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus placeholder="เช่น ปิดปรับปรุงลิฟต์ตึก 2" />
      </label>
      <label>
        รายละเอียด
        <textarea rows={5} maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <fieldset>
        <legend>ส่งถึง</legend>
        <label className="check">
          <input type="radio" name="aud" checked={toAll} onChange={() => setToAll(true)} />
          ทุกคนในองค์กร
        </label>
        <label className="check">
          <input type="radio" name="aud" checked={!toAll} onChange={() => setToAll(false)} disabled={deps.length === 0} />
          เฉพาะหน่วยงาน (รวมหน่วยงานย่อย)
        </label>
        {!toAll && <DeptPicker depts={deps} chosen={chosen} onChange={setChosen} />}
      </fieldset>
      <div className="ann-attach">
        <label className="btn small ann-attach-btn">
          <Paperclip size={15} aria-hidden /> แนบไฟล์
          <input
            type="file"
            multiple
            hidden
            aria-label="แนบไฟล์ในประกาศ"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              setFiles((cur) => [...cur, ...picked].slice(0, 10));
              e.target.value = '';
            }}
          />
        </label>
        <button type="button" className="btn small ann-attach-btn" onClick={() => setAddingLink((v) => !v)} aria-expanded={addingLink}>
          <Link2 size={15} aria-hidden /> แนบลิงก์
        </button>
        <span className="muted small">ไฟล์ Excel, PDF, Word, รูป ฯลฯ และลิงก์เว็บ อย่างละไม่เกิน 10</span>
        {addingLink && (
          <div className="ann-link-add">
            <input
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addLink();
                }
              }}
              placeholder="วางลิงก์ เช่น https://forms.gle/..."
              aria-label="ลิงก์"
              inputMode="url"
            />
            <input
              value={linkName}
              onChange={(e) => setLinkName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addLink();
                }
              }}
              placeholder="ชื่อที่แสดง (ไม่ใส่ก็ได้)"
              aria-label="ชื่อลิงก์"
              maxLength={120}
            />
            <button type="button" className="btn small" onClick={addLink} disabled={!linkUrl.trim()}>
              <Plus size={15} aria-hidden /> เพิ่มลิงก์
            </button>
            {linkError && <p className="error small">{linkError}</p>}
          </div>
        )}
        {links.length > 0 && (
          <ul className="ann-attach-list">
            {links.map((l, i) => (
              <li key={i + l.url}>
                <span className="ann-attach-icon link" aria-hidden>
                  <Link2 size={18} />
                </span>
                <span className="ellipsis grow">
                  {l.title ? (
                    <>
                      <strong>{l.title}</strong> <span className="muted small">{l.url}</span>
                    </>
                  ) : (
                    l.url
                  )}
                </span>
                <button type="button" className="icon-btn" aria-label={'เอาลิงก์ออก ' + (l.title || l.url)} onClick={() => setLinks(links.filter((_, j) => j !== i))}>
                  <X size={15} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {files.length > 0 && (
          <ul className="ann-attach-list">
            {files.map((f, i) => {
              const k = fileKind(f.name, f.type);
              return (
                <li key={i + f.name}>
                  <span className="ann-attach-icon" style={{ color: k.color }} aria-hidden>
                    <k.Icon size={18} />
                  </span>
                  <span className="ellipsis grow">{f.name}</span>
                  <span className="muted small">{fileSize(f.size)}</span>
                  <button type="button" className="icon-btn" aria-label={'เอาออก ' + f.name} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    <X size={15} aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <label className="check">
        <input type="checkbox" checked={requireAck} onChange={(e) => setRequireAck(e.target.checked)} />
        ต้องกดรับทราบ
      </label>
      <label className="check">
        <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
        ปักหมุดไว้บนสุด
      </label>
      {progress && <p className="muted small">{progress}</p>}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          ยกเลิก
        </button>
        <button className="btn primary" disabled={busy || !title.trim()}>
          <Megaphone size={16} aria-hidden />
          ประกาศ
        </button>
      </div>
    </form>
  );
}

function Detail({ a, admin, onClose, onChanged }: { a: Announcement; admin: boolean; onClose: () => void; onChanged: () => void }) {
  const [receipts, setReceipts] = useState<AnnouncementReceipt[] | null>(null);
  const [filter, setFilter] = useState<'all' | 'pending' | 'done'>('all');
  const [nudgeMsg, setNudgeMsg] = useState('');
  const [nudging, setNudging] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (admin)
      announcements
        .receipts(a.id)
        .then(setReceipts)
        .catch((e) => setError(errorMessage(e)));
  }, [a.id, a.stats?.read, a.stats?.acked, admin]);
  useEffect(() => {
    // Opening a plain announcement counts as reading it.
    if (a.recipient && !a.readAt) announcements.read(a.id).then(onChanged, () => undefined);
  }, [a.id, a.recipient, a.readAt, onChanged]);

  async function run(fn: () => Promise<void>) {
    setError('');
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card ann-detail" role="dialog" aria-label={a.title} onClick={(e) => e.stopPropagation()}>
        <header>
          <div className="task-detail-head">
            <span className="ann-kicker">
              <Megaphone size={14} aria-hidden /> ประกาศ · {a.authorName} · {formatDate(a.createdAt)} {formatTime(a.createdAt)}
            </span>
            <h2>{a.title}</h2>
          </div>
          <button className="btn ghost small" onClick={onClose} aria-label="ปิด">
            <X size={18} aria-hidden />
          </button>
        </header>
        {a.body && <LinkedText className="pre ann-body" text={a.body} />}
        <AnnouncementFiles files={a.files} />
        <AnnouncementLinks links={a.links} />
        <p className="muted small">
          <Users size={13} aria-hidden /> ส่งถึง {a.audience.length ? a.audience.join(', ') : 'ทุกคนในองค์กร'}
        </p>
        {a.recipient && a.requireAck && !a.ackedAt && (
          <button className="btn primary" onClick={() => run(() => announcements.ack(a.id))}>
            <CheckCheck size={16} aria-hidden />
            รับทราบ
          </button>
        )}
        {error && <p className="error">{error}</p>}
        {admin && a.stats && (
          <>
            <div className="ann-stats">
              <div>
                <span>
                  <strong>{a.stats.read}</strong> / {a.stats.recipients}
                </span>
                <span className="muted small">อ่านแล้ว</span>
              </div>
              {a.requireAck && (
                <div>
                  <span>
                    <strong>{a.stats.acked}</strong> / {a.stats.recipients}
                  </span>
                  <span className="muted small">รับทราบแล้ว</span>
                </div>
              )}
            </div>
            <div className="meter" aria-hidden>
              <span style={{ width: `${(100 * (a.requireAck ? a.stats.acked : a.stats.read)) / Math.max(a.stats.recipients, 1)}%` }} />
            </div>
            {(() => {
              const pendingCount = Math.max(0, a.stats.recipients - (a.requireAck ? a.stats.acked : a.stats.read));
              const filtered = (receipts ?? []).filter((r) => {
                const isDone = a.requireAck ? !!r.ackedAt : !!r.readAt;
                if (filter === 'pending') return !isDone;
                if (filter === 'done') return isDone;
                return true;
              });
              const exportCSV = () => {
                if (!receipts) return;
                const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
                const fmtTs = (ts?: number | null) => (ts ? `${formatDate(ts)} ${formatTime(ts)}` : '');
                const header = ['ลำดับ', 'ชื่อ-สกุล', 'หน่วยงาน', 'สถานะ', 'เวลาอ่าน', 'เวลารับทราบ'];
                const rows = receipts.map((r, idx) => {
                  const statusText = !r.readAt ? 'ยังไม่อ่าน' : a.requireAck && !r.ackedAt ? 'อ่านแล้ว ยังไม่รับทราบ' : a.requireAck ? 'รับทราบแล้ว' : 'อ่านแล้ว';
                  return [String(idx + 1), r.name, r.departmentName ?? '', statusText, fmtTs(r.readAt), fmtTs(r.ackedAt)].map(esc).join(',');
                });
                const csv = '\uFEFF' + [header.map(esc).join(','), ...rows].join('\r\n');
                const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const el = document.createElement('a');
                el.href = url;
                el.download = `รายชื่อรับทราบประกาศ-${a.title.slice(0, 30).replace(/[\\/:*?"<>|]/g, '_')}.csv`;
                document.body.appendChild(el);
                el.click();
                el.remove();
                URL.revokeObjectURL(url);
              };
              const doNudge = async () => {
                if (pendingCount === 0 || nudging) return;
                if (!window.confirm(`ส่งแจ้งเตือนซ้ำไปยังผู้ที่ยังไม่${a.requireAck ? 'รับทราบ' : 'อ่าน'}จำนวน ${pendingCount} คน?`)) return;
                setNudging(true);
                setError('');
                setNudgeMsg('');
                try {
                  const res = await announcements.nudge(a.id);
                  setNudgeMsg(res.nudged > 0 ? `ส่งเตือนซ้ำไปยัง ${res.nudged} คนเรียบร้อยแล้ว` : 'ทุกคนดำเนินการครบแล้ว');
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setNudging(false);
                }
              };
              return (
                <>
                  <div className="actions wrap" style={{ marginTop: '0.5rem' }}>
                    {pendingCount > 0 && (
                      <button type="button" className="btn small primary" disabled={nudging} onClick={() => void doNudge()}>
                        <BellRing size={15} aria-hidden />
                        {nudging ? 'กำลังส่งเตือนซ้ำ…' : `เตือนซ้ำ (${pendingCount} คน)`}
                      </button>
                    )}
                    {receipts && receipts.length > 0 && (
                      <button type="button" className="btn small" onClick={exportCSV}>
                        <Download size={15} aria-hidden />
                        Export รายชื่อ (CSV)
                      </button>
                    )}
                  </div>
                  {nudgeMsg && <p className="small" style={{ color: 'var(--ok, #059669)', fontWeight: 600 }}>{nudgeMsg}</p>}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.5rem' }}>
                    <h3 className="section-title" style={{ margin: 0 }}>รายชื่อผู้รับ ({filtered.length})</h3>
                    <div className="actions" style={{ gap: '0.25rem' }}>
                      <button type="button" className={'btn small' + (filter === 'all' ? ' primary' : ' ghost')} onClick={() => setFilter('all')}>ทั้งหมด</button>
                      <button type="button" className={'btn small' + (filter === 'pending' ? ' primary' : ' ghost')} onClick={() => setFilter('pending')}>{a.requireAck ? 'ยังไม่รับทราบ' : 'ยังไม่อ่าน'} ({pendingCount})</button>
                      <button type="button" className={'btn small' + (filter === 'done' ? ' primary' : ' ghost')} onClick={() => setFilter('done')}>{a.requireAck ? 'รับทราบแล้ว' : 'อ่านแล้ว'}</button>
                    </div>
                  </div>
                  {!receipts ? (
                    <Loading />
                  ) : filtered.length === 0 ? (
                    <p className="muted small">ไม่มีรายชื่อในหมวดนี้</p>
                  ) : (
                    <ul className="receipts">
                      {filtered.map((r) => {
                        const state = !r.readAt ? ['off', 'ยังไม่อ่าน'] : a.requireAck && !r.ackedAt ? ['wait', 'อ่านแล้ว ยังไม่รับทราบ'] : ['ok', a.requireAck ? 'รับทราบแล้ว' : 'อ่านแล้ว'];
                        return (
                          <li key={r.userId}>
                            <span className="grow">
                              {r.name}
                              {r.departmentName && <span className="muted small"> · {r.departmentName}</span>}
                            </span>
                            <span className={'sbadge ' + state[0]}>{state[1]}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              );
            })()}
            <div className="actions wrap">
              <button className="btn small" onClick={() => run(() => announcements.setPinned(a.id, !a.pinned))}>
                {a.pinned ? <PinOff size={15} aria-hidden /> : <Pin size={15} aria-hidden />}
                {a.pinned ? 'เลิกปักหมุด' : 'ปักหมุด'}
              </button>
              <button
                className="btn small danger"
                onClick={() =>
                  window.confirm('ลบประกาศนี้? ผู้รับจะไม่เห็นอีก') &&
                  run(async () => {
                    await announcements.remove(a.id);
                    onClose();
                  })
                }
              >
                <Trash2 size={15} aria-hidden />
                ลบประกาศ
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** ประกาศ: pinned first, then newest. Owners/admins post and follow up. */
export function AnnouncementsPage() {
  const { user } = useSession();
  const { org } = useOrg();
  const [params, setParams] = useSearchParams();
  const openId = params.get('open');
  const [list, setList] = useState<Announcement[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const admin = !!org && (org.myRole === 'owner' || org.myRole === 'admin');

  const load = useCallback(() => {
    if (org)
      announcements
        .list(org.id)
        .then(setList)
        .catch((e) => setError(errorMessage(e)));
  }, [org]);
  useEffect(load, [load]);
  useEffect(() => subscribe((ev) => (ev.type === 'notification.new' || ev.type === 'announcement.updated') && load()), [load]);
  const setOpen = (id: string | null) => {
    const p = new URLSearchParams(params);
    if (id) p.set('open', id);
    else p.delete('open');
    setParams(p);
  };

  if (!org) return null;
  const open = list?.find((a) => a.id === openId);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>ประกาศ</h1>
          <p className="muted small">ข่าวสาร คำสั่ง และนโยบายขององค์กร</p>
        </div>
        {admin && (
          <button className="btn primary" onClick={() => setCreating(true)}>
            <Plus size={18} aria-hidden />
            ประกาศใหม่
          </button>
        )}
      </div>
      <TermsCard acceptedAt={user?.termsAcceptedAt} />
      {error && <p className="error">{error}</p>}
      {!list && !error && <Loading />}
      {list && list.length === 0 && (
        <div className="empty-state card">
          <Megaphone size={40} aria-hidden />
          <p>ยังไม่มีประกาศ</p>
        </div>
      )}
      <ul className="ann-list">
        {list?.map((a) => {
          const unread = a.recipient && !a.readAt;
          return (
            <li key={a.id}>
              <button className={'ann-card card' + (unread ? ' is-unread' : '') + (a.pinned ? ' pinned' : '')} onClick={() => setOpen(a.id)}>
                <span className="ann-icon" aria-hidden>
                  <Megaphone size={20} />
                </span>
                <span className="grow">
                  <span className="ann-tags">
                    {a.pinned && (
<span className="sbadge brand">ปักหมุด</span>
                    )}
                    {unread && <span className="sbadge off">ใหม่</span>}
                    {a.recipient && a.requireAck && (a.ackedAt ? <span className="sbadge ok">รับทราบแล้ว</span> : <span className="sbadge wait">ต้องรับทราบ</span>)}
                  </span>
                  <span className="ann-title">{a.title}</span>
                  {a.body && <span className="ann-snippet">{a.body}</span>}
                  {!!a.files?.length && (
                    <span className="ann-clip small">
                      <Paperclip size={13} aria-hidden /> ไฟล์แนบ {a.files.length} ไฟล์
                    </span>
                  )}
                  {!!a.links?.length && (
                    <span className="ann-clip small">
                      <Link2 size={13} aria-hidden /> ลิงก์ {a.links.length} ลิงก์
                    </span>
                  )}
                  <span className="muted small">
                    {a.authorName} · {formatDate(a.createdAt)} {formatTime(a.createdAt)} · {a.audience.length ? a.audience.join(', ') : 'ทุกคน'}
                  </span>
                </span>
                {admin && a.stats && (
                  <span className="ann-count small">
                    <BellRing size={14} aria-hidden />
                    {a.requireAck ? `รับทราบ ${a.stats.acked}/${a.stats.recipients}` : `อ่าน ${a.stats.read}/${a.stats.recipients}`}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {creating && (
        <div className="dialog-backdrop" onClick={() => setCreating(false)}>
          <div className="dialog card" role="dialog" aria-label="ประกาศใหม่" onClick={(e) => e.stopPropagation()}>
            <header>
              <h2>ประกาศใหม่</h2>
              <button className="btn ghost small" onClick={() => setCreating(false)} aria-label="ปิด">
                <X size={18} aria-hidden />
              </button>
            </header>
            <NewAnnouncement
              orgId={org.id}
              onCancel={() => setCreating(false)}
              onDone={() => {
                setCreating(false);
                load();
              }}
            />
          </div>
        </div>
      )}
      {open && <Detail a={open} admin={admin} onClose={() => setOpen(null)} onChanged={load} />}
    </>
  );
}
