import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Check, ChevronLeft, ChevronRight, Clock, CornerUpLeft, FileText, Inbox, Send, Settings2, X } from 'lucide-react';
import { api, approvals, errorMessage, type Approval, type ApprovalStatus, type ApprovalTemplate, type FormField, type Member, type StepDef } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';
import { avatarColor, listTime } from '../lib/chatview';
import { stepState, statusTone, type StepState } from '../lib/approvalview';
import { Avatar } from './Avatar';
import { useOrg } from './Layout';

export const statusLabel: Record<ApprovalStatus, string> = {
  pending: 'รออนุมัติ',
  approved: 'อนุมัติแล้ว',
  rejected: 'ไม่อนุมัติ',
  returned: 'ส่งกลับแก้ไข',
  withdrawn: 'ถอนคำขอ',
};
const decisionTone: Record<string, string> = { approved: 'ok', rejected: 'off', returned: 'brand', pending: 'mute' };
const modeLabel = (m: string) => (m === 'all' ? 'ทุกคนต้องอนุมัติ' : 'คนใดคนหนึ่งอนุมัติ');
const emptyText: Record<string, string> = {
  todo: 'ไม่มีคำขอรอคุณอนุมัติ',
  mine: 'คุณยังไม่ได้ส่งคำขอ เลือกแม่แบบด้านบนเพื่อเริ่ม',
  done: 'ยังไม่มีคำขอที่คุณพิจารณาแล้ว',
  cc: 'ยังไม่มีคำขอที่ส่งสำเนาถึงคุณ',
  all: 'ยังไม่มีคำขอในองค์กร',
};

/** The template's emoji (or a document icon) on a soft tile of its own colour. */
function TemplateIcon({ icon, name }: { icon: string; name: string }) {
  return (
    <span className="template-icon" style={{ '--c': avatarColor(name) } as React.CSSProperties} aria-hidden>
      {icon || <FileText size={20} />}
    </span>
  );
}

function StepDot({ state, n }: { state: StepState; n: number }) {
  const icon = { approved: <Check size={15} />, rejected: <X size={15} />, returned: <CornerUpLeft size={14} />, current: <Clock size={14} />, upcoming: n }[state];
  return (
    <span className="step-dot" aria-hidden>
      {icon}
    </span>
  );
}
const actionLabel: Record<string, string> = {
  submitted: 'ส่งคำขอ',
  resubmitted: 'แก้ไขและส่งใหม่',
  approved: 'อนุมัติ',
  rejected: 'ไม่อนุมัติ',
  returned: 'ส่งกลับให้แก้ไข',
  withdrawn: 'ถอนคำขอ',
  comment: 'ความเห็น',
};

const boxes = [
  { key: 'todo', label: 'รออนุมัติ' },
  { key: 'mine', label: 'ที่ฉันส่ง' },
  { key: 'done', label: 'ดำเนินการแล้ว' },
  { key: 'cc', label: 'สำเนาถึงฉัน' },
];

function useMembers(orgId: string | undefined) {
  const [members, setMembers] = useState<Member[]>([]);
  useEffect(() => {
    if (orgId) api.members(orgId).then(setMembers).catch(() => undefined);
  }, [orgId]);
  return members;
}

