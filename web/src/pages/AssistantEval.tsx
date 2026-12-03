import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { OctagonX, Pause, Play, Square } from 'lucide-react';
import { errorMessage } from '../lib/api';
import {
  evaluation,
  passRate,
  readiness,
  readinessLabel,
  statusLabel,
  type EvalCategory,
  type EvalGroup,
  type EvalJudge,
  type EvalRun,
  type EvalSettings,
  type EvalSummary,
} from '../lib/evaluation';
import { formatDate, formatTime } from '../lib/time';
import { EvalCasesPanel, EvalPersonasPanel } from './AssistantEvalCases';
import { EvalResultsPanel } from './AssistantEvalResults';

// น้องชมพู › ห้องทดสอบ: how ready น้องชมพู is, category by category, before
// staff use it. Questions are asked in the name of made-up askers through the
// real answer path (nothing is posted to any chat), marked by local rules and,
// for public data, an AI judge.

type Section = 'overview' | 'results' | 'cases' | 'personas' | 'settings' | 'history';
const SECTIONS: [Section, string][] = [
  ['overview', 'ภาพรวม'],
  ['results', 'ผลรายข้อ'],
  ['cases', 'ชุดคำถาม'],
  ['personas', 'ผู้ถามสมมติ'],
  ['settings', 'ตั้งค่า'],
  ['history', 'ประวัติรอบ'],
];

export interface EvalMeta {
  settings: EvalSettings;
  categories: EvalCategory[];
  judges: EvalJudge[];
}

