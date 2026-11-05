import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, errorMessage, type FormField, type Member } from '../lib/api';
import { forms, type Survey, type SurveyInput, type SurveyMember, type SurveyResults, type SurveyStatus } from '../lib/forms';
import { useOrg } from './Layout';

const statusNames: Record<SurveyStatus, string> = {
  draft: 'ฉบับร่าง',
  open: 'เปิดรับคำตอบ',
  closed: 'ปิดรับคำตอบ',
  archived: 'เก็บเข้าคลัง',
};
const fieldNames: Record<FormField['type'], string> = {
  text: 'ข้อความสั้น',
  textarea: 'ข้อความยาว',
  number: 'ตัวเลข',
  money: 'จำนวนเงิน',
  date: 'วันที่',
  select: 'ตัวเลือก',
};
const question = (): FormField => ({ key: 'f_' + crypto.randomUUID(), label: '', type: 'text', required: true });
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
  return (
    <section>
      <header className="page-head">
        <h1>ฟอร์มภายในองค์กร</h1>
        <Link className="btn primary" to="/forms/new">
          สร้างฟอร์ม
        </Link>
      </header>
      <p className="muted">ผู้ตอบต้องเข้าสู่ระบบและเป็นสมาชิกองค์กร ผู้ดูผลกำหนดแยกจากผู้ตอบ</p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <label>
        ค้นหาฟอร์ม
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      <div className="doc-cards">
        {items
          .filter((f) => f.title.toLowerCase().includes(q.toLowerCase()))
          .map((f) => (
            <article className="card survey-card" key={f.id}>
              <h2>
                <Link to={'/forms/' + f.id}>{f.title}</Link>
              </h2>
              <span className={'chip ' + (f.status === 'open' ? 'accepted' : '')}>{statusNames[f.status]}</span>
              <p>{f.description}</p>
              <p className="muted">
                {f.audience === 'org' ? 'ผู้ตอบ: สมาชิกองค์กร' : 'ผู้ตอบ: เฉพาะคนที่เลือก'} ·{' '}
                {f.allowMultiple ? 'ตอบได้หลายครั้ง' : 'ตอบได้คนละครั้ง'}
              </p>
              {f.role !== 'respondent' ? <p>{f.responseCount} คำตอบ</p> : <p>คุณส่งแล้ว {f.myResponseCount} ครั้ง</p>}
              <div className="row-form wrap">
                <Link className="btn" to={'/forms/' + f.id}>
                  {f.canSubmit ? 'ตอบฟอร์ม' : 'ดูฟอร์ม'}
                </Link>
                {f.role === 'manager' && (
                  <Link className="btn" to={'/forms/' + f.id + '/edit'}>
                    จัดการ
                  </Link>
                )}
              </div>
            </article>
          ))}
      </div>
      {!items.length && <p className="muted">ยังไม่มีฟอร์มที่คุณมีสิทธิ์ดู</p>}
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
    setForm({ ...form, fields: form.fields.map((f, i) => (i === index ? { ...f, ...patch } : f)) });
  }
  function role(uid: string, role: string) {
    setForm({
      ...form,
      members: [
        ...form.members.filter((m) => m.userId !== uid),
        ...(role ? [{ userId: uid, role: role as SurveyMember['role'] }] : []),
      ],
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
    <section>
      <Link to={id ? '/forms/' + id : '/forms'}>← กลับฟอร์ม</Link>
      <h1>{id ? 'จัดการฟอร์ม' : 'สร้างฟอร์ม'}</h1>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <form className="form survey-builder" onSubmit={save}>
        <div className="card form">
          <label>
            ชื่อฟอร์ม
            <input required maxLength={80} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <label>
            คำอธิบาย
            <textarea
              maxLength={300}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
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
          <label>
            <input
              type="checkbox"
              disabled={count > 0}
              checked={form.allowMultiple}
              onChange={(e) => setForm({ ...form, allowMultiple: e.target.checked })}
            />{' '}
            อนุญาตตอบหลายครั้ง
          </label>
        </div>
        <h2>คำถาม</h2>
        {count > 0 && (
          <p className="muted">
            ฟอร์มมีคำตอบแล้ว คำถามและนโยบายตอบซ้ำถูกล็อกเพื่อรักษาข้อมูลเดิม หากต้องการเปลี่ยนคำถามให้สร้างฟอร์มใหม่
          </p>
        )}
        {form.fields.map((field, index) => (
          <fieldset className="card form" key={field.key} disabled={count > 0}>
            <legend>คำถาม {index + 1}</legend>
            <label>
              คำถามที่ {index + 1}
              <input
                required
                maxLength={80}
                value={field.label}
                onChange={(e) => updateField(index, { label: e.target.value })}
              />
            </label>
            <label>
              ชนิดคำถามที่ {index + 1}
              <select
                value={field.type}
                onChange={(e) =>
                  updateField(index, {
                    type: e.target.value as FormField['type'],
                    options:
                      e.target.value === 'select'
                        ? field.options?.length
                          ? field.options
                          : ['ตัวเลือก 1', 'ตัวเลือก 2']
                        : undefined,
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
                <textarea
                  required
                  value={(field.options ?? []).join('\n')}
                  onChange={(e) => updateField(index, { options: e.target.value.split('\n') })}
                />
              </label>
            )}
            <label>
              <input
                type="checkbox"
                checked={field.required}
                onChange={(e) => updateField(index, { required: e.target.checked })}
              />{' '}
              จำเป็นต้องตอบ
            </label>
            <div className="row-form">
              <button
                type="button"
                className="btn small"
                disabled={index === 0}
                onClick={() => {
                  const fields = [...form.fields];
                  [fields[index - 1], fields[index]] = [fields[index], fields[index - 1]];
                  setForm({ ...form, fields });
                }}
              >
                เลื่อนขึ้น
              </button>
              <button
                type="button"
                className="btn danger small"
                disabled={form.fields.length === 1}
                onClick={() => setForm({ ...form, fields: form.fields.filter((_, i) => i !== index) })}
              >
                ลบคำถาม
              </button>
            </div>
          </fieldset>
        ))}
        <button
          type="button"
          className="btn"
          disabled={count > 0 || form.fields.length >= 30}
          onClick={() => setForm({ ...form, fields: [...form.fields, question()] })}
        >
          เพิ่มคำถาม
        </button>
        <div className="card form">
          <h2>ผู้ตอบและผู้ดูผล</h2>
          <label>
            กลุ่มผู้ตอบ
            <select
              value={form.audience}
              onChange={(e) => setForm({ ...form, audience: e.target.value as SurveyInput['audience'] })}
            >
              <option value="org">สมาชิกองค์กรทั้งหมด</option>
              <option value="selected">เฉพาะคนที่เลือก</option>
            </select>
          </label>
          <p className="muted">
            “ผู้ตอบ” ใช้เมื่อเลือกเฉพาะคน “ผู้ดูผล” อ่านคำตอบทั้งหมดและส่งออกได้ “ผู้จัดการ” แก้ฟอร์มและดูผลได้
            เจ้าของและผู้ดูแลองค์กรจัดการได้เสมอ ฟอร์มนี้ไม่มีลิงก์ตอบสาธารณะ
          </p>
          {members.map((member) => (
            <label key={member.userId}>
              {member.displayName}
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
            </label>
          ))}
        </div>
        <button className="btn primary" disabled={busy || !scope}>
          บันทึกฟอร์ม
        </button>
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
    return (
      <input
        {...common}
        type="number"
        step={field.type === 'money' ? '0.01' : 'any'}
        min={field.type === 'money' ? 0 : undefined}
      />
    );
  return <input {...common} type={field.type === 'date' ? 'date' : 'text'} maxLength={field.type === 'text' ? 500 : undefined} />;
}

export function FormDetailPage() {
  const { id = '' } = useParams();
  const [data, setData] = useState<{ form: Survey; members: SurveyMember[] } | null>(null);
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
      const blob = await forms.export(id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = (data?.form.title ?? 'form').replace(/[<>:"/\\|?*]/g, '_') + '.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    <section>
      <Link to="/forms">← ฟอร์มทั้งหมด</Link>
      <header className="page-head">
        <h1>{form.title}</h1>
        <span className="chip">{statusNames[form.status]}</span>
      </header>
      <p className="pre">{form.description}</p>
      <p className="muted">{form.allowMultiple ? 'ตอบได้หลายครั้ง' : 'ตอบได้คนละครั้ง'} · ผู้ตอบต้องเป็นสมาชิกองค์กร</p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="card">
          {success}
        </p>
      )}
      {form.role === 'manager' && (
        <div className="row-form wrap">
          <Link className="btn" to={'/forms/' + id + '/edit'}>
            แก้ไขฟอร์ม
          </Link>
          {form.status !== 'open' && (
            <button className="btn primary" disabled={busy} onClick={() => changeStatus('open')}>
              เปิดรับคำตอบ
            </button>
          )}
          {form.status === 'open' && (
            <button className="btn" disabled={busy} onClick={() => changeStatus('closed')}>
              ปิดรับคำตอบ
            </button>
          )}
          {form.status !== 'archived' && (
            <button className="btn" disabled={busy} onClick={() => changeStatus('archived')}>
              เก็บเข้าคลัง
            </button>
          )}
          <label>
            ลิงก์ภายในองค์กร
            <input readOnly value={location.origin + '/forms/' + id} />
          </label>
        </div>
      )}
      {form.canSubmit ? (
        <form className="card form survey-answer" onSubmit={submit}>
          {form.fields.map((field) => (
            <label key={field.key}>
              {field.label}
              {field.required ? ' *' : ''}
              <AnswerInput
                field={field}
                value={values[field.key] ?? ''}
                onChange={(value) => setValues({ ...values, [field.key]: value })}
              />
            </label>
          ))}
          <button className="btn primary" disabled={busy}>
            ส่งคำตอบ
          </button>
        </form>
      ) : (
        <p className="card muted">{form.status !== 'open' ? 'ขณะนี้ฟอร์มไม่เปิดรับคำตอบ' : 'คุณส่งคำตอบฟอร์มนี้แล้ว'}</p>
      )}
      {!!mine?.responses.length && (
        <section>
          <h2>คำตอบของฉัน</h2>
          {mine.responses.map((response) => (
            <article className="card form-receipt" key={response.id}>
              <p className="muted">
                {new Date(response.submittedAt).toLocaleString('th-TH')} · {response.id}
              </p>
              <dl>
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
            <h2>ผลลัพธ์ {form.responseCount} คำตอบ</h2>
            <div className="row-form">
              <button className="btn" onClick={() => setShowResults(!showResults)}>
                {showResults ? 'ซ่อนตาราง' : 'ดูตารางคำตอบ'}
              </button>
              <button className="btn" disabled={busy} onClick={exportCSV}>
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
                <button
                  className="btn small"
                  disabled={page * results.pageSize >= results.total}
                  onClick={() => setPage(page + 1)}
                >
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
