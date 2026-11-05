import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, errorMessage, type Attendance, type Meeting } from '../lib/api';
import { useSession } from '../lib/session';
import { canJoin, formatDate, formatRange, formatTime, meetingPhase } from '../lib/time';
import { phaseLabel, useNow } from './MeetingsPage';

const responseLabel: Record<string, string> = {
  accepted: 'ตอบรับ',
  declined: 'ปฏิเสธ',
  tentative: 'อาจเข้าร่วม',
  pending: 'รอตอบ',
};

export function MeetingDetailPage() {
  const { id = '' } = useParams();
  const { user } = useSession();
  const [m, setM] = useState<Meeting | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [attendance, setAttendance] = useState<Attendance[] | null>(null);
  const now = useNow(15_000);

  useEffect(() => {
    api
      .meeting(id)
      .then(setM)
      .catch((e) => setError(errorMessage(e)));
  }, [id]);

  const isOrganizer = !!m && m.organizerId === user?.id;
  useEffect(() => {
    if (!isOrganizer) return;
    api
      .attendance(id)
      .then(setAttendance)
      .catch(() => setAttendance(null));
  }, [id, isOrganizer]);

  async function act(fn: () => Promise<Meeting>) {
    setError('');
    try {
      setM(await fn());
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(`${location.origin}/meet/${id}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('คัดลอกไม่สำเร็จ');
    }
  }

  if (!m) return error ? <p className="error">{error}</p> : <p className="muted">กำลังโหลด…</p>;
  const phase = meetingPhase(m, now);
  const organizer = m.organizerId === user?.id;
  const joinable = canJoin(phase);

  return (
    <article className="card detail">
      <div className="page-head">
        <h1>{m.title}</h1>
        <span className={'chip ' + phase}>{phaseLabel[phase]}</span>
      </div>
      <p>{formatRange(m.startAt, m.endAt)}</p>
      {m.location && <p className="muted">สถานที่: {m.location}</p>}
      {m.description && <p className="pre">{m.description}</p>}
      <p className="muted small">ผู้จัด: {m.organizerName}</p>

      <div className="actions wrap">
        {joinable ? (
          <Link className="btn primary" to={`/meet/${m.id}`}>
            เข้าห้องประชุม
          </Link>
        ) : (
          phase === 'upcoming' && (
            <span className="muted small">
              ห้องเปิดก่อนเริ่ม 15 นาที ({formatDate(m.startAt - 15 * 60_000)} {formatTime(m.startAt - 15 * 60_000)} น.)
            </span>
          )
        )}
        {phase !== 'cancelled' && phase !== 'ended' && (
          <button className="btn ghost" onClick={copyLink}>
            {copied ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์'}
          </button>
        )}
        {organizer && phase !== 'cancelled' && phase !== 'ended' && (
          <>
            <Link className="btn ghost" to={`/meetings/${m.id}/edit`}>
              แก้ไข
            </Link>
            <button
              className="btn danger"
              onClick={() => {
                if (window.confirm('ยกเลิกการประชุมนี้และแจ้งผู้เข้าร่วมทุกคน?')) act(() => api.cancel(m.id));
              }}
            >
              ยกเลิกการประชุม
            </button>
          </>
        )}
      </div>

      {!organizer && phase !== 'cancelled' && phase !== 'ended' && (
        <div className="respond">
          <span className="muted small">คำตอบของคุณ:</span>
          {(['accepted', 'tentative', 'declined'] as const).map((r) => (
            <button key={r} className={'btn small ' + (m.myResponse === r ? 'primary' : 'ghost')} onClick={() => act(() => api.respond(m.id, r))}>
              {responseLabel[r]}
            </button>
          ))}
        </div>
      )}

      <h2 className="section-title">ผู้เข้าร่วม ({m.participants.length})</h2>
      <ul className="people">
        {m.participants.map((p) => (
          <li key={p.userId}>
            <span className="avatar" aria-hidden>
              {p.displayName.slice(0, 1)}
            </span>
            <span>{p.displayName}</span>
            <span className={'chip small ' + p.response}>{p.userId === m.organizerId ? 'ผู้จัด' : responseLabel[p.response] ?? p.response}</span>
          </li>
        ))}
      </ul>
      {organizer && attendance && attendance.length > 0 && (
        <>
          <h2 className="section-title">บันทึกการเข้าห้อง</h2>
          <table className="attendance">
            <thead>
              <tr>
                <th>ชื่อ</th>
                <th>เข้า</th>
                <th>ออก</th>
                <th>นาที</th>
              </tr>
            </thead>
            <tbody>
              {attendance.map((a, i) => (
                <tr key={i}>
                  <td>{a.displayName}</td>
                  <td>{formatTime(a.joinedAt)}</td>
                  <td>{a.leftAt ? formatTime(a.leftAt) : 'อยู่ในห้อง'}</td>
                  <td>{Math.max(0, Math.round(((a.leftAt ?? now) - a.joinedAt) / 60_000))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
