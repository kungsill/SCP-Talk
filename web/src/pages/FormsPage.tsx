import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Archive,
  ArrowUp,
  CheckCircle2,
  ChevronLeft,
  ClipboardList,
  Copy,
  Download,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Search,
  Table2,
  Trash2,
  Users,
} from 'lucide-react';
import { Avatar } from './Avatar';
import { listTime } from '../lib/chatview';
import { api, errorMessage, type FormField, type Member } from '../lib/api';
import { forms, type Survey, type SurveyInput, type SurveyMember, type SurveyResults, type SurveyStatus } from '../lib/forms';
import { useOrg } from './Layout';
import { saveBlob } from '../lib/download';

const statusNames: Record<SurveyStatus, string> = {
  draft: 'ฉบับร่าง',
  open: 'เปิดรับคำตอบ',
  closed: 'ปิดรับคำตอบ',
  archived: 'เก็บเข้าคลัง',
};
const statusTone: Record<SurveyStatus, string> = {
  draft: 'mute',
  open: 'ok',
  closed: 'wait',
  archived: 'mute',
};
const fieldNames: Record<FormField['type'], string> = {
  text: 'ข้อความสั้น',
  textarea: 'ข้อความยาว',
  number: 'ตัวเลข',
  money: 'จำนวนเงิน',
  date: 'วันที่',
  select: 'ตัวเลือก',
};
const question = (): FormField => ({
  key: 'f_' + crypto.randomUUID(),
  label: '',
  type: 'text',
  required: true,
});
function inputFrom(form: Survey, members: SurveyMember[]): SurveyInput {
  return {
    title: form.title,
    description: form.description,
    fields: form.fields,
    status: form.status,
    audience: form.audience,
    allowMultiple: form.allowMultiple,
    members,
  };
}

export function FormsPage() {
  const { org } = useOrg();
  const [items, setItems] = useState<Survey[]>([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!org) return;
    let live = true;
    forms
      .list(org.id)
      .then((data) => {
        if (live) setItems(data);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [org]);
  const [filter, setFilter] = useState<'all' | 'todo' | 'mine'>('all');
  const todo = items.filter((f) => f.canSubmit).length;
  const shown = items
    .filter((f) => f.title.toLowerCase().includes(q.toLowerCase()))
    .filter((f) => (filter === 'todo' ? f.canSubmit : filter === 'mine' ? f.role === 'manager' : true))
    .sort((a, b) => Number(b.canSubmit) - Number(a.canSubmit) || b.updatedAt - a.updatedAt);
  return (
    <section className="docs-page">
      <header className="page-head">
        <div>
          <h1>ฟอร์ม</h1>
          <p className="muted small page-sub">แบบสำรวจและแบบฟอร์มภายในองค์กร ผู้ตอบต้องเข้าสู่ระบบ</p>
        </div>
        <Link className="btn primary" to="/forms/new">
          <Plus size={16} aria-hidden /> สร้างฟอร์ม
        </Link>
      </header>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="forms-tools">
        <div className="seg" role="tablist" aria-label="กรองฟอร์ม">
          {(
            [
              ['all', 'ทั้งหมด'],
              ['todo', 'รอฉันตอบ'],
              ['mine', 'ที่ฉันจัดการ'],
            ] as const
          ).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>
              {label}
              {k === 'todo' && todo > 0 && <span className="box-count">{todo}</span>}
            </button>
          ))}
        </div>
        <label className="search">
          <Search size={18} aria-hidden />
          <input type="search" aria-label="ค้นหาฟอร์ม" placeholder="ค้นหาชื่อฟอร์ม" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>
      <ul className="doc-list">
        {shown.map((f) => (
          <li key={f.id}>
            <Link className={'card doc-row survey-card' + (f.canSubmit ? ' todo' : '')} to={'/forms/' + f.id}>
              <span className="doc-icon form-icon" aria-hidden>
                <ClipboardList size={20} />
              </span>
              <span className="doc-main">
                <strong className="doc-title">{f.title}</strong>
                {f.description && <span className="muted small doc-snippet">{f.description}</span>}
                <span className="doc-meta muted small">
                  {f.role !== 'respondent' ? `${f.responseCount} คำตอบ` : f.myResponseCount ? `คุณส่งแล้ว ${f.myResponseCount} ครั้ง` : 'ยังไม่ได้ตอบ'} ·{' '}
                  {f.audience === 'org' ? 'ทุกคนในองค์กร' : 'เฉพาะคนที่เลือก'} · {f.allowMultiple ? 'ตอบได้หลายครั้ง' : 'ตอบได้คนละครั้ง'} · {listTime(f.updatedAt)}
                </span>
              </span>
              <span className="form-row-end">
                <span className={'sbadge ' + statusTone[f.status]}>{statusNames[f.status]}</span>
                {f.canSubmit && <span className="btn primary small">ตอบฟอร์ม</span>}
              </span>
            </Link>
          </li>
        ))}
        {!shown.length && (
          <li className="empty-state card">
            <ClipboardList size={34} aria-hidden />
            <p>{items.length ? 'ไม่พบฟอร์มที่ตรงกับตัวกรอง' : 'ยังไม่มีฟอร์มที่คุณมีสิทธิ์ดู'}</p>
          </li>
        )}
      </ul>
    </section>
  );
}

