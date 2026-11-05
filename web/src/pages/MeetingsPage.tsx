import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, errorMessage, type Meeting } from '../lib/api';
import { canJoin, formatRange, meetingPhase, type Phase } from '../lib/time';
import { useOrg } from './Layout';

const DAY = 86_400_000;

export const phaseLabel: Record<Phase, string> = {
  live: 'กำลังประชุม',
  soon: 'ใกล้เริ่ม',
  upcoming: 'กำหนดการ',
  ended: 'จบแล้ว',
  cancelled: 'ยกเลิก',
};

export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function MeetingsPage() {
  const { org } = useOrg();
  const [meetings, setMeetings] = useState<Meeting[] | null>(null);
  const [error, setError] = useState('');
  const now = useNow();

  useEffect(() => {
    const t = Date.now();
    api
      .meetings(t - 7 * DAY, t + 90 * DAY)
      .then(setMeetings)
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const mine = (meetings ?? []).filter((m) => !org || m.orgId === org.id);
  const active = mine.filter((m) => canJoin(meetingPhase(m, now)));
  const upcoming = mine.filter((m) => meetingPhase(m, now) === 'upcoming');
  const past = mine.filter((m) => ['ended', 'cancelled'].includes(meetingPhase(m, now))).reverse();

  return (
    <>
      <div className="page-head">
        <h1>การประชุม</h1>
        <div className="actions">
          <Link className="btn" to="/meetings/new">
            นัดประชุม
          </Link>
          <Link className="btn primary" to="/meetings/new?instant=1">
            ประชุมทันที
          </Link>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {meetings === null && !error && <p className="muted">กำลังโหลด…</p>}
      {meetings && mine.length === 0 && (
        <div className="card empty">
          <p>ยังไม่มีการประชุมในช่วงนี้</p>
          <p className="muted">กด "ประชุมทันที" เพื่อเปิดห้องและเชิญเพื่อนร่วมงาน</p>
          {org && org.memberCount <= 1 && (
            <p>
              องค์กรยังมีคุณคนเดียว <Link to="/org">ชวนเพื่อนร่วมงานด้วยรหัสเชิญ</Link>
            </p>
          )}
        </div>
      )}
      <Section title="เข้าร่วมได้ตอนนี้" items={active} now={now} join />
      <Section title="กำหนดการ" items={upcoming} now={now} />
      <Section title="ที่ผ่านมา (7 วัน)" items={past} now={now} />
    </>
  );
}

function Section({ title, items, now, join }: { title: string; items: Meeting[]; now: number; join?: boolean }) {
  if (items.length === 0) return null;
  return (
    <section>
      <h2 className="section-title">{title}</h2>
      <ul className="list">
        {items.map((m) => {
          const phase = meetingPhase(m, now);
          return (
            <li key={m.id} className="card row">
              <Link to={`/meetings/${m.id}`} className="row-main">
                <span className="row-title">{m.title}</span>
                <span className="muted small">
                  {formatRange(m.startAt, m.endAt)} · {m.participants.length} คน · โดย {m.organizerName}
                </span>
              </Link>
              <span className={'chip ' + phase}>{phaseLabel[phase]}</span>
              {join && (
                <Link className="btn primary" to={`/meet/${m.id}`}>
                  เข้าร่วม
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
