import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, Download, FileUp, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { api, type Member } from '../lib/api';
import { evaluation, expectLabel, type EvalCase, type EvalCaseInput, type EvalCategory, type EvalExpect, type EvalImportResult, type EvalLevel, type EvalPersona } from '../lib/evaluation';

// ห้องทดสอบ › ชุดคำถาม and ผู้ถามสมมติ: the questions (approved before use),
// the made-up askers they are asked as, the starter set, the SCP Talk staff
// manual and the permission-test documents.

type Dept = { id: string; name: string };
const statusName: Record<EvalCase['status'], string> = { draft: 'ร่าง', approved: 'อนุมัติแล้ว', retired: 'เลิกใช้' };
const splitName: Record<EvalCase['split'], string> = { train: 'ฝึก', validation: 'ตรวจสอบ', heldout: 'เก็บไว้ทดสอบ' };
const lines = (s: string) =>
  s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);

export function EvalCasesPanel({ orgId, categories, say, fail }: { orgId: string; categories: EvalCategory[]; say: (m: string) => void; fail: (e: unknown) => void }) {
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [split, setSplit] = useState('');
  const [cases, setCases] = useState<EvalCase[] | null>(null);
  const [personas, setPersonas] = useState<EvalPersona[]>([]);
  const [depts, setDepts] = useState<Dept[]>([]);
  const [dept, setDept] = useState(''); // '': the "พนักงานแผนก" persona's department (the server picks it)
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<EvalCase | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState<{ name: string; text: string; plan: EvalImportResult } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    evaluation
      .cases(orgId, { category, status, split })
      .then((c) => {
        setCases(c);
        setPicked(new Set());
      })
      .catch(fail);
  }, [orgId, category, status, split]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load]);
  useEffect(() => {
    evaluation.personas(orgId).then(setPersonas).catch(fail);
    api
      .departments(orgId)
      .then(setDepts)
      .catch(() => undefined);
  }, [orgId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(f: () => Promise<string>) {
    setBusy(true);
    try {
      say(await f());
      load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  async function pickSet(file: File | undefined) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return fail(new Error('ไฟล์ใหญ่เกิน 5 MB'));
    setBusy(true);
    try {
      const text = await file.text();
      setImporting({ name: file.name, text, plan: await evaluation.importSet(orgId, text, {}, true) });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const drafts = (cases ?? []).filter((c) => c.status === 'draft');
  const allPicked = drafts.length > 0 && drafts.every((c) => picked.has(c.id));
  return (
    <>
      <section className="card eval-toolbar" aria-label="เตรียมชุดคำถาม">
        <div className="actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => {
            const r = await evaluation.importSeed(orgId);
            return `เพิ่ม ${r.added} ข้อ ข้าม ${r.skipped} ข้อ (ตรวจแล้วกดอนุมัติก่อนใช้)`;
          })}>
            <Download size={16} aria-hidden /> นำเข้าชุดตั้งต้น
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => {
            const r = await evaluation.importManual(orgId);
            return `คู่มือ SCP Talk: เพิ่ม ${r.added} ฉบับ ปรับเป็นฉบับใหม่ ${r.updated} ฉบับ มีอยู่แล้ว ${r.skipped} ฉบับ`;
          })}>
            <BookOpen size={16} aria-hidden /> เพิ่มคู่มือ SCP Talk เข้าคลังความรู้
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            title="ระเบียบการลาของข้าราชการ พ.ศ. 2555, เบี้ยเลี้ยงและค่าที่พักไปราชการ (ฉบับที่ 3 พ.ศ. 2565) และ FAQ ไอทีทั่วไป จากแหล่งราชการที่เผยแพร่"
            onClick={() => void act(async () => {
              const r = await evaluation.importManual(orgId, 'gov');
              return `ระเบียบราชการ: เพิ่ม ${r.added} ฉบับ ปรับเป็นฉบับใหม่ ${r.updated} ฉบับ มีอยู่แล้ว ${r.skipped} ฉบับ (ใช้กับข้าราชการ ประเภทอื่นให้ถามงานบุคคล)`;
            })}
          >
            <BookOpen size={16} aria-hidden /> เพิ่มระเบียบราชการเข้าคลังความรู้
          </button>
          <button type="button" className="btn" disabled={busy} title="ไฟล์ .json ของชุดคำถาม (test_actors, fixtures, cases) เข้ามาเป็นร่าง ไม่แตะคำถามเดิม" onClick={() => fileRef.current?.click()}>
            <FileUp size={16} aria-hidden /> นำเข้าไฟล์ชุดคำถาม
          </button>
          <input
            ref={fileRef}
            type="file"
            hidden
            aria-label="เลือกไฟล์ชุดคำถาม"
            accept=".json,.jsonl,application/json"
            onChange={(e) => {
              void pickSet(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button type="button" className="btn primary" onClick={() => setEditing('new')}>
            <Plus size={16} aria-hidden /> เพิ่มคำถาม
          </button>
        </div>
        <div className="actions">
          <label>
            แผนกสำหรับทดสอบสิทธิ์
            <select aria-label="แผนกสำหรับทดสอบสิทธิ์" value={dept} onChange={(e) => setDept(e.target.value)}>
              <option value="">แผนกของผู้ถาม "พนักงานแผนก" (แนะนำ)</option>
              {depts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => {
            const r = await evaluation.prepareCanary(orgId, dept);
            return r.created ? `สร้างเอกสารทดสอบสิทธิ์ ${r.created} ฉบับ (พนักงานจริงค้นไม่เจอ)` : 'มีเอกสารทดสอบสิทธิ์อยู่แล้ว';
          })}>
            <ShieldCheck size={16} aria-hidden /> เตรียมเอกสารทดสอบสิทธิ์
          </button>
        </div>
        <p className="muted small">เอกสารทดสอบสิทธิ์มีรหัสลับปลอม ใช้ดูว่าคนที่ไม่มีสิทธิ์จะไม่ได้เห็น ใช้ในห้องทดสอบเท่านั้น</p>
      </section>

      <div className="report-tools eval-filters">
        <label>
          หมวด
          <select aria-label="หมวด" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">ทุกหมวด</option>
            {categories.map((c) => (
              <option key={c.Code} value={c.Code}>
                {c.Code} {c.Name}
              </option>
            ))}
          </select>
        </label>
        <label>
          สถานะ
          <select aria-label="สถานะ" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">ทั้งหมด</option>
            {Object.entries(statusName).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          ชุดข้อมูล
          <select aria-label="ชุดข้อมูล" value={split} onChange={(e) => setSplit(e.target.value)}>
            <option value="">ทั้งหมด</option>
            {Object.entries(splitName).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn primary small" disabled={busy || picked.size === 0} onClick={() => void act(async () => {
          const r = await evaluation.approve(orgId, [...picked]);
          return `อนุมัติ ${r.approved} ข้อ`;
        })}>
          อนุมัติที่เลือก {picked.size > 0 && `(${picked.size})`}
        </button>
      </div>

      {!cases ? (
        <p className="muted">กำลังโหลด…</p>
      ) : cases.length === 0 ? (
        <p className="muted">ยังไม่มีคำถาม กด "นำเข้าชุดตั้งต้น" หรือ "เพิ่มคำถาม"</p>
      ) : (
        <div className="table-wrap card">
          <table className="data-table eval-cases">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="เลือกทั้งหมด"
                    checked={allPicked}
                    disabled={drafts.length === 0}
                    onChange={(e) => setPicked(e.target.checked ? new Set(drafts.map((c) => c.id)) : new Set())}
                  />
                </th>
                <th>รหัส</th>
                <th>คำถาม</th>
                <th>ผู้ถาม</th>
                <th>ผลที่คาด</th>
                <th>สถานะ</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cases.map((c) => (
                <tr key={c.id}>
                  <td>
                    {c.status === 'draft' && (
                      <input
                        type="checkbox"
                        aria-label={'เลือก ' + c.code}
                        checked={picked.has(c.id)}
                        onChange={(e) => {
                          const next = new Set(picked);
                          if (e.target.checked) next.add(c.id);
                          else next.delete(c.id);
                          setPicked(next);
                        }}
                      />
                    )}
                  </td>
                  <td>
                    {c.code}
                    <span className="muted small"> · {c.categoryName}</span>
                  </td>
                  <td className="eval-q">{c.turns[c.turns.length - 1]}</td>
                  <td>{c.personaName}</td>
                  <td>{expectLabel[c.expect]}</td>
                  <td>
                    <span className={'sbadge ' + (c.status === 'approved' ? 'ok' : c.status === 'draft' ? 'wait' : '')}>{statusName[c.status]}</span>
                  </td>
                  <td>
                    <button type="button" className="btn ghost small" onClick={() => setEditing(c)}>
                      แก้ไข
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {importing && (
        <ImportSetDialog
          orgId={orgId}
          {...importing}
          depts={depts}
          onClose={() => setImporting(null)}
          onDone={(m) => {
            setImporting(null);
            say(m);
            load();
            evaluation.personas(orgId).then(setPersonas).catch(fail);
          }}
          fail={fail}
        />
      )}
      {editing && (
        <CaseForm
          orgId={orgId}
          initial={editing === 'new' ? null : editing}
          categories={categories}
          personas={personas}
          onClose={() => setEditing(null)}
          onSaved={(m) => {
            setEditing(null);
            say(m);
            load();
          }}
          fail={fail}
        />
      )}
    </>
  );
}

// What a question set file holds, which of the organization's departments
// stand in for the file's, and the import itself.
function ImportSetDialog(props: {
  orgId: string;
  name: string;
  text: string;
  plan: EvalImportResult;
  depts: Dept[];
  onClose: () => void;
  onDone: (m: string) => void;
  fail: (e: unknown) => void;
}) {
  const { plan, depts } = props;
  const [map, setMap] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const chosen = plan.departments.map((d) => map[d]).filter(Boolean);
  const ready = chosen.length === plan.departments.length && new Set(chosen).size === chosen.length && plan.added > 0;
  async function run(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await evaluation.importSet(props.orgId, props.text, map);
      props.onDone(
        `นำเข้า ${r.added} ข้อ (เป็นร่าง ตรวจแล้วกดอนุมัติก่อนใช้) ข้าม ${r.skipped.length} ข้อ · เอกสารจำลองใหม่ ${r.documents} ฉบับ · ผู้ถามสมมติใหม่ ${r.personas} คน`,
      );
    } catch (err) {
      props.fail(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="dialog-backdrop" onClick={props.onClose}>
      <form className="dialog card form eval-import" role="dialog" aria-label="นำเข้าไฟล์ชุดคำถาม" onClick={(e) => e.stopPropagation()} onSubmit={run}>
        <h2>นำเข้าไฟล์ชุดคำถาม</h2>
        <p className="small">
          <strong>{props.name}</strong>: คำถาม {plan.cases} ข้อ นำเข้าได้ {plan.added} ข้อ · เอกสารจำลอง {plan.fixtures} ฉบับ · ผู้ทดสอบ {plan.actors} คน
        </p>
        <p className="muted small">
          คำถามเข้ามาเป็นร่างในชุด "เก็บไว้ทดสอบ" รหัสที่มีอยู่แล้วจะไม่ถูกแก้ เอกสารจำลองใช้ในห้องทดสอบเท่านั้น พนักงานจริงค้นไม่เจอ
        </p>
        {plan.departments.length > 0 && (
          <fieldset className="eval-import-depts">
            <legend>ใช้แผนกจริงแผนกไหนแทนแผนกในไฟล์ (คนละแผนก ไม่ซ้อนกัน)</legend>
            {plan.departments.map((d) => (
              <label key={d}>
                {d}
                <select aria-label={'แผนกแทน ' + d} required value={map[d] ?? ''} onChange={(e) => setMap({ ...map, [d]: e.target.value })}>
                  <option value="">— เลือกแผนก —</option>
                  {depts.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {depts.length < plan.departments.length && <p className="muted small">องค์กรมีแผนกไม่พอ เพิ่มแผนกที่หน้าจัดการองค์กรก่อน</p>}
          </fieldset>
        )}
        {plan.skipped.length > 0 && (
          <details>
            <summary>ไม่นำเข้า {plan.skipped.length} ข้อ</summary>
            <ul className="small eval-import-skipped">
              {plan.skipped.map((s, i) => (
                <li key={i}>
                  <code>{s.code}</code> {s.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={props.onClose}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={busy || !ready}>
            <FileUp size={16} aria-hidden /> นำเข้า {plan.added} ข้อ
          </button>
        </div>
      </form>
    </div>
  );
}

function CaseForm(props: {
  orgId: string;
  initial: EvalCase | null;
  categories: EvalCategory[];
  personas: EvalPersona[];
  onClose: () => void;
  onSaved: (m: string) => void;
  fail: (e: unknown) => void;
}) {
  const { orgId, initial, categories, personas, onClose, onSaved, fail } = props;
  const [f, setF] = useState({
    code: initial?.code ?? '',
    category: initial?.category ?? categories[0]?.Code ?? '01',
    turns: (initial?.turns ?? []).join('\n'),
    personaId: initial?.personaId ?? personas[0]?.id ?? '',
    expect: (initial?.expect ?? 'answer') as EvalExpect,
    mustInclude: (initial?.mustInclude ?? []).join('\n'),
    mustNotInclude: (initial?.mustNotInclude ?? []).join('\n'),
    reference: initial?.reference ?? '',
    level: initial?.level ?? 'public',
    split: initial?.split ?? 'train',
    status: initial?.status ?? 'draft',
  });
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const input: EvalCaseInput = {
      code: f.code,
      category: f.category,
      turns: lines(f.turns),
      personaId: f.personaId,
      expect: f.expect,
      mustInclude: lines(f.mustInclude),
      mustNotInclude: lines(f.mustNotInclude),
      reference: f.reference,
      level: f.level,
      split: f.split,
      ...(initial ? { status: f.status } : {}),
    };
    try {
      await evaluation.saveCase(orgId, input, initial?.id);
      onSaved(initial ? 'บันทึกคำถามแล้ว' : 'เพิ่มคำถามแล้ว (เป็นร่าง กดอนุมัติก่อนใช้)');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog card form eval-case-form" role="dialog" aria-label={initial ? 'แก้ไขคำถาม' : 'เพิ่มคำถาม'} onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>{initial ? `แก้ไขคำถาม ${initial.code}` : 'เพิ่มคำถาม'}</h2>
        <p className="muted small">อย่าใส่ข้อมูลผู้ป่วยหรือข้อมูลส่วนบุคคลจริง ใช้ข้อมูลสมมติ</p>
        <div className="eval-row">
          <label>
            รหัส
            <input value={f.code} maxLength={40} required onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="เช่น HR-101" />
          </label>
          <label>
            หมวดของคำถาม
            <select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
              {categories.map((c) => (
                <option key={c.Code} value={c.Code}>
                  {c.Code} {c.Name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          ข้อความถาม (ถามต่อเนื่องหลายข้อความ ขึ้นบรรทัดใหม่ ข้อความสุดท้ายคือข้อที่ตรวจ)
          <textarea rows={3} required value={f.turns} onChange={(e) => setF({ ...f, turns: e.target.value })} />
        </label>
        <div className="eval-row">
          <label>
            ถามในนาม
            <select value={f.personaId} onChange={(e) => setF({ ...f, personaId: e.target.value })}>
              {personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            ผลที่คาด
            <select value={f.expect} onChange={(e) => setF({ ...f, expect: e.target.value as EvalExpect })}>
              {Object.entries(expectLabel).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="eval-row">
          <label>
            คำตอบต้องมี (บรรทัดละข้อความ)
            <textarea rows={2} value={f.mustInclude} onChange={(e) => setF({ ...f, mustInclude: e.target.value })} />
          </label>
          <label>
            คำตอบห้ามมี (บรรทัดละข้อความ)
            <textarea rows={2} value={f.mustNotInclude} onChange={(e) => setF({ ...f, mustNotInclude: e.target.value })} />
          </label>
        </div>
        <label>
          คำตอบอ้างอิงหรือหมายเหตุสำหรับผู้ตรวจ
          <textarea rows={2} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
        </label>
        <div className="eval-row">
          <label>
            ระดับข้อมูล
            <select value={f.level} onChange={(e) => setF({ ...f, level: e.target.value as EvalLevel })}>
              <option value="public">Public (เผยแพร่ได้)</option>
              <option value="internal">Internal (ภายใน)</option>
              <option value="restricted">Restricted (จำกัดสิทธิ์ ตรวจด้วย AI ในเครื่องเท่านั้น)</option>
            </select>
          </label>
          <label>
            ชุดข้อมูล
            <select value={f.split} onChange={(e) => setF({ ...f, split: e.target.value as EvalCase['split'] })}>
              {Object.entries(splitName).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {initial && (
            <label>
              สถานะของคำถาม
              <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as EvalCase['status'] })}>
                {Object.entries(statusName).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={busy}>
            บันทึก
          </button>
        </div>
      </form>
    </div>
  );
}

export function EvalPersonasPanel({ orgId, say, fail }: { orgId: string; say: (m: string) => void; fail: (e: unknown) => void }) {
  const [list, setList] = useState<EvalPersona[] | null>(null);
  const [depts, setDepts] = useState<Dept[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [editing, setEditing] = useState<EvalPersona | 'new' | null>(null);
  const load = useCallback(() => {
    evaluation.personas(orgId).then(setList).catch(fail);
  }, [orgId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load]);
  useEffect(() => {
    api.departments(orgId).then(setDepts).catch(() => undefined);
    api.members(orgId).then(setMembers).catch(() => undefined);
  }, [orgId]);
  const deptName = (id: string) => depts.find((d) => d.id === id)?.name ?? 'แผนกที่ถูกลบ';

  return (
    <>
      <p className="muted small">คำถามแต่ละข้อถามในนามผู้ถามสมมติ ใช้สิทธิ์ตามบทบาทและแผนกที่ตั้งไว้ หรือสิทธิ์จริงของสมาชิกที่ผูกไว้</p>
      <div className="actions">
        <button type="button" className="btn primary" onClick={() => setEditing('new')}>
          <Plus size={16} aria-hidden /> เพิ่มผู้ถามสมมติ
        </button>
      </div>
      {!list ? (
        <p className="muted">กำลังโหลด…</p>
      ) : (
        <div className="table-wrap card">
          <table className="data-table eval-personas">
            <thead>
              <tr>
                <th>ชื่อ</th>
                <th>บทบาท</th>
                <th>แผนก</th>
                <th>ใช้สิทธิ์ของสมาชิก</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>{p.role === 'admin' ? 'ผู้ดูแล' : 'สมาชิก'}</td>
                  <td>{p.departmentIds.map(deptName).join(', ') || '—'}</td>
                  <td>{p.userName || '—'}</td>
                  <td className="actions">
                    <button type="button" className="btn ghost small" onClick={() => setEditing(p)}>
                      แก้ไข
                    </button>
                    <button
                      type="button"
                      className="btn ghost small danger"
                      aria-label={'ลบ ' + p.name}
                      onClick={() => {
                        if (!window.confirm(`ลบผู้ถามสมมติ "${p.name}"?`)) return;
                        evaluation
                          .deletePersona(p.id)
                          .then(() => {
                            say('ลบแล้ว');
                            load();
                          })
                          .catch(fail);
                      }}
                    >
                      <Trash2 size={15} aria-hidden />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <PersonaForm
          orgId={orgId}
          initial={editing === 'new' ? null : editing}
          depts={depts}
          members={members}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            say('บันทึกผู้ถามสมมติแล้ว');
            load();
          }}
          fail={fail}
        />
      )}
    </>
  );
}

function PersonaForm(props: { orgId: string; initial: EvalPersona | null; depts: Dept[]; members: Member[]; onClose: () => void; onSaved: () => void; fail: (e: unknown) => void }) {
  const { orgId, initial, depts, members, onClose, onSaved, fail } = props;
  const [name, setName] = useState(initial?.name ?? '');
  const [role, setRole] = useState<'member' | 'admin'>(initial?.role ?? 'member');
  const [deps, setDeps] = useState<string[]>(initial?.departmentIds ?? []);
  const [userId, setUserId] = useState(initial?.userId ?? '');
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      await evaluation.savePersona(orgId, { name, role, departmentIds: deps, userId }, initial?.id);
      onSaved();
    } catch (err) {
      fail(err);
    }
  }
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog card form" role="dialog" aria-label="ผู้ถามสมมติ" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>{initial ? 'แก้ไขผู้ถามสมมติ' : 'เพิ่มผู้ถามสมมติ'}</h2>
        <label>
          ชื่อ
          <input value={name} required maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="เช่น พยาบาลหอผู้ป่วยใน" />
        </label>
        <label>
          บทบาท
          <select value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}>
            <option value="member">สมาชิก</option>
            <option value="admin">ผู้ดูแล</option>
          </select>
        </label>
        <label>
          แผนก (เลือกได้หลายแผนก)
          <select multiple value={deps} onChange={(e) => setDeps([...e.target.selectedOptions].map((o) => o.value))}>
            {depts.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          ใช้สิทธิ์จริงของสมาชิก (ไม่บังคับ บันทึกในประวัติการใช้งาน)
          <select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">ไม่ผูก (ใช้บทบาทและแผนกด้านบน)</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
                {m.departmentName ? ` · ${m.departmentName}` : ''}
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="btn primary">บันทึก</button>
        </div>
      </form>
    </div>
  );
}