export function FormBuilderPage() {
  const { id } = useParams();
  const { org } = useOrg();
  const navigate = useNavigate();
  const [form, setForm] = useState<SurveyInput>({
    title: '',
    description: '',
    fields: [question()],
    status: 'draft',
    audience: 'org',
    allowMultiple: false,
    members: [],
  });
  const [members, setMembers] = useState<Member[]>([]);
  const [count, setCount] = useState(0);
  const [who, setWho] = useState('');
  const [scope, setScope] = useState(org?.id ?? '');
  const [ready, setReady] = useState(!id);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!id) {
      setScope(org?.id ?? '');
      return;
    }
    let live = true;
    setReady(false);
    forms
      .get(id)
      .then((data) => {
        if (!live) return;
        if (data.form.role !== 'manager') throw Error('คุณไม่มีสิทธิ์จัดการฟอร์มนี้');
        setForm(inputFrom(data.form, data.members));
        setCount(data.form.responseCount);
        setScope(data.form.orgId);
        setReady(true);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [id, org?.id]);
  useEffect(() => {
    if (scope)
      api
        .members(scope)
        .then(setMembers)
        .catch((e) => setError(errorMessage(e)));
  }, [scope]);
  function updateField(index: number, patch: Partial<FormField>) {
    setForm({
      ...form,
      fields: form.fields.map((f, i) => (i === index ? { ...f, ...patch } : f)),
    });
  }
  function role(uid: string, role: string) {
    setForm({
      ...form,
      members: [...form.members.filter((m) => m.userId !== uid), ...(role ? [{ userId: uid, role: role as SurveyMember['role'] }] : [])],
    });
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!scope) return;
    setBusy(true);
    setError('');
    try {
      const result = id ? await forms.update(id, form) : await forms.create(scope, form);
      navigate('/forms/' + result.form.id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (!ready)
    return (
      <p className={error ? 'error' : 'muted'} role={error ? 'alert' : undefined}>
        {error || 'กำลังโหลด…'}
      </p>
    );
  return (
    <section className="docs-page form-builder-page">
      <Link to={id ? '/forms/' + id : '/forms'} className="back-link">
        <ChevronLeft size={16} aria-hidden /> กลับฟอร์ม
      </Link>
      <h1>{id ? 'จัดการฟอร์ม' : 'สร้างฟอร์ม'}</h1>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <form className="form survey-builder" onSubmit={save}>
        <div className="card form builder-head">
          <label>
            ชื่อฟอร์ม
            <input required maxLength={80} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <label>
            คำอธิบาย
            <textarea maxLength={300} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </label>
          <label>
            สถานะฟอร์ม
            <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as SurveyStatus })}>
              {Object.entries(statusNames).map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" disabled={count > 0} checked={form.allowMultiple} onChange={(e) => setForm({ ...form, allowMultiple: e.target.checked })} />{' '}
            อนุญาตตอบหลายครั้ง
          </label>
        </div>
        <h2 className="section-title">คำถาม ({form.fields.length})</h2>
        {count > 0 && <p className="muted">ฟอร์มมีคำตอบแล้ว คำถามและนโยบายตอบซ้ำถูกล็อกเพื่อรักษาข้อมูลเดิม หากต้องการเปลี่ยนคำถามให้สร้างฟอร์มใหม่</p>}
        {form.fields.map((field, index) => (
          <fieldset className="card form question-card" key={field.key} disabled={count > 0}>
            <legend className="sr-only">คำถาม {index + 1}</legend>
            <span className="q-num" aria-hidden>
              {index + 1}
            </span>
            <label>
              คำถามที่ {index + 1}
              <input required maxLength={80} value={field.label} onChange={(e) => updateField(index, { label: e.target.value })} />
            </label>
            <label>
              ชนิดคำถามที่ {index + 1}
              <select
                value={field.type}
                onChange={(e) =>
                  updateField(index, {
                    type: e.target.value as FormField['type'],
                    options: e.target.value === 'select' ? (field.options?.length ? field.options : ['ตัวเลือก 1', 'ตัวเลือก 2']) : undefined,
                  })
                }
              >
                {Object.entries(fieldNames).map(([v, n]) => (
                  <option key={v} value={v}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            {field.type === 'select' && (
              <label>
                ตัวเลือกคำถามที่ {index + 1} (บรรทัดละข้อ)
                <textarea required value={(field.options ?? []).join('\n')} onChange={(e) => updateField(index, { options: e.target.value.split('\n') })} />
              </label>
            )}
            <div className="q-foot">
              <label className="check">
                <input type="checkbox" checked={field.required} onChange={(e) => updateField(index, { required: e.target.checked })} /> จำเป็นต้องตอบ
              </label>
              <span className="grow" />
              <button
                type="button"
                className="icon-btn"
                aria-label="เลื่อนขึ้น"
                title="เลื่อนขึ้น"
                disabled={index === 0}
                onClick={() => {
                  const fields = [...form.fields];
                  [fields[index - 1], fields[index]] = [fields[index], fields[index - 1]];
                  setForm({ ...form, fields });
                }}
              >
                <ArrowUp size={17} aria-hidden />
              </button>
              <button
                type="button"
                className="icon-btn danger-text"
                aria-label="ลบคำถาม"
                title="ลบคำถาม"
                disabled={form.fields.length === 1}
                onClick={() =>
                  setForm({
                    ...form,
                    fields: form.fields.filter((_, i) => i !== index),
                  })
                }
              >
                <Trash2 size={17} aria-hidden />
              </button>
            </div>
          </fieldset>
        ))}
        <button
          type="button"
          className="btn add-question"
          disabled={count > 0 || form.fields.length >= 30}
          onClick={() => setForm({ ...form, fields: [...form.fields, question()] })}
        >
          <Plus size={16} aria-hidden />
          เพิ่มคำถาม
        </button>
        <div className="card form">
          <h2 className="builder-sub">
            <Users size={18} aria-hidden /> ผู้ตอบและผู้ดูผล
          </h2>
          <label>
            กลุ่มผู้ตอบ
            <select
              value={form.audience}
              onChange={(e) =>
                setForm({
                  ...form,
                  audience: e.target.value as SurveyInput['audience'],
                })
              }
            >
              <option value="org">สมาชิกองค์กรทั้งหมด</option>
              <option value="selected">เฉพาะคนที่เลือก</option>
            </select>
          </label>
          <p className="muted">
            “ผู้ตอบ” ใช้เมื่อเลือกเฉพาะคน “ผู้ดูผล” อ่านคำตอบทั้งหมดและส่งออกได้ “ผู้จัดการ” แก้ฟอร์มและดูผลได้ เจ้าของและผู้ดูแลองค์กรจัดการได้เสมอ ฟอร์มนี้ไม่มีลิงก์ตอบสาธารณะ
          </p>
          {members.length > 8 && (
            <label className="search">
              <Search size={18} aria-hidden />
              <input type="search" aria-label="ค้นหาสมาชิก" placeholder="ค้นหาสมาชิกเพื่อกำหนดสิทธิ์" value={who} onChange={(e) => setWho(e.target.value)} />
            </label>
          )}
          <ul className="perm-list">
            {members
              .filter((m) => !who.trim() || m.displayName.toLowerCase().includes(who.trim().toLowerCase()) || form.members.some((x) => x.userId === m.userId))
              .map((member) => (
                <li key={member.userId} className="perm-row">
                  <Avatar name={member.displayName} size="sm" />
                  <span className="grow">{member.displayName}</span>
                  <select
                    aria-label={'สิทธิ์ฟอร์ม ' + member.displayName}
                    value={form.members.find((m) => m.userId === member.userId)?.role ?? ''}
                    onChange={(e) => role(member.userId, e.target.value)}
                  >
                    <option value="">ไม่เพิ่มสิทธิ์</option>
                    <option value="respondent">ผู้ตอบ</option>
                    <option value="analyst">ผู้ดูผล</option>
                    <option value="manager">ผู้จัดการ</option>
                  </select>
                </li>
              ))}
          </ul>
        </div>
        <div className="builder-save">
          <Link className="btn ghost" to={id ? '/forms/' + id : '/forms'}>
            ยกเลิก
          </Link>
          <button className="btn primary" disabled={busy || !scope}>
            บันทึกฟอร์ม
          </button>
        </div>
      </form>
    </section>
  );
}

function AnswerInput({ field, value, onChange }: { field: FormField; value: string; onChange: (v: string) => void }) {
  const common = {
    required: field.required,
    value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => onChange(e.target.value),
  };
  if (field.type === 'textarea') return <textarea {...common} maxLength={4000} />;
  if (field.type === 'select')
    return (
      <select {...common}>
        <option value="">เลือกคำตอบ</option>
        {field.options?.map((option, index) => (
          <option value={option} key={index}>
            {option}
          </option>
        ))}
      </select>
    );
  if (field.type === 'number' || field.type === 'money')
    return <input {...common} type="number" step={field.type === 'money' ? '0.01' : 'any'} min={field.type === 'money' ? 0 : undefined} />;
  return <input {...common} type={field.type === 'date' ? 'date' : 'text'} maxLength={field.type === 'text' ? 500 : undefined} />;
}

export function FormDetailPage() {
  const { id = '' } = useParams();
  const [data, setData] = useState<{
    form: Survey;
    members: SurveyMember[];
  } | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [mine, setMine] = useState<SurveyResults | null>(null);
  const [results, setResults] = useState<SurveyResults | null>(null);
  const [page, setPage] = useState(1);
  const [showResults, setShowResults] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const clientId = useRef(crypto.randomUUID());
  const currentId = useRef(id);
  currentId.current = id;
  const load = useCallback(async () => {
    const info = await forms.get(id);
    const own = await forms.responses(id, 1, true);
    if (currentId.current === id) {
      setData(info);
      setMine(own);
    }
    return info;
  }, [id]);
  useEffect(() => {
    let live = true;
    setData(null);
    setError('');
    setValues({});
    setMine(null);
    setResults(null);
    setPage(1);
    setShowResults(false);
    setSuccess('');
    setBusy(false);
    clientId.current = crypto.randomUUID();
    void load().catch((e) => {
      if (live) setError(errorMessage(e));
    });
    return () => {
      live = false;
    };
  }, [load]);
  useEffect(() => {
    if (!showResults || !data || data.form.role === 'respondent') return;
    let live = true;
    forms
      .responses(id, page)
      .then((result) => {
        if (live) setResults(result);
      })
      .catch((e) => {
        if (live) setError(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [id, page, showResults, data]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const result = await forms.submit(id, values, clientId.current);
      setSuccess('บันทึกคำตอบแล้ว รหัส ' + result.id);
      setValues({});
      clientId.current = crypto.randomUUID();
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function changeStatus(status: SurveyStatus) {
    if (!data) return;
    setBusy(true);
    setError('');
    try {
      await forms.update(id, { ...inputFrom(data.form, data.members), status });
      await load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function exportCSV() {
    setBusy(true);
    try {
      await saveBlob(await forms.export(id), (data?.form.title ?? 'form') + '.csv');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (!data)
    return (
      <p className={error ? 'error' : 'muted'} role={error ? 'alert' : undefined}>
        {error || 'กำลังโหลด…'}
      </p>
    );
  const { form } = data;
  return (
    <section className="docs-page form-detail">
      <Link to="/forms" className="back-link">
        <ChevronLeft size={16} aria-hidden /> ฟอร์มทั้งหมด
      </Link>
      <header className="page-head form-head">
        <div className="space-head-main">
          <span className="doc-icon form-icon big" aria-hidden>
            <ClipboardList size={24} />
          </span>
          <div>
            <h1>{form.title}</h1>
            <p className="muted small page-sub">
              {form.allowMultiple ? 'ตอบได้หลายครั้ง' : 'ตอบได้คนละครั้ง'} · {form.audience === 'org' ? 'ทุกคนในองค์กร' : 'เฉพาะคนที่เลือก'} · ผู้ตอบต้องเข้าสู่ระบบ
            </p>
          </div>
        </div>
        <span className={'sbadge form-status ' + statusTone[form.status]}>{statusNames[form.status]}</span>
      </header>
      {form.description && <p className="pre form-desc">{form.description}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="card form-success">
          <CheckCircle2 size={20} aria-hidden /> {success}
        </p>
      )}
      {form.role === 'manager' && (
        <div className="form-manage card">
          <Link className="btn ghost small" to={'/forms/' + id + '/edit'}>
            <Pencil size={16} aria-hidden />
            แก้ไขฟอร์ม
          </Link>
          {form.status !== 'open' && (
            <button className="btn primary small" disabled={busy} onClick={() => changeStatus('open')}>
              <LockOpen size={16} aria-hidden />
              เปิดรับคำตอบ
            </button>
          )}
          {form.status === 'open' && (
            <button className="btn ghost small" disabled={busy} onClick={() => changeStatus('closed')}>
              <Lock size={16} aria-hidden />
              ปิดรับคำตอบ
            </button>
          )}
          {form.status !== 'archived' && (
            <button className="btn ghost small" disabled={busy} onClick={() => changeStatus('archived')}>
              <Archive size={16} aria-hidden />
              เก็บเข้าคลัง
            </button>
          )}
          <span className="grow" />
          <button
            className="btn ghost small"
            onClick={() => {
              void navigator.clipboard?.writeText(location.origin + '/forms/' + id);
              setSuccess('คัดลอกลิงก์ฟอร์มแล้ว ส่งให้เพื่อนร่วมงานในแชตได้');
            }}
          >
            <Copy size={16} aria-hidden />
            คัดลอกลิงก์
          </button>
        </div>
      )}
      {form.canSubmit ? (
        <form className="card form survey-answer" onSubmit={submit}>
          {form.fields.map((field, i) => (
            <div key={field.key} className="answer-q">
              <span className="q-num small" aria-hidden>
                {i + 1}
              </span>
              <label>
                <span className="answer-label">
                  {field.label}
                  {field.required ? <span className="req"> *</span> : ''}
                </span>
                <AnswerInput field={field} value={values[field.key] ?? ''} onChange={(value) => setValues({ ...values, [field.key]: value })} />
              </label>
            </div>
          ))}
          <div className="actions">
            <button className="btn primary" disabled={busy}>
              ส่งคำตอบ
            </button>
          </div>
        </form>
      ) : (
        <div className="empty-state card">
          {form.status !== 'open' ? <Lock size={30} aria-hidden /> : <CheckCircle2 size={30} aria-hidden />}
          <p>{form.status !== 'open' ? 'ขณะนี้ฟอร์มไม่เปิดรับคำตอบ' : 'คุณส่งคำตอบฟอร์มนี้แล้ว'}</p>
        </div>
      )}
      {!!mine?.responses.length && (
        <section>
          <h2 className="section-title">คำตอบของฉัน</h2>
          {mine.responses.map((response) => (
            <article className="card form-receipt" key={response.id}>
              <p className="muted">
                {new Date(response.submittedAt).toLocaleString('th-TH')} · {response.id}
              </p>
              <dl className="values appr-values">
                {form.fields.map((field) => (
                  <div key={field.key}>
                    <dt>{field.label}</dt>
                    <dd className="pre">{response.answers[field.key] || '—'}</dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </section>
      )}
      {form.role !== 'respondent' && (
        <section>
          <div className="page-head">
            <h2>
              ผลลัพธ์ <span className="sbadge brand">{form.responseCount} คำตอบ</span>
            </h2>
            <div className="row-form">
              <button className="btn ghost small" onClick={() => setShowResults(!showResults)}>
                <Table2 size={16} aria-hidden />
                {showResults ? 'ซ่อนตาราง' : 'ดูตารางคำตอบ'}
              </button>
              <button className="btn ghost small" disabled={busy} onClick={exportCSV}>
                <Download size={16} aria-hidden />
                ส่งออก CSV
              </button>
            </div>
          </div>
          {showResults && results && (
            <>
              <div className="card table-wrap">
                <table className="att-table survey-results">
                  <thead>
                    <tr>
                      <th>ผู้ตอบ</th>
                      <th>เวลาส่ง</th>
                      {form.fields.map((field) => (
                        <th key={field.key}>{field.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {results.responses.map((response) => (
                      <tr key={response.id}>
                        <td>{response.displayName}</td>
                        <td>{new Date(response.submittedAt).toLocaleString('th-TH')}</td>
                        {form.fields.map((field) => (
                          <td className="pre" key={field.key}>
                            {response.answers[field.key] || '—'}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {results.total === 0 && <p className="muted">ยังไม่มีคำตอบ</p>}
              </div>
              <div className="row-form">
                <button className="btn small" disabled={page === 1} onClick={() => setPage(page - 1)}>
                  ก่อนหน้า
                </button>
                <span>
                  หน้า {page} · {results.total} คำตอบ
                </span>
                <button className="btn small" disabled={page * results.pageSize >= results.total} onClick={() => setPage(page + 1)}>
                  ถัดไป
                </button>
                <button
                  className="btn small"
                  onClick={() => {
                    void load().catch((e) => setError(errorMessage(e)));
                  }}
                >
                  รีเฟรชผล
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </section>
  );
}
