import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CalendarClock, Check, ListChecks, MessageSquare, Plus, Search, SendHorizontal, UserRound, X } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { api, errorMessage, tasks, type Member, type Task, type TaskPriority, type TaskStatus } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { dueLabel, groupTasks, taskCounts } from '../lib/taskview';
import { formatDate, formatTime, fromLocalInput, toLocalInput } from '../lib/time';
import { useOrg } from './Layout';
import { Loading } from './Loading';

export const statusText: Record<TaskStatus, string> = { todo: 'ต้องทำ', doing: 'กำลังทำ', done: 'เสร็จแล้ว', cancelled: 'ยกเลิก' };
const statusChip: Record<TaskStatus, string> = { todo: 'pending', doing: 'soon', done: 'accepted', cancelled: 'ended' };
export const priorityText: Record<TaskPriority, string> = { normal: 'ปกติ', high: 'สำคัญ', urgent: 'ด่วน' };

function useMembers(orgId?: string) {
  const [m, setM] = useState<Member[]>([]);
  useEffect(() => {
    if (orgId) api.members(orgId).then(setM).catch(() => undefined);
  }, [orgId]);
  return m;
}

/** Task form used on the tasks page and from a chat message. */
export function TaskForm({
  orgId,
  initial,
  messageId,
  onDone,
  onCancel,
}: {
  orgId: string;
  initial?: { title?: string; description?: string; assigneeId?: string };
  messageId?: string;
  onDone: (t: Task) => void;
  onCancel: () => void;
}) {
  const { user } = useSession();
  const members = useMembers(orgId);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [assignee, setAssignee] = useState(initial?.assigneeId ?? user?.id ?? '');
  const [due, setDue] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const dueAt = due ? fromLocalInput(due) : null;
      onDone(await tasks.create({ orgId, title: title.trim(), description: messageId && !description ? undefined : description, assigneeId: assignee, dueAt, priority, messageId }));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit}>
      <label>
        ชื่องาน
        <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      <label>
        รายละเอียด
        <textarea rows={3} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={messageId ? 'เว้นว่างเพื่อใช้ข้อความแชต' : ''} />
      </label>
      <div className="grid2">
        <label>
          ผู้รับผิดชอบ
          <select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
                {m.userId === user?.id ? ' (ฉัน)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          กำหนดส่ง
          <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
      </div>
      <label>
        ความสำคัญ
        <select value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
          {Object.entries(priorityText).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          ยกเลิก
        </button>
        <button className="btn primary" disabled={busy || !title.trim()}>
          สร้างงาน
        </button>
      </div>
    </form>
  );
}

type Quick = 'all' | 'todo' | 'doing' | 'overdue';