/** Approval inboxes and "new request" template picker. */
export function ApprovalsPage() {
  const { org } = useOrg();
  const [params, setParams] = useSearchParams();
  const box = params.get('box') ?? 'todo';
  const [items, setItems] = useState<Approval[] | null>(null);
  const [templates, setTemplates] = useState<ApprovalTemplate[]>([]);
  const [todo, setTodo] = useState(0);
  const [error, setError] = useState('');
  const admin = org && (org.myRole === 'owner' || org.myRole === 'admin');

  const load = useCallback(() => {
    if (!org) return;
    approvals
      .list(org.id, box)
      .then(setItems)
      .catch((e) => setError(errorMessage(e)));
    approvals
      .list(org.id, 'todo')
      .then((l) => setTodo(l.length))
      .catch(() => undefined);
  }, [org, box]);
  useEffect(load, [load]);
  useEffect(() => subscribe((ev) => ev.type === 'approval.updated' && load()), [load]);
  useEffect(() => {
    if (org) approvals.templates(org.id).then(setTemplates).catch((e) => setError(errorMessage(e)));
  }, [org]);

  const icons = new Map(templates.map((t) => [t.id, t.icon]));
  const tabs = [...boxes, ...(admin ? [{ key: 'all', label: 'ทั้งหมด' }] : [])];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>อนุมัติ</h1>
          <p className="muted small page-sub">ส่งคำขอ ติดตามสถานะ และพิจารณาคำขอของทีม</p>
        </div>
        {admin && (
          <Link className="btn ghost" to="/approvals/templates">
            <Settings2 size={16} aria-hidden /> จัดการแม่แบบ
          </Link>
        )}
      </div>
      <section className="appr-new">
        <h2 className="section-title">ส่งคำขอใหม่</h2>
        <div className="template-grid">
          {templates.map((t) => (
            <Link key={t.id} to={`/approvals/new/${t.id}`} className="template-card card">
              <TemplateIcon icon={t.icon} name={t.name} />
              <span className="template-text">
                <strong>{t.name}</strong>
                {t.description && <span className="muted small">{t.description}</span>}
              </span>
              <ChevronRight size={18} className="template-go" aria-hidden />
            </Link>
          ))}
          {templates.length === 0 && <p className="muted small">ยังไม่มีแม่แบบ{admin ? ' กด "จัดการแม่แบบ" เพื่อสร้าง' : ''}</p>}
        </div>
      </section>
      <div className="seg appr-boxes" role="tablist" aria-label="กล่องคำขอ">
        {tabs.map((b) => (
          <button key={b.key} role="tab" aria-selected={box === b.key} className={box === b.key ? 'active' : ''} onClick={() => setParams({ box: b.key })}>
            {b.label}
            {b.key === 'todo' && todo > 0 && <span className="box-count">{todo}</span>}
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {items === null && !error && <p className="muted">กำลังโหลด…</p>}
      {items && items.length === 0 && (
        <div className="empty-state card">
          <Inbox size={34} aria-hidden />
          <p>{emptyText[box] ?? 'ไม่มีรายการ'}</p>
        </div>
      )}
      <ul className="appr-list">
        {items?.map((a) => (
          <li key={a.id}>
            <Link to={`/approvals/${a.id}`} className={'card appr-row' + (a.myTurn || box === 'todo' ? ' my-turn' : '')}>
              <TemplateIcon icon={(a.templateId && icons.get(a.templateId)) || ''} name={a.templateName || a.title} />
              <span className="appr-main">
                <span className="appr-title">
                  <strong>{a.title}</strong>
                  {(a.myTurn || box === 'todo') && <span className="sbadge brand">ถึงคิวคุณ</span>}
                </span>
                {a.summary && <span className="muted small ellipsis">{a.summary}</span>}
                <span className="appr-meta muted small">
                  <span className={'sbadge appr-status-inline ' + statusTone[a.status]}>{statusLabel[a.status]}</span>
                  ส่งเมื่อ {listTime(a.createdAt)}
                </span>
              </span>
              <span className={'sbadge appr-status-side ' + statusTone[a.status]}>{statusLabel[a.status]}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function FieldInput({ f, value, onChange }: { f: FormField; value: string; onChange: (v: string) => void }) {
  switch (f.type) {
    case 'textarea':
      return <textarea rows={3} required={f.required} value={value} onChange={(e) => onChange(e.target.value)} maxLength={4000} />;
    case 'number':
    case 'money':
      return <input type="number" min={0} step={f.type === 'money' ? '0.01' : 'any'} required={f.required} value={value} onChange={(e) => onChange(e.target.value)} />;
    case 'date':
      return <input type="date" required={f.required} value={value} onChange={(e) => onChange(e.target.value)} />;
    case 'select':
      return (
        <select required={f.required} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">— เลือก —</option>
          {f.options?.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    default:
      return <input required={f.required} value={value} onChange={(e) => onChange(e.target.value)} maxLength={500} />;
  }
}

function FormFields({ fields, form, onChange }: { fields: FormField[]; form: Record<string, string>; onChange: (f: Record<string, string>) => void }) {
  return (
    <>
      {fields.map((f) => (
        <label key={f.key}>
          <span className="field-label">
            {f.label}
            {f.required && (
              <span className="req" aria-hidden>
                {' '}
                *
              </span>
            )}
          </span>
          <FieldInput f={f} value={form[f.key] ?? ''} onChange={(v) => onChange({ ...form, [f.key]: v })} />
        </label>
      ))}
    </>
  );
}

function PeoplePicker({ members, value, onChange, exclude, label }: { members: Member[]; value: string[]; onChange: (v: string[]) => void; exclude?: string; label: string }) {
  const [adding, setAdding] = useState('');
  const byId = new Map(members.map((m) => [m.userId, m]));
  return (
    <div className="people-picker">
      <div className="chips">
        {value.map((id) => (
          <span key={id} className="person-chip">
            <Avatar name={byId.get(id)?.displayName ?? '?'} size="sm" />
            {byId.get(id)?.displayName ?? id}
            <button type="button" aria-label={`เอา ${byId.get(id)?.displayName} ออก`} onClick={() => onChange(value.filter((v) => v !== id))}>
              <X size={13} aria-hidden />
            </button>
          </span>
        ))}
      </div>
      <select
        aria-label={label}
        value={adding}
        onChange={(e) => {
          if (e.target.value) onChange([...value, e.target.value]);
          setAdding('');
        }}
      >
        <option value="">+ {label}</option>
        {members
          .filter((m) => m.userId !== exclude && !value.includes(m.userId))
          .map((m) => (
            <option key={m.userId} value={m.userId}>
              {m.displayName}
            </option>
          ))}
      </select>
    </div>
  );
}

function StepsEditor({ steps, onChange, members, exclude }: { steps: StepDef[]; onChange: (s: StepDef[]) => void; members: Member[]; exclude?: string }) {
  const set = (i: number, patch: Partial<StepDef>) => onChange(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="steps-editor">
      {steps.map((s, i) => (
        <fieldset key={i}>
          <legend>ขั้นที่ {i + 1}</legend>
          <div className="row-form">
            <input aria-label={`ชื่อขั้นที่ ${i + 1}`} value={s.name} placeholder="เช่น หัวหน้างาน" onChange={(e) => set(i, { name: e.target.value })} />
            <select aria-label={`วิธีอนุมัติขั้นที่ ${i + 1}`} value={s.mode} onChange={(e) => set(i, { mode: e.target.value as 'any' | 'all' })}>
              <option value="any">คนใดคนหนึ่งอนุมัติ</option>
              <option value="all">ทุกคนต้องอนุมัติ</option>
            </select>
            <button type="button" className="btn ghost small" onClick={() => onChange(steps.filter((_, j) => j !== i))}>
              ลบขั้น
            </button>
          </div>
          <PeoplePicker members={members} value={s.approverIds} exclude={exclude} onChange={(v) => set(i, { approverIds: v })} label={`เพิ่มผู้อนุมัติขั้นที่ ${i + 1}`} />
        </fieldset>
      ))}
      <button type="button" className="btn small" onClick={() => onChange([...steps, { name: '', mode: 'any', approverIds: [] }])}>
        + เพิ่มขั้นอนุมัติ
      </button>
    </div>
  );
}

/** New request from a template. */
export function NewApprovalPage() {
  const { tid = '' } = useParams();
  const { org } = useOrg();
  const { user } = useSession();
  const navigate = useNavigate();
  const members = useMembers(org?.id);
  const [tpl, setTpl] = useState<ApprovalTemplate | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [steps, setSteps] = useState<StepDef[]>([{ name: 'ผู้อนุมัติ', mode: 'any', approverIds: [] }]);
  const [cc, setCc] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (org) approvals.templates(org.id).then((l) => setTpl(l.find((t) => t.id === tid) ?? null)).catch((e) => setError(errorMessage(e)));
  }, [org, tid]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!tpl) return;
    setBusy(true);
    setError('');
    try {
      const a = await approvals.create({ templateId: tpl.id, form, steps: tpl.steps.length ? undefined : steps, cc });
      navigate(`/approvals/${a.id}`, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (!tpl) return error ? <p className="error">{error}</p> : <p className="muted">กำลังโหลด…</p>;
  const byId = new Map(members.map((m) => [m.userId, m.displayName]));
  return (
    <form className="card form appr-form" onSubmit={submit}>
      <div className="appr-form-head">
        <TemplateIcon icon={tpl.icon} name={tpl.name} />
        <div>
          <h1>{tpl.name}</h1>
          {tpl.description && <p className="muted small">{tpl.description}</p>}
        </div>
      </div>
      <FormFields fields={tpl.fields} form={form} onChange={setForm} />
      <h2 className="section-title">สายอนุมัติ</h2>
      {tpl.steps.length > 0 ? (
        <ol className="appr-chain">
          {tpl.steps.map((s, i) => (
            <li key={i} className="step upcoming">
              <StepDot state="upcoming" n={i + 1} />
              <div className="step-body">
                <div className="step-head">
                  <strong>{s.name}</strong> <span className="muted small">{modeLabel(s.mode)}</span>
                </div>
                <div className="chips">
                  {s.approverIds.map((id) => (
                    <span key={id} className="person-chip">
                      <Avatar name={byId.get(id) ?? '?'} size="sm" />
                      {byId.get(id) ?? '…'}
                    </span>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <StepsEditor steps={steps} onChange={setSteps} members={members} exclude={user?.id} />
      )}
      <h2 className="section-title">สำเนาถึง (ถ้ามี)</h2>
      <PeoplePicker members={members} value={cc} onChange={setCc} exclude={user?.id} label="เพิ่มผู้รับสำเนา" />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <Link className="btn ghost" to="/approvals?box=mine">
          ยกเลิก
        </Link>
        <button className="btn primary" disabled={busy}>
          ส่งคำขอ
        </button>
      </div>
    </form>
  );
}

const fmtValue = (f: FormField, v: string | undefined) =>
  !v ? '—' : f.type === 'money' ? Number(v).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' บาท' : f.type === 'date' ? formatDate(new Date(v + 'T00:00:00').getTime()) : v;

/** Request detail: values, chain, timeline and the actions allowed to the viewer. */
export function ApprovalDetailPage() {
  const { id = '' } = useParams();
  const { user } = useSession();
  const [a, setA] = useState<Approval | null>(null);
  const [comment, setComment] = useState('');
  const [editForm, setEditForm] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => approvals.get(id).then(setA).catch((e) => setError(errorMessage(e))), [id]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => subscribe((ev) => ev.type === 'approval.updated' && (ev.data as { approvalId?: string })?.approvalId === id && void load()), [id, load]);

  async function run(fn: () => Promise<Approval>) {
    setBusy(true);
    setError('');
    try {
      setA(await fn());
      setComment('');
      setEditForm(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (!a) return error ? <p className="error">{error}</p> : <p className="muted">กำลังโหลด…</p>;
  const mine = a.requesterId === user?.id;
  const open = a.status === 'pending' || a.status === 'returned';

  return (
    <article className="card detail approval">
      <div className="page-head appr-head">
        <div className="appr-head-main">
          <TemplateIcon icon="" name={a.templateName || a.title} />
          <div>
            <h1>{a.title}</h1>
            <p className="muted small">
              ส่งเมื่อ {formatDate(a.createdAt)} {formatTime(a.createdAt)}
              {a.finishedAt && ` · สิ้นสุด ${formatDate(a.finishedAt)} ${formatTime(a.finishedAt)}`}
            </p>
          </div>
        </div>
        <span className={'sbadge appr-status ' + statusTone[a.status]}>{statusLabel[a.status]}</span>
      </div>

      {editForm ? (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => approvals.resubmit(a.id, editForm));
          }}
        >
          <FormFields fields={a.fields ?? []} form={editForm} onChange={setEditForm} />
          <div className="actions">
            <button type="button" className="btn ghost" onClick={() => setEditForm(null)}>
              ยกเลิก
            </button>
            <button className="btn primary" disabled={busy}>
              ส่งใหม่
            </button>
          </div>
        </form>
      ) : (
        <dl className="values appr-values">
          {a.fields?.map((f) => (
            <div key={f.key}>
              <dt>{f.label}</dt>
              <dd className="pre">{fmtValue(f, a.form?.[f.key])}</dd>
            </div>
          ))}
        </dl>
      )}

      {(a.myTurn || (mine && open)) && (
        <section className={'decision' + (a.myTurn ? ' my-turn' : '')}>
          {a.myTurn ? (
            <div className="decision-title">
              <Clock size={16} aria-hidden /> ถึงคิวคุณพิจารณาคำขอนี้
            </div>
          ) : (
            mine &&
            a.status === 'returned' && (
              <div className="decision-title returned">
                <CornerUpLeft size={16} aria-hidden /> คำขอถูกส่งกลับให้แก้ไข ดูเหตุผลในประวัติด้านล่าง
              </div>
            )
          )}
          <textarea rows={2} placeholder={a.myTurn ? 'ความเห็น (จำเป็นเมื่อไม่อนุมัติหรือส่งกลับ)' : 'ความเห็น'} value={comment} onChange={(e) => setComment(e.target.value)} aria-label="ความเห็น" />
          <div className="actions wrap decision-actions">
            {a.myTurn && (
              <>
                <button className="btn danger" disabled={busy} onClick={() => run(() => approvals.decide(a.id, 'reject', comment))}>
                  <X size={16} aria-hidden /> ไม่อนุมัติ
                </button>
                <button className="btn" disabled={busy} onClick={() => run(() => approvals.decide(a.id, 'return', comment))}>
                  <CornerUpLeft size={16} aria-hidden /> ส่งกลับแก้ไข
                </button>
                <button className="btn primary" disabled={busy} onClick={() => run(() => approvals.decide(a.id, 'approve', comment))}>
                  <Check size={16} aria-hidden /> อนุมัติ
                </button>
              </>
            )}
            {mine && a.status === 'returned' && !editForm && (
              <button className="btn primary" onClick={() => setEditForm({ ...(a.form ?? {}) })}>
                แก้ไขและส่งใหม่
              </button>
            )}
            {mine && open && (
              <button className="btn ghost" disabled={busy} onClick={() => window.confirm('ถอนคำขอนี้?') && run(() => approvals.withdraw(a.id))}>
                ถอนคำขอ
              </button>
            )}
          </div>
        </section>
      )}

      <h2 className="section-title">สายอนุมัติ</h2>
      <ol className="appr-chain">
        <li className="step approved">
          <span className="step-dot" aria-hidden>
            <Send size={13} />
          </span>
          <div className="step-body">
            <div className="step-head">
              <strong>ส่งคำขอ</strong> <span className="muted small">{a.requesterName}</span>
            </div>
          </div>
        </li>
        {a.steps?.map((s) => {
          const st = stepState(s, a.currentStep, a.status);
          return (
            <li key={s.index} className={'step ' + st + (s.index === a.currentStep && a.status === 'pending' ? ' current' : '')}>
              <StepDot state={st} n={s.index + 1} />
              <div className="step-body">
                <div className="step-head">
                  <strong>{s.name}</strong> <span className="muted small">{modeLabel(s.mode)}</span>
                </div>
                <ul className="step-people">
                  {s.approvers.map((p) => (
                    <li key={p.userId}>
                      <Avatar name={p.displayName} size="sm" />
                      <span className="step-person">
                        {p.displayName}
                        {p.decidedAt && (
                          <span className="muted small">
                            {' '}
                            · {formatDate(p.decidedAt)} {formatTime(p.decidedAt)}
                          </span>
                        )}
                      </span>
                      <span className={'sbadge ' + (decisionTone[p.decision] ?? 'mute')}>{p.decision === 'pending' ? 'รอ' : statusLabel[p.decision as ApprovalStatus] ?? p.decision}</span>
                      {p.comment && <div className="pre tl-body step-comment">{p.comment}</div>}
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          );
        })}
      </ol>
      {a.cc && a.cc.length > 0 && (
        <div className="appr-cc">
          <span className="muted small">สำเนาถึง</span>
          <div className="chips">
            {a.cc.map((c) => (
              <span key={c.userId} className="person-chip">
                <Avatar name={c.displayName} size="sm" />
                {c.displayName}
              </span>
            ))}
          </div>
        </div>
      )}

      <h2 className="section-title">ประวัติและความเห็น</h2>
      <ul className="timeline">
        {a.events?.map((e, i) => (
          <li key={i} className={e.actorId ? 'by-person' : 'by-system'}>
            <span className="tl-dot" aria-hidden />
            <div>
              <strong>{e.actorName}</strong> {actionLabel[e.action] ?? e.action}{' '}
              <span className="muted small">
                · {formatDate(e.createdAt)} {formatTime(e.createdAt)}
              </span>
              {e.detail && <div className="pre tl-body">{e.detail}</div>}
            </div>
          </li>
        ))}
      </ul>
      <form
        className="row-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (comment.trim()) void run(() => approvals.comment(a.id, comment.trim()));
        }}
      >
        {!(a.myTurn || (mine && open)) && <input placeholder="เพิ่มความเห็น" value={comment} onChange={(e) => setComment(e.target.value)} aria-label="เพิ่มความเห็น" />}
        <button className="btn small" disabled={busy || !comment.trim()}>
          ส่งความเห็น
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

/** Admin: define templates (fields and approval chain). */
export function ApprovalTemplatesPage() {
  const { org } = useOrg();
  const members = useMembers(org?.id);
  const [list, setList] = useState<ApprovalTemplate[] | null>(null);
  const [editing, setEditing] = useState<Partial<ApprovalTemplate> | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    if (org) approvals.templates(org.id, true).then(setList).catch((e) => setError(errorMessage(e)));
  }, [org]);
  useEffect(load, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!org || !editing) return;
    setError('');
    try {
      if (editing.id) await approvals.updateTemplate(editing.id, editing);
      else await approvals.createTemplate(org.id, editing);
      setEditing(null);
      load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (editing) {
    const fields = editing.fields ?? [];
    const setField = (i: number, patch: Partial<FormField>) => setEditing({ ...editing, fields: fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
    return (
      <form className="card form" onSubmit={save}>
        <h1>{editing.id ? 'แก้ไขแม่แบบ' : 'แม่แบบใหม่'}</h1>
        <div className="row-form">
          <input aria-label="ไอคอน" className="icon-input" value={editing.icon ?? ''} maxLength={4} onChange={(e) => setEditing({ ...editing, icon: e.target.value })} />
          <input aria-label="ชื่อแม่แบบ" placeholder="ชื่อแม่แบบ" required value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
        </div>
        <input aria-label="คำอธิบาย" placeholder="คำอธิบาย" value={editing.description ?? ''} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
        <h2 className="section-title">ช่องข้อมูล</h2>
        {fields.map((f, i) => (
          <fieldset key={i}>
            <legend>ช่องที่ {i + 1}</legend>
            <div className="row-form">
              <input aria-label={`ชื่อช่องที่ ${i + 1}`} required placeholder="ชื่อช่อง" value={f.label} onChange={(e) => setField(i, { label: e.target.value })} />
              <select aria-label={`ชนิดช่องที่ ${i + 1}`} value={f.type} onChange={(e) => setField(i, { type: e.target.value as FormField['type'] })}>
                <option value="text">ข้อความสั้น</option>
                <option value="textarea">ข้อความยาว</option>
                <option value="number">ตัวเลข</option>
                <option value="money">จำนวนเงิน</option>
                <option value="date">วันที่</option>
                <option value="select">ตัวเลือก</option>
              </select>
              <label className="check">
                <input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} /> จำเป็น
              </label>
              <button type="button" className="btn ghost small" onClick={() => setEditing({ ...editing, fields: fields.filter((_, j) => j !== i) })}>
                ลบ
              </button>
            </div>
            {f.type === 'select' && (
              <input
                aria-label={`ตัวเลือกช่องที่ ${i + 1}`}
                placeholder="ตัวเลือก คั่นด้วย ,"
                value={(f.options ?? []).join(',')}
                onChange={(e) => setField(i, { options: e.target.value.split(',') })}
              />
            )}
          </fieldset>
        ))}
        <button type="button" className="btn small" onClick={() => setEditing({ ...editing, fields: [...fields, { key: '', label: '', type: 'text', required: false }] })}>
          + เพิ่มช่องข้อมูล
        </button>
        <h2 className="section-title">สายอนุมัติ (เว้นว่าง = ผู้ขอเลือกผู้อนุมัติเอง)</h2>
        <StepsEditor steps={editing.steps ?? []} onChange={(s) => setEditing({ ...editing, steps: s })} members={members} />
        <h2 className="section-title">สำเนาถึงทุกครั้ง</h2>
        <PeoplePicker members={members} value={editing.cc ?? []} onChange={(v) => setEditing({ ...editing, cc: v })} label="เพิ่มผู้รับสำเนา" />
        {editing.id && (
          <label className="check">
            <input type="checkbox" checked={!!editing.archived} onChange={(e) => setEditing({ ...editing, archived: e.target.checked })} /> ปิดใช้งานแม่แบบนี้
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={() => setEditing(null)}>
            ยกเลิก
          </button>
          <button className="btn primary">บันทึก</button>
        </div>
      </form>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>แม่แบบการอนุมัติ</h1>
        <button className="btn primary" onClick={() => setEditing({ name: '', icon: '📝', description: '', fields: [{ key: '', label: '', type: 'text', required: true }], steps: [], cc: [] })}>
          + แม่แบบใหม่
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      <ul className="list">
        {list?.map((t) => (
          <li key={t.id} className="card row">
            <TemplateIcon icon={t.icon} name={t.name} />
            <span className="row-main">
              <span className="row-title">
                {t.name} {t.archived && <span className="sbadge mute">ปิดใช้งาน</span>}
              </span>
              <span className="muted small">
                {t.fields.length} ช่อง · {t.steps.length ? `${t.steps.length} ขั้นอนุมัติ` : 'ผู้ขอเลือกผู้อนุมัติ'}
              </span>
            </span>
            <button className="btn small" onClick={() => setEditing(structuredClone(t))}>
              แก้ไข
            </button>
          </li>
        ))}
      </ul>
      <Link to="/approvals" className="back-link">
        <ChevronLeft size={16} aria-hidden /> กลับไปหน้าอนุมัติ
      </Link>
    </>
  );
}