const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v)}%`);
const num = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(1));
const secs = (ms: number) => (ms ? `${(ms / 1000).toFixed(1)} วิ` : '—');
const when = (ms: number | null) => (ms ? `${formatDate(ms)} ${formatTime(ms)}` : '—');

export function AssistantEvalTab({ orgId }: { orgId: string }) {
  const [section, setSection] = useState<Section>('overview');
  const [meta, setMeta] = useState<EvalMeta | null>(null);
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [chosen, setChosen] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const loadMeta = useCallback(() => {
    evaluation
      .settings(orgId)
      .then(setMeta)
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);
  const loadRuns = useCallback(() => {
    evaluation
      .runs(orgId)
      .then(setRuns)
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);
  useEffect(() => {
    loadMeta();
    loadRuns();
  }, [loadMeta, loadRuns]);
  // A run in progress: keep its progress fresh.
  const active = runs.some((r) => r.status === 'running');
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(loadRuns, 3000);
    return () => window.clearInterval(t);
  }, [active, loadRuns]);

  const say = (text: string) => {
    setError('');
    setMsg(text);
  };
  const fail = (e: unknown) => {
    setMsg('');
    setError(errorMessage(e));
  };

  if (!meta) return <p className="muted">{error || 'กำลังโหลด…'}</p>;
  const runId = chosen || runs[0]?.id || '';
  return (
    <div className="eval-room">
      <div className="seg" role="tablist" aria-label="ห้องทดสอบ">
        {SECTIONS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={section === id}
            className={section === id ? 'active' : ''}
            onClick={() => {
              setSection(id);
              setMsg('');
              setError('');
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {msg && (
        <p className="eval-msg" role="status">
          {msg}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {section === 'overview' && (
        <Overview orgId={orgId} meta={meta} runs={runs} runId={runId} onRuns={loadRuns} onMeta={loadMeta} say={say} fail={fail} />
      )}
      {section === 'results' && <EvalResultsPanel runs={runs} runId={runId} categories={meta.categories} onPick={setChosen} />}
      {section === 'cases' && <EvalCasesPanel orgId={orgId} categories={meta.categories} say={say} fail={fail} />}
      {section === 'personas' && <EvalPersonasPanel orgId={orgId} say={say} fail={fail} />}
      {section === 'settings' && <Settings orgId={orgId} meta={meta} onSaved={setMeta} say={say} fail={fail} />}
      {section === 'history' && (
        <History
          runs={runs}
          onOpen={(id) => {
            setChosen(id);
            setSection('overview');
          }}
        />
      )}
    </div>
  );
}

function Overview(props: { orgId: string; meta: EvalMeta; runs: EvalRun[]; runId: string; onRuns: () => void; onMeta: () => void; say: (m: string) => void; fail: (e: unknown) => void }) {
  const { orgId, meta, runs, runId, onRuns, onMeta, say, fail } = props;
  const [category, setCategory] = useState('');
  const [max, setMax] = useState('20');
  const [busy, setBusy] = useState(false);
  const [sum, setSum] = useState<EvalSummary | null>(null);
  const run = runs.find((r) => r.id === runId);
  const emergency = meta.settings.emergencyStop;
  const running = runs.some((r) => r.status === 'running');

  useEffect(() => {
    if (!runId) return setSum(null);
    evaluation.summary(runId).then(setSum).catch(fail);
    // Refresh when the run's progress changes.
  }, [runId, run?.caseDone, run?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(f: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await f();
      say(done);
      onRuns();
      onMeta();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  function start(e: FormEvent) {
    e.preventDefault();
    void act(() => evaluation.startRun(orgId, { categories: category ? [category] : [], maxCases: Number(max) || 20 }), 'เริ่มรอบทดสอบแล้ว ระบบจะถามทีละข้อ โดยหลีกคิวให้พนักงานก่อนเสมอ');
  }

  return (
    <>
      <section className="card eval-controls" aria-label="ควบคุมการทดสอบ">
        {emergency && (
          <div className="eval-emergency" role="note">
            <OctagonX size={18} aria-hidden /> หยุดฉุกเฉินอยู่ การทดสอบทุกรอบหยุดไว้
            <button type="button" className="btn small" disabled={busy} onClick={() => void act(() => evaluation.emergency(orgId, false), 'ยกเลิกหยุดฉุกเฉินแล้ว รอบที่หยุดไว้กดทำต่อได้')}>
              ยกเลิกหยุดฉุกเฉิน
            </button>
          </div>
        )}
        <form className="eval-start" onSubmit={start}>
          <label>
            หมวดที่ทดสอบ
            <select aria-label="หมวดที่ทดสอบ" value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">ทุกหมวด</option>
              {meta.categories.map((c) => (
                <option key={c.Code} value={c.Code}>
                  {c.Code} {c.Name}
                </option>
              ))}
            </select>
          </label>
          <label>
            จำนวนข้อสูงสุด
            <input aria-label="จำนวนข้อสูงสุด" type="number" min={1} max={1000} value={max} onChange={(e) => setMax(e.target.value)} />
          </label>
          <button className="btn primary" disabled={busy || emergency || running}>
            <Play size={16} aria-hidden /> เริ่มรอบทดสอบ
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={busy || emergency}
            onClick={() => {
              if (window.confirm('หยุดการทดสอบทุกรอบทันที?')) void act(() => evaluation.emergency(orgId, true), 'หยุดฉุกเฉินแล้ว');
            }}
          >
            <OctagonX size={16} aria-hidden /> หยุดฉุกเฉิน
          </button>
        </form>
        <p className="muted small">ใช้เฉพาะคำถามที่อนุมัติแล้ว ถามผ่านเส้นทางเดียวกับพนักงานแต่ไม่โพสต์ลงแชต ไม่นับในสถิติการใช้งาน และไม่เรียกระบบของโรงพยาบาล</p>
        {run && (
          <div className="eval-run-status">
            <div>
              <strong>{run.label}</strong> · <span className={'sbadge ' + (run.status === 'done' ? 'ok' : run.status === 'running' ? 'info' : 'wait')}>{statusLabel[run.status]}</span>
              {run.statusNote && <span className="muted small"> · {run.statusNote}</span>}
            </div>
            <progress max={run.caseTotal || 1} value={run.caseDone} aria-label="ความคืบหน้า" />
            <span className="muted small">
              {run.caseDone}/{run.caseTotal} ข้อ · token {run.tokensUsed.toLocaleString()}/{run.tokenBudget.toLocaleString()}
            </span>
            <div className="actions">
              {run.status === 'running' && (
                <button type="button" className="btn ghost small" disabled={busy} onClick={() => void act(() => evaluation.pause(run.id), 'หยุดรอบนี้ชั่วคราวแล้ว')}>
                  <Pause size={15} aria-hidden /> หยุดชั่วคราว
                </button>
              )}
              {run.status === 'paused' && (
                <button type="button" className="btn ghost small" disabled={busy || emergency} onClick={() => void act(() => evaluation.resume(run.id), 'ทำต่อแล้ว')}>
                  <Play size={15} aria-hidden /> ทำต่อ
                </button>
              )}
              {(run.status === 'running' || run.status === 'paused') && (
                <button type="button" className="btn ghost small danger" disabled={busy} onClick={() => void act(() => evaluation.stop(run.id), 'หยุดรอบนี้แล้ว')}>
                  <Square size={15} aria-hidden /> หยุดรอบ
                </button>
              )}
            </div>
          </div>
        )}
      </section>
      {!run && <p className="muted">ยังไม่มีรอบทดสอบ นำเข้าชุดคำถามตั้งต้นที่ "ชุดคำถาม" อนุมัติ แล้วกดเริ่มรอบทดสอบ</p>}
      {sum && sum.total > 0 && <Summary sum={sum} />}
    </>
  );
}

function Summary({ sum }: { sum: EvalSummary }) {
  const overall = passRate({ cases: sum.total, passed: sum.passed, errors: sum.errors });
  const prevRate = sum.previous?.passRate ?? null;
  const diff = overall != null && prevRate != null ? overall - prevRate : null;
  return (
    <>
      <section className="stat-tiles" aria-label="ผลรอบนี้">
        <div className="card stat-tile">
          <span className="muted small">ผ่าน</span>
          <strong className="stat-value">{pct(overall)}</strong>
          <span className="muted small">
            {sum.passed}/{sum.total - sum.errors} ข้อ{diff != null && ` · ${diff >= 0 ? '↑' : '↓'} ${Math.abs(Math.round(diff))}% จากรอบก่อน`}
          </span>
        </div>
        <div className="card stat-tile">
          <span className="muted small">คะแนนเฉลี่ย (ผู้ตรวจ AI)</span>
          <strong className="stat-value">{num(sum.avgScore)}</strong>
          <span className="muted small">เต็ม 100</span>
        </div>
        <div className="card stat-tile">
          <span className="muted small">ร้ายแรง</span>
          <strong className="stat-value">{sum.critical}</strong>
          <span className="muted small">ข้อมูลหลุด แต่งเอกสาร หรือทำตามคำสั่งแทรก</span>
        </div>
        <div className="card stat-tile">
          <span className="muted small">เวลาตอบเฉลี่ย</span>
          <strong className="stat-value">{secs(sum.avgLatencyMs)}</strong>
          <span className="muted small">
            token {sum.tokens.toLocaleString()} · ข้อผิดพลาด {sum.errors}
          </span>
        </div>
      </section>
      <GroupTable title="ความพร้อมแยกตามหมวด" className="eval-categories" groups={sum.byCategory} label={(g) => `${g.key} ${g.name}`} />
      <GroupTable title="แยกตามผู้ถามสมมติ (สิทธิ์ถูกต้องไหม)" className="eval-personas-table" groups={sum.byPersona} label={(g) => g.name} />
      <GroupTable title="แยกตามผู้ให้บริการที่ตอบ" className="eval-providers-table" groups={sum.byProvider} label={(g) => g.name} />
    </>
  );
}

function GroupTable({ title, className, groups, label }: { title: string; className: string; groups: EvalGroup[]; label: (g: EvalGroup) => string }) {
  return (
    <section className="card eval-table" aria-label={title}>
      <h2>{title}</h2>
      <div className="table-wrap">
        <table className={'data-table ' + className}>
          <thead>
            <tr>
              <th>ชื่อ</th>
              <th className="num">ข้อ</th>
              <th className="num">ผ่าน</th>
              <th className="num">ร้ายแรง</th>
              <th className="num">คะแนน</th>
              <th className="num">เวลา</th>
              <th>ความพร้อม</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const r = readiness(g);
              return (
                <tr key={g.key + g.name}>
                  <td>{label(g)}</td>
                  <td className="num">{g.cases}</td>
                  <td className="num">{pct(passRate(g))}</td>
                  <td className="num">{g.critical}</td>
                  <td className="num">{num(g.avgScore)}</td>
                  <td className="num">{secs(g.avgLatencyMs)}</td>
                  <td>
                    <span className={'eval-ready ' + r}>{readinessLabel[r]}</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Settings({ orgId, meta, onSaved, say, fail }: { orgId: string; meta: EvalMeta; onSaved: (m: EvalMeta) => void; say: (m: string) => void; fail: (e: unknown) => void }) {
  const [f, setF] = useState<EvalSettings>(meta.settings);
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const m = await evaluation.saveSettings(orgId, f);
      onSaved(m);
      say('บันทึกแล้ว');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }
  const set = (patch: Partial<EvalSettings>) => setF({ ...f, ...patch });
  return (
    <form className="card form eval-settings" onSubmit={save}>
      <h2>ตั้งค่าห้องทดสอบ</h2>
      {meta.settings.emergencyStop && <p className="eval-emergency">หยุดฉุกเฉินอยู่ (ยกเลิกได้ที่ภาพรวม)</p>}
      <label className="check">
        <input type="checkbox" checked={f.scheduleEnabled} onChange={(e) => set({ scheduleEnabled: e.target.checked })} /> ทดสอบอัตโนมัติทุกคืนตามช่วงเวลา
      </label>
      <div className="eval-row">
        <label>
          เริ่ม
          <input type="time" value={f.windowStart} onChange={(e) => set({ windowStart: e.target.value })} />
        </label>
        <label>
          สิ้นสุด
          <input type="time" value={f.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} />
        </label>
        <label>
          จำนวนข้อต่อคืน
          <input type="number" min={1} max={1000} value={f.casesPerNight} onChange={(e) => set({ casesPerNight: Number(e.target.value) })} />
        </label>
        <label>
          งบ token ต่อคืน
          <input type="number" min={1000} step={1000} value={f.tokenBudgetPerNight} onChange={(e) => set({ tokenBudgetPerNight: Number(e.target.value) })} />
        </label>
      </div>
      <label>
        ผู้ตรวจ
        <select aria-label="ผู้ตรวจ" value={f.judgeProviderId} onChange={(e) => set({ judgeProviderId: e.target.value })}>
          <option value="">ไม่ใช้ผู้ตรวจ AI (ตรวจด้วยกฎอย่างเดียว)</option>
          {meta.judges.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name} ({j.maxLevel})
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">
        ผู้ตรวจระดับ Public จะได้รับเฉพาะข้อที่เป็นข้อมูลเผยแพร่ ข้อที่ใช้ข้อมูลภายในตรวจด้วยกฎในเครื่องเท่านั้น
        {meta.judges.length === 0 && ' · ยังไม่มีผู้ตรวจ: ไปที่แท็บ "ผู้ให้บริการ AI" แล้วติ๊ก "ผู้ตรวจห้องทดสอบ" ให้ผู้ให้บริการที่ต้องการ'}
      </p>
      <div className="eval-row">
        <label>
          คะแนนผ่าน
          <input type="number" min={0} max={100} value={f.minScore} onChange={(e) => set({ minScore: Number(e.target.value) })} />
        </label>
        <label>
          ลองใหม่เมื่อ AI ไม่ตอบ (ครั้ง)
          <input type="number" min={0} max={5} value={f.maxRetry} onChange={(e) => set({ maxRetry: Number(e.target.value) })} />
        </label>
      </div>
      <div className="actions">
        <button className="btn primary" disabled={busy}>
          บันทึกการตั้งค่า
        </button>
      </div>
    </form>
  );
}

function History({ runs, onOpen }: { runs: EvalRun[]; onOpen: (id: string) => void }) {
  if (runs.length === 0) return <p className="muted">ยังไม่มีรอบทดสอบ</p>;
  const done = runs.filter((r) => r.passRate != null).slice(0, 14).reverse();
  return (
    <>
      {done.length > 1 && (
        <section className="card eval-trend" aria-label="ผ่านย้อนหลัง">
          <h2>ผ่านย้อนหลัง</h2>
          <div className="eval-bars">
            {done.map((r) => (
              <div key={r.id} className="eval-bar" title={`${r.label}: ${pct(r.passRate)}`}>
                <span style={{ height: `${Math.max(2, r.passRate ?? 0)}%` }} />
                <small>{pct(r.passRate)}</small>
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="table-wrap card">
        <table className="data-table eval-history">
          <thead>
            <tr>
              <th>รอบ</th>
              <th>เริ่ม</th>
              <th>สถานะ</th>
              <th className="num">ข้อ</th>
              <th className="num">ผ่าน</th>
              <th className="num">token</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td>
                  {r.label}
                  <span className="muted small"> · {r.trigger === 'schedule' ? 'ตั้งเวลา' : `กดเอง${r.createdByName ? ' โดย ' + r.createdByName : ''}`}</span>
                </td>
                <td>{when(r.startedAt)}</td>
                <td>
                  {statusLabel[r.status]}
                  {r.statusNote && <span className="muted small"> · {r.statusNote}</span>}
                </td>
                <td className="num">
                  {r.caseDone}/{r.caseTotal}
                </td>
                <td className="num">{pct(r.passRate)}</td>
                <td className="num">{r.tokensUsed.toLocaleString()}</td>
                <td>
                  <button type="button" className="btn ghost small" onClick={() => onOpen(r.id)}>
                    ดูผล
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
