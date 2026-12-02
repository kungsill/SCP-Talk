import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Bot, Copy, Download, FileText, Pencil, Sparkles, Trash2 } from 'lucide-react';
import { api, errorMessage, isMeetingHost, type Meeting, type MeetingTranscript } from '../lib/api';
import { isMeetingSite, meetingSiteUrl } from '../lib/site';
import { formatDate, formatTime } from '../lib/time';
import { saveBlob } from '../lib/download';
import { SUMMARY_PROMPT } from '../lib/aiprompt';

const PREVIEW = 12;

/** The meeting's summary and what was said (speech turned into text in the room). */
export function MeetingRecord({ m, me }: { m: Meeting; me?: string }) {
  const [rec, setRec] = useState<MeetingTranscript | null>(null);
  const [error, setError] = useState('');
  const [all, setAll] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<'' | 'all' | 'prompt'>('');
  const host = isMeetingHost(m, me);
  const organizer = m.organizerId === me;

  useEffect(() => {
    api
      .transcript(m.id)
      .then(setRec)
      .catch((e) => setError(errorMessage(e)));
  }, [m.id]);

  if (!rec) return error ? <p className="error">{error}</p> : null;
  const text = rec.lines.map((l) => `[${formatTime(l.at)}] ${l.speaker}: ${l.text}`).join('\n');
  const header = `${m.title}\n${formatDate(m.startAt)} ${formatTime(m.startAt)}-${formatTime(m.endAt)} น. · ผู้จัด ${m.organizerName}\n\n`;
  const shown = all ? rec.lines : rec.lines.slice(-PREVIEW);
  const aiLink = isMeetingSite() ? '/ai' : meetingSiteUrl() ? meetingSiteUrl() + '/ai' : '';
  const via = rec.summary?.via.startsWith('mcp:') ? `ผ่าน ${rec.summary.via.slice(4)}` : 'บนเว็บ';

  function copyOut(which: 'all' | 'prompt', body: string) {
    void navigator.clipboard
      .writeText(body)
      .then(() => {
        setCopied(which);
        setTimeout(() => setCopied(''), 2500);
      })
      .catch(() => undefined);
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      const r = await api.saveSummary(m.id, editing ?? '');
      setRec((x) => (x ? { ...x, summary: r.summary } : x));
      setEditing(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="card meet-section meet-summary" aria-label="สรุปการประชุม">
        <div className="meet-section-head">
          <h2>
            <FileText size={18} aria-hidden /> สรุปการประชุม
          </h2>
          {host && editing === null && (
            <button className="btn ghost small" onClick={() => setEditing(rec.summary?.text ?? '')}>
              <Pencil size={15} aria-hidden /> {rec.summary ? 'แก้ไขสรุป' : 'เขียนสรุป'}
            </button>
          )}
        </div>
        {editing !== null ? (
          <div className="form">
            <textarea rows={10} value={editing} maxLength={20000} onChange={(e) => setEditing(e.target.value)} aria-label="สรุปการประชุม" placeholder="มติที่ประชุม งานที่มอบหมาย ผู้รับผิดชอบ และกำหนดเสร็จ" />
            <div className="actions">
              <button className="btn ghost small" disabled={busy} onClick={() => setEditing(null)}>
                ยกเลิก
              </button>
              <button className="btn primary small" disabled={busy} onClick={() => void save()}>
                บันทึกสรุป
              </button>
            </div>
          </div>
        ) : rec.summary ? (
          <>
            <p className="pre">{rec.summary.text}</p>
            <p className="muted small">
              บันทึกโดย {rec.summary.authorName || 'ไม่ทราบชื่อ'} {via} · {formatDate(rec.summary.updatedAt)} {formatTime(rec.summary.updatedAt)} น.
            </p>
          </>
        ) : (
          <p className="muted">
            ยังไม่มีสรุป
            {host && aiLink && (
              <>
                {' '}
                · ให้ AI ของคุณสรุปจากข้อความด้านล่างได้ที่{' '}
                {isMeetingSite() ? (
                  <Link to="/ai">
                    <Bot size={14} aria-hidden /> เชื่อม AI ช่วยสรุป
                  </Link>
                ) : (
                  <a href={aiLink}>
                    <Bot size={14} aria-hidden /> เว็บประชุม › เชื่อม AI ช่วยสรุป
                  </a>
                )}
              </>
            )}
          </p>
        )}
        {error && <p className="error">{error}</p>}
      </section>

      <section className="card meet-section meet-transcript" aria-label="ข้อความจากการประชุม">
        <div className="meet-section-head">
          <h2>ข้อความจากการประชุม {rec.lines.length > 0 && <span className="muted small">{rec.lines.length} ประโยค</span>}</h2>
          {rec.lines.length > 0 && (
            <div className="actions">
              <button className="btn ghost small" onClick={() => copyOut('all', header + text)}>
                <Copy size={15} aria-hidden /> {copied === 'all' ? 'คัดลอกแล้ว' : 'คัดลอกทั้งหมด'}
              </button>
              <button className="btn ghost small" title="คัดลอกข้อความพร้อมคำสั่งให้ AI สรุป ไปวางใน AI ตัวไหนก็ได้" onClick={() => copyOut('prompt', SUMMARY_PROMPT + '\n\n---\n' + header + text)}>
                <Sparkles size={15} aria-hidden /> {copied === 'prompt' ? 'คัดลอกแล้ว วางใน AI ได้เลย' : 'คัดลอกพร้อมคำสั่งสรุป'}
              </button>
              <button className="btn ghost small" onClick={() => saveBlob(new Blob([header + text + '\n'], { type: 'text/plain;charset=utf-8' }), `${m.title} ${formatDate(m.startAt)}.txt`)}>
                <Download size={15} aria-hidden /> ดาวน์โหลด .txt
              </button>
              {organizer && (
                <button
                  className="btn ghost small danger"
                  onClick={() => {
                    if (!window.confirm('ลบข้อความจากการประชุมนี้ทั้งหมด? กู้คืนไม่ได้')) return;
                    void api
                      .deleteTranscript(m.id)
                      .then(() => setRec({ ...rec, lines: [] }))
                      .catch((e) => setError(errorMessage(e)));
                  }}
                >
                  <Trash2 size={15} aria-hidden /> ลบ
                </button>
              )}
            </div>
          )}
        </div>
        {rec.lines.length === 0 ? (
          <p className="muted">
            {rec.transcribe
              ? 'ยังไม่มีข้อความ ระหว่างประชุม เบราว์เซอร์ของแต่ละคน (Chrome หรือ Edge บนคอมพิวเตอร์) จะถอดเสียงจากไมค์ของตัวเองเป็นข้อความมาเก็บไว้ที่นี่'
              : 'ผู้จัดปิดการถอดเสียงของการประชุมนี้'}
          </p>
        ) : (
          <>
            {!all && rec.lines.length > PREVIEW && (
              <button className="btn ghost small" onClick={() => setAll(true)}>
                แสดงทั้งหมด {rec.lines.length} ประโยค
              </button>
            )}
            <ol className="transcript">
              {shown.map((l, i) => (
                <li key={i}>
                  <span className="muted small">{formatTime(l.at)}</span> <strong>{l.speaker}</strong> {l.text}
                </li>
              ))}
            </ol>
            <p className="muted small">ถอดจากเสียงพูดอัตโนมัติ ชื่อคนและศัพท์เฉพาะอาจผิด ตรวจก่อนใช้อ้างอิง</p>
          </>
        )}
      </section>
    </>
  );
}
