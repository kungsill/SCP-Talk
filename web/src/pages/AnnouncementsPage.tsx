import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { BellRing, CheckCheck, Megaphone, Pin, PinOff, Plus, Trash2, Users, X } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { announcements, drive, errorMessage, type Announcement, type AnnouncementReceipt } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { formatDate, formatTime } from '../lib/time';
import { useOrg } from './Layout';
import { Loading } from './Loading';

type Dept = { id: string; name: string; parentId?: string | null };

/** Departments as an indented tree, in the order the organization keeps them. */
function deptTree(list: Dept[]): { d: Dept; depth: number }[] {
  const kids = new Map<string, Dept[]>();
  for (const d of list) kids.set(d.parentId ?? '', [...(kids.get(d.parentId ?? '') ?? []), d]);
  const out: { d: Dept; depth: number }[] = [];
  const walk = (parent: string, depth: number) => {
    for (const d of kids.get(parent) ?? []) {
      out.push({ d, depth });
      walk(d.id, depth + 1);
    }
  };
  walk('', 0);
  return out;
}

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
  useEffect(() => {
    drive
      .departments(orgId)
      .then(setDeps)
      .catch(() => undefined);
  }, [orgId]);
  const tree = useMemo(() => deptTree(deps), [deps]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!toAll && chosen.size === 0) return setError('เลือกหน่วยงานอย่างน้อย 1 หน่วย');
    setBusy(true);
    setError('');
    try {
      await announcements.create(orgId, { title: title.trim(), body, requireAck, pinned, departmentIds: toAll ? [] : [...chosen] });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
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
        {!toAll && (
          <div className="dept-pick" role="group" aria-label="หน่วยงาน">
            {tree.map(({ d, depth }) => (
              <label key={d.id} className="check" style={{ paddingLeft: depth * 18 }}>
                <input
                  type="checkbox"
                  checked={chosen.has(d.id)}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(d.id);
                    else next.delete(d.id);
                    setChosen(next);
                  }}
                />
                {d.name}
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={requireAck} onChange={(e) => setRequireAck(e.target.checked)} />
        ต้องกดรับทราบ
      </label>
      <label className="check">
        <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
        ปักหมุดไว้บนสุด
      </label>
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
        {a.body && <p className="pre ann-body">{a.body}</p>}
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
            <h3 className="section-title">รายชื่อผู้รับ</h3>
            {!receipts ? (
              <Loading />
            ) : (
              <ul className="receipts">
                {receipts.map((r) => {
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
