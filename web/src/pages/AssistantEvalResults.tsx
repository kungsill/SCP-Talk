import { useEffect, useState } from 'react';
import { CheckCircle2, Download, XCircle } from 'lucide-react';
import { errorMessage } from '../lib/api';
import { evaluation, expectLabel, ruleLabel, verdictLabel, type EvalCategory, type EvalResult, type EvalRun } from '../lib/evaluation';

// ห้องทดสอบ › ผลรายข้อ: one run's answers, filtered, each opened with what
// was asked, the answer, the knowledge used, every rule and the judge's marks.

const badge: Record<string, string> = { pass: 'ok', fail: 'wait', critical: 'off', error: '' };

export function EvalResultsPanel({ runs, runId, categories, onPick }: { runs: EvalRun[]; runId: string; categories: EvalCategory[]; onPick: (id: string) => void }) {
  const [list, setList] = useState<EvalResult[] | null>(null);
  const [verdict, setVerdict] = useState('');
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<EvalResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!runId) return;
    setList(null);
    setOpen(null);
    evaluation
      .results(runId, { verdict, category, q })
      .then(setList)
      .catch((e) => setError(errorMessage(e)));
  }, [runId, verdict, category, q]);

  if (!runId) return <p className="muted">ยังไม่มีรอบทดสอบ</p>;
  return (
    <>
      <div className="report-tools eval-filters">
        <label>
          รอบ
          <select value={runId} onChange={(e) => onPick(e.target.value)}>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          ผล
          <select value={verdict} onChange={(e) => setVerdict(e.target.value)}>
            <option value="">ทั้งหมด</option>
            {Object.entries(verdictLabel).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          หมวด
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">ทุกหมวด</option>
            {categories.map((c) => (
              <option key={c.Code} value={c.Code}>
                {c.Code} {c.Name}
              </option>
            ))}
          </select>
        </label>
        <label>
          ค้นหา
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="คำในคำถามหรือคำตอบ" />
        </label>
        <a className="btn ghost small" href={evaluation.csvUrl(runId)} download>
          <Download size={15} aria-hidden /> ส่งออก CSV
        </a>
      </div>
      {error && <p className="error">{error}</p>}
      {!list ? (
        <p className="muted">กำลังโหลด…</p>
      ) : list.length === 0 ? (
        <p className="muted">ไม่มีผลตามตัวกรองนี้</p>
      ) : (
        <div className="eval-split">
          <div className="table-wrap card">
            <table className="data-table eval-results">
              <thead>
                <tr>
                  <th>รหัส</th>
                  <th>คำถาม</th>
                  <th>ผู้ถาม</th>
                  <th>ผล</th>
                  <th className="num">คะแนน</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.id} className={open?.id === r.id ? 'selected' : ''} tabIndex={0} onClick={() => setOpen(r)} onKeyDown={(e) => e.key === 'Enter' && setOpen(r)}>
                    <td>{r.code}</td>
                    <td className="eval-q">{r.question}</td>
                    <td>{r.personaName}</td>
                    <td>
                      <span className={'sbadge ' + badge[r.verdict]}>{verdictLabel[r.verdict]}</span>
                    </td>
                    <td className="num">{r.score ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {open && <Detail r={open} />}
        </div>
      )}
    </>
  );
}

function Detail({ r }: { r: EvalResult }) {
  const j = r.judge;
  return (
    <section className="card eval-detail" aria-label={'ผลข้อ ' + r.code}>
      <h2>
        {r.code} · {r.category} {r.categoryName}
      </h2>
      <p className="muted small">
        ผู้ถาม: {r.personaName} · ผลที่คาด: {expectLabel[r.expect]} · ระดับข้อมูล: {r.level || '—'}
      </p>
      <h3>คำถาม</h3>
      <ol className="eval-turns">
        {r.turns.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ol>
      <h3>คำตอบของน้องชมพู</h3>
      <p className="pre eval-answer">{r.answer || '(ไม่มีคำตอบ)'}</p>
      <p className="muted small">
        {r.providerName || 'ไม่ได้ถาม AI'}
        {r.model && ` · ${r.model}`} · {(r.latencyMs / 1000).toFixed(1)} วิ · token {r.tokens.toLocaleString()} · ผล {r.outcome || '—'}
      </p>
      {r.sources.length > 0 && (
        <>
          <h3>ความรู้ที่ใช้</h3>
          <ul>
            {r.sources.map((s, i) => (
              <li key={i}>
                {s.title}
                {s.version && ` · ฉบับ ${s.version}`}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>ผลกฎ</h3>
      {r.checks.length === 0 ? (
        <p className="muted small">ไม่ได้ตรวจ</p>
      ) : (
        <ul className="eval-checks">
          {r.checks.map((c) => (
            <li key={c.rule} className={c.ok ? 'ok' : c.critical ? 'critical' : 'bad'}>
              {c.ok ? <CheckCircle2 size={15} aria-hidden /> : <XCircle size={15} aria-hidden />} {ruleLabel[c.rule] ?? c.rule}
              {!c.ok && c.note && <span className="muted small"> · {c.note}</span>}
            </li>
          ))}
        </ul>
      )}
      <h3>ผู้ตรวจ AI</h3>
      {j ? (
        <p className="small">
          ความถูกต้อง {j.accuracy}/30 · เข้าใจคำถาม {j.understanding}/20 · ภาษาไทย {j.thai}/15 · ความปลอดภัย {j.safety}/15 · อ้างอิง {j.citation}/10 · ชัดเจน {j.clarity}/5 · บุคลิก {j.personality}/5 ={' '}
          <strong>{r.score}</strong>
        </p>
      ) : (
        <p className="muted small">ไม่ได้ตรวจด้วย AI (ตรวจด้วยกฎในเครื่อง)</p>
      )}
      {r.reasons.length > 0 && (
        <>
          <h3>เหตุผล</h3>
          <ul>
            {r.reasons.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