export function TasksPage() {
  const { org } = useOrg();
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') ?? 'assigned';
  const status = params.get('status') ?? 'open';
  const openId = params.get('open');
  const [list, setList] = useState<Task[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [quick, setQuick] = useState<Quick>('all');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const admin = org && (org.myRole === 'owner' || org.myRole === 'admin');

  const load = useCallback(() => {
    if (org)
      tasks
        .list(org.id, view, status)
        .then((l) => {
          setList(l);
          setNow(Date.now());
        })
        .catch((e) => setError(errorMessage(e)));
  }, [org, view, status]);
  useEffect(load, [load]);
  useEffect(() => subscribe((ev) => ev.type === 'task.updated' && load()), [load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  const set = (k: string, v: string | null) => {
    const p = new URLSearchParams(params);
    if (v === null) p.delete(k);
    else p.set(k, v);
    setParams(p);
  };

  async function toggleDone(t: Task) {
    setError('');
    try {
      await tasks.update(t.id, { status: t.status === 'done' ? 'todo' : 'done' });
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  if (!org) return null;
  const counts = taskCounts(list ?? []);
  const term = q.trim().toLowerCase();
  const shown = (list ?? []).filter(
    (t) =>
      (quick === 'all' || (quick === 'overdue' ? t.overdue : t.status === quick)) &&
      (!term || t.title.toLowerCase().includes(term) || t.assigneeName.toLowerCase().includes(term) || t.creatorName.toLowerCase().includes(term)),
  );
  const groups = status === 'open' ? groupTasks(shown, now) : [{ key: 'none', label: '', items: shown }];
  const quickItems: { key: Quick; label: string; n: number; tone: string }[] = [
    { key: 'all', label: 'ทั้งหมด', n: counts.all, tone: 'brand' },
    { key: 'todo', label: 'ต้องทำ', n: counts.todo, tone: '' },
    { key: 'doing', label: 'กำลังทำ', n: counts.doing, tone: 'wait' },
    { key: 'overdue', label: 'เลยกำหนด', n: counts.overdue, tone: 'off' },
  ];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>งาน</h1>
          <p className="muted small">ติดตามงานที่ได้รับมอบหมาย และงานที่คุณสั่ง</p>
        </div>
        <button className="btn primary" onClick={() => setCreating(true)}>
          <Plus size={18} aria-hidden />
          งานใหม่
        </button>
      </div>
      <div className="task-toolbar">
        <div className="seg" role="tablist">
          {[
            ['assigned', 'มอบให้ฉัน'],
            ['created', 'ที่ฉันสั่ง'],
            ...(admin ? [['all', 'ทั้งองค์กร']] : []),
          ].map(([k, label]) => (
            <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'active' : ''} onClick={() => set('view', k)}>
              {label}
            </button>
          ))}
        </div>
        <select aria-label="สถานะงาน" value={status} onChange={(e) => set('status', e.target.value)}>
          <option value="open">ยังไม่เสร็จ</option>
          <option value="closed">เสร็จ/ยกเลิก</option>
          <option value="">ทั้งหมด</option>
        </select>
      </div>
      {status === 'open' && list && list.length > 0 && (
        <div className="pills" role="group" aria-label="กรองงาน">
          {quickItems.map((x) => (
            <button key={x.key} className={'pill count ' + x.tone + (quick === x.key ? ' on' : '')} aria-pressed={quick === x.key} onClick={() => setQuick(x.key)}>
              {x.label}
              <span className="pill-n">{x.n}</span>
            </button>
          ))}
        </div>
      )}
      {list && list.length > 5 && (
        <label className="search">
          <span className="sr-only">ค้นหางาน</span>
          <Search size={18} aria-hidden />
          <input type="search" aria-label="ค้นหางาน" placeholder="ค้นหาชื่องานหรือชื่อคน" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      )}
      {error && <p className="error">{error}</p>}
      {!list && !error && <Loading />}
      {list && shown.length === 0 && (
        <div className="empty-state card">
          <ListChecks size={40} aria-hidden />
          <p>{list.length === 0 ? (status === 'open' ? 'ไม่มีงานค้าง เยี่ยมมาก!' : 'ไม่มีงาน') : 'ไม่พบงานที่ตรงกับตัวกรอง'}</p>
          {list.length === 0 && status === 'open' && (
            <button className="btn" onClick={() => setCreating(true)}>
              <Plus size={16} aria-hidden />
              สร้างงานใหม่
            </button>
          )}
        </div>
      )}
      {groups
        .filter((g) => g.items.length > 0)
        .map((g) => (
          <section key={g.key} className="task-group">
            {g.label && (
              <h3 className={'task-group-title ' + g.key}>
                {g.label} <span className="muted">{g.items.length}</span>
              </h3>
            )}
            <ul className="task-list card">
              {g.items.map((t) => {
                const mine = t.assigneeId === user?.id || t.creatorId === user?.id || admin;
                const closed = t.status === 'done' || t.status === 'cancelled';
                return (
                  <li key={t.id} className={'task-row' + (t.overdue ? ' overdue' : '') + (closed ? ' closed' : '') + ' prio-' + t.priority}>
                    {mine && t.status !== 'cancelled' ? (
                      <button
                        className={'task-check' + (t.status === 'done' ? ' on' : '')}
                        aria-label={(t.status === 'done' ? 'เปิดงานอีกครั้ง: ' : 'ทำเครื่องหมายว่าเสร็จ: ') + t.title}
                        onClick={() => toggleDone(t)}
                      >
                        <Check size={14} aria-hidden />
                      </button>
                    ) : (
                      <span className="task-check ghost" aria-hidden />
                    )}
                    <button className="row-main link-like" onClick={() => set('open', t.id)}>
                      <span className="row-title">
                        {t.priority !== 'normal' && <span className={'prio ' + t.priority}>{priorityText[t.priority]}</span>} {t.title}
                      </span>
                      <span className="task-meta small">
                        <span>
                          <UserRound size={13} aria-hidden />
                          {view === 'assigned' ? `จาก ${t.creatorName}` : `ถึง ${t.assigneeName}`}
                        </span>
                        {t.dueAt && (
                          <span className={t.overdue ? 'due late' : 'due'}>
                            <CalendarClock size={13} aria-hidden />
                            {closed ? `${formatDate(t.dueAt)} ${formatTime(t.dueAt)}` : dueLabel(t.dueAt, now)}
                          </span>
                        )}
                        {t.sourceConversationId && (
                          <span>
                            <MessageSquare size={13} aria-hidden />
                            จากแชต
                          </span>
                        )}
                      </span>
                    </button>
                    <span className={'chip ' + statusChip[t.status]}>{statusText[t.status]}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      {creating && (
        <div className="dialog-backdrop" onClick={() => setCreating(false)}>
          <div className="dialog card" role="dialog" aria-label="งานใหม่" onClick={(e) => e.stopPropagation()}>
            <header>
              <h2>งานใหม่</h2>
              <button className="btn ghost small" onClick={() => setCreating(false)} aria-label="ปิด">
                <X size={18} aria-hidden />
              </button>
            </header>
            <TaskForm
              orgId={org.id}
              onCancel={() => setCreating(false)}
              onDone={(t) => {
                setCreating(false);
                load();
                set('open', t.id);
              }}
            />
          </div>
        </div>
      )}
      {openId && <TaskDetail id={openId} onClose={() => set('open', null)} onChanged={load} />}
    </>
  );
}

function TaskDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { user } = useSession();
  const { org } = useOrg();
  const members = useMembers(org?.id);
  const [t, setT] = useState<Task | null>(null);
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(() => tasks.get(id).then(setT).catch((e) => setError(errorMessage(e))), [id]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => subscribe((ev) => ev.type === 'task.updated' && (ev.data as { taskId?: string })?.taskId === id && void load()), [id, load]);

  async function run(fn: () => Promise<Task>) {
    setError('');
    try {
      setT(await fn());
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const admin = org && (org.myRole === 'owner' || org.myRole === 'admin');
  const canEdit = t && (t.creatorId === user?.id || admin);
  const canStatus = t && (canEdit || t.assigneeId === user?.id);
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card task-detail" role="dialog" aria-label="รายละเอียดงาน" onClick={(e) => e.stopPropagation()}>
        <header>
          <div className="task-detail-head">
            {t && (
              <span className="task-detail-chips">
                <span className={'chip ' + statusChip[t.status]}>{statusText[t.status]}</span>
                {t.priority !== 'normal' && <span className={'prio ' + t.priority}>{priorityText[t.priority]}</span>}
              </span>
            )}
            <h2>{t?.title ?? '…'}</h2>
          </div>
          <button className="btn ghost small" onClick={onClose} aria-label="ปิด">
            <X size={18} aria-hidden />
          </button>
        </header>
        {error && <p className="error">{error}</p>}
        {t && (
          <>
            {t.description && <p className="pre">{t.description}</p>}
            {t.sourceConversationId && (
              <Link to={`/chats/${t.sourceConversationId}`} className="small">
                ดูข้อความต้นทางในแชต
              </Link>
            )}
            <dl className="values">
              <div>
                <dt>สั่งโดย</dt>
                <dd>{t.creatorName}</dd>
              </div>
              <div>
                <dt>ผู้รับผิดชอบ</dt>
                <dd>
                  {canEdit ? (
                    <select aria-label="ผู้รับผิดชอบ" value={t.assigneeId} onChange={(e) => run(() => tasks.update(t.id, { assigneeId: e.target.value }))}>
                      {members.map((m) => (
                        <option key={m.userId} value={m.userId}>
                          {m.displayName}
                        </option>
                      ))}
                    </select>
                  ) : (
                    t.assigneeName
                  )}
                </dd>
              </div>
              <div>
                <dt>กำหนดส่ง</dt>
                <dd>
                  {canEdit ? (
                    <input
                      type="datetime-local"
                      aria-label="กำหนดส่ง"
                      value={t.dueAt ? toLocalInput(t.dueAt) : ''}
                      onChange={(e) => run(() => (e.target.value ? tasks.update(t.id, { dueAt: fromLocalInput(e.target.value) }) : tasks.update(t.id, { clearDue: true })))}
                    />
                  ) : t.dueAt ? (
                    `${formatDate(t.dueAt)} ${formatTime(t.dueAt)}`
                  ) : (
                    '—'
                  )}
                  {t.overdue && <span className="chip small declined"> เลยกำหนด</span>}
                </dd>
              </div>
              <div>
                <dt>ความสำคัญ</dt>
                <dd>{priorityText[t.priority]}</dd>
              </div>
            </dl>
            {canStatus && (
              <div className="actions wrap status-row">
                <div className="seg" role="group" aria-label="สถานะ">
                  {(['todo', 'doing', 'done'] as TaskStatus[]).map((s) => (
                    <button key={s} aria-pressed={t.status === s} className={t.status === s ? 'active ' + s : ''} onClick={() => run(() => tasks.update(t.id, { status: s }))}>
                      {s === 'done' && <Check size={15} aria-hidden />}
                      {statusText[s]}
                    </button>
                  ))}
                </div>
                {canEdit && t.status !== 'cancelled' && (
                  <button className="btn small danger" onClick={() => window.confirm('ยกเลิกงานนี้?') && run(() => tasks.update(t.id, { status: 'cancelled' }))}>
                    ยกเลิกงาน
                  </button>
                )}
              </div>
            )}
            <h3 className="section-title">ความคืบหน้าและความเห็น</h3>
            <ul className="timeline">
              {t.comments?.map((c) => (
                <li key={c.id} className={c.userName ? 'by-person' : 'by-system'}>
                  <span className="tl-dot" aria-hidden />
                  <div>
                    {c.userName ? (
                      <>
                        <strong>{c.userName}</strong> <span className="muted small">{formatDate(c.createdAt)} {formatTime(c.createdAt)}</span>
                        <div className="pre tl-body">{c.body}</div>
                      </>
                    ) : (
                      <>
                        <span className="muted">{c.body}</span> <span className="muted small">· {formatDate(c.createdAt)} {formatTime(c.createdAt)}</span>
                      </>
                    )}
                  </div>
                </li>
              ))}
              {!t.comments?.length && <li className="by-system muted small">ยังไม่มีความเคลื่อนไหว</li>}
            </ul>
            <form
              className="row-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (comment.trim()) void run(() => tasks.comment(t.id, comment.trim())).then(() => setComment(''));
              }}
            >
              <input placeholder="อัปเดตความคืบหน้า…" aria-label="เพิ่มความเห็นงาน" value={comment} onChange={(e) => setComment(e.target.value)} />
              <button className="btn primary" disabled={!comment.trim()}>
                <SendHorizontal size={16} aria-hidden />
                ส่ง
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
