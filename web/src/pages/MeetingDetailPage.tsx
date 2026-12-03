import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Check, ChevronLeft, Clock, Crown, DoorOpen, HelpCircle, Link2, MapPin, Pencil, UserRound, Video, X } from 'lucide-react';
import { api, errorMessage, isMeetingHost, type Attendance, type Meeting } from '../lib/api';
import { dateTile, durationText, replyCounts, startsText } from '../lib/meetview';
import { useSession } from '../lib/session';
import { canJoin, formatDate, formatRange, formatTime, meetingPhase } from '../lib/time';
import { Avatar } from './Avatar';
import { GuestLinkCard } from './GuestLink';
import { Loading } from './Loading';
import { MeetingRecord } from './MeetingRecord';
import { phaseLabel, phaseTone, useNow } from './MeetingsPage';

const responseLabel: Record<string, string> = {
  accepted: 'ตอบรับ',
  declined: 'ปฏิเสธ',
  tentative: 'อาจเข้าร่วม',
  pending: 'รอตอบ',
};

const responseTone: Record<string, string> = { accepted: 'ok', tentative: 'wait', declined: 'off', pending: 'mute' };

const replies = [
  { key: 'accepted', icon: Check },
  { key: 'tentative', icon: HelpCircle },
  { key: 'declined', icon: X },
] as const;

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

  /** The organizer adds or drops one co-host; the rest stay as they are. */
  function toggleCohost(uid: string) {
    if (!m) return;
    const cur = m.participants.filter((p) => p.role === 'cohost' && p.userId !== m.organizerId).map((p) => p.userId);
    const next = cur.includes(uid) ? cur.filter((u) => u !== uid) : [...cur, uid];
    return act(() => api.updateMeeting(m.id, { cohostIds: next }));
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

  if (!m)
    return error ? (
      <p className="error" role="alert">
        {error}
      </p>
    ) : (
      <Loading />
    );
  const phase = meetingPhase(m, now);
  const organizer = isOrganizer;
  const joinable = canJoin(phase);
  const open = phase !== 'cancelled' && phase !== 'ended';
  const tile = dateTile(m.startAt);
  const counts = replyCounts(m.participants, m.organizerId);
  const opensAt = m.startAt - 15 * 60_000;

  return (
    <div className="meet-detail">
      <Link to="/meetings" className="back-link">
        <ChevronLeft size={18} aria-hidden />
        การประชุมทั้งหมด
      </Link>

      <article className={'card meet-hero ' + phase}>
        <div className="meet-hero-top">
          <div className="date-tile" aria-hidden>
            <span>{tile.month}</span>
            <strong>{tile.day}</strong>
          </div>
          <div className="grow">
            <h1>{m.title}</h1>
            <div className="meet-status">
              <span className={'sbadge ' + phaseTone[phase]}>{phaseLabel[phase]}</span>
              {joinable && <span className="muted small">{startsText(m, now)}</span>}
            </div>
          </div>
        </div>

        <ul className="meet-facts">
          <li>
            <Clock size={17} aria-hidden />
            <span>
              {formatRange(m.startAt, m.endAt)} <span className="muted">· {durationText(m.startAt, m.endAt)}</span>
            </span>
          </li>
          {m.location && (
            <li>
              <MapPin size={17} aria-hidden />
              <span>{m.location}</span>
            </li>
          )}
          <li>
            <UserRound size={17} aria-hidden />
            <span>ผู้จัด {m.organizerName}</span>
          </li>
          {m.lobbyEnabled && open && (
            <li>
              <DoorOpen size={17} aria-hidden />
              <span>มีห้องรอ ผู้จัดหรือโฮสต์ร่วมอนุญาตก่อนเข้าห้อง</span>
            </li>
          )}
        </ul>
        {m.description && <p className="pre meet-desc">{m.description}</p>}

        {open && (
          <div className="meet-actions">
            {joinable ? (
              <Link className="btn primary meet-join" to={`/meet/${m.id}`}>
                <Video size={19} aria-hidden />
                เข้าห้องประชุม
              </Link>
            ) : (
              <span className="meet-opens">
                <Clock size={15} aria-hidden />
                ห้องเปิดก่อนเริ่ม 15 นาที ({formatDate(opensAt)} {formatTime(opensAt)} น.)
              </span>
            )}
            <button className="btn ghost" onClick={copyLink}>
              <Link2 size={17} aria-hidden />
              {copied ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์'}
            </button>
            {organizer && (
              <>
                <Link className="btn ghost" to={`/meetings/${m.id}/edit`}>
                  <Pencil size={16} aria-hidden />
                  แก้ไข
                </Link>
                <button
                  className="btn danger"
                  onClick={() => {
                    if (window.confirm('ยกเลิกการประชุมนี้และแจ้งผู้เข้าร่วมทุกคน?')) act(() => api.cancel(m.id));
                  }}
                >
                  <X size={16} aria-hidden />
                  ยกเลิกการประชุม
                </button>
              </>
            )}
          </div>
        )}

        {!organizer && open && (
          <div className="meet-reply">
            <span className="small">คุณจะเข้าร่วมไหม</span>
            <div className="seg" role="group" aria-label="คำตอบของคุณ">
              {replies.map(({ key, icon: Icon }) => (
                <button key={key} aria-pressed={m.myResponse === key} className={m.myResponse === key ? 'active reply-' + key : ''} onClick={() => act(() => api.respond(m.id, key))}>
                  <Icon size={15} aria-hidden />
                  {responseLabel[key]}
                </button>
              ))}
            </div>
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </article>

      {open && isMeetingHost(m, user?.id) && (
        <section className="card meet-section">
          <GuestLinkCard meetingId={m.id} title={m.title} />
        </section>
      )}

      <section className="card meet-section">
        <div className="meet-section-head">
          <h2>ผู้เข้าร่วม {m.participants.length} คน</h2>
          <div className="meet-replies">
            {(['accepted', 'tentative', 'declined', 'pending'] as const)
              .filter((k) => counts[k] > 0)
              .map((k) => (
                <span key={k} className={'sbadge ' + responseTone[k]}>
                  {responseLabel[k]} {counts[k]}
                </span>
              ))}
          </div>
        </div>
        <ul className="meet-people">
          {m.participants.map((p) => (
            <li key={p.userId}>
              <Avatar name={p.displayName} userId={p.userId} fileId={p.avatarFileId} />
              <span className="grow">
                {p.displayName}
                {p.role === 'cohost' && p.userId !== m.organizerId && !(organizer && open) && <span className="muted small"> · โฮสต์ร่วม</span>}
              </span>
              {organizer && open && p.userId !== m.organizerId && (
                <button
                  type="button"
                  className={'cohost-toggle' + (p.role === 'cohost' ? ' on' : '')}
                  aria-pressed={p.role === 'cohost'}
                  aria-label={'ให้ ' + p.displayName + ' เป็นโฮสต์ร่วม'}
                  title={p.role === 'cohost' ? 'โฮสต์ร่วม: ดูแลห้องแทนคุณได้ (กดเพื่อยกเลิก)' : 'ตั้งเป็นโฮสต์ร่วม: ให้ช่วยดูแลห้องแทนคุณ'}
                  onClick={() => void toggleCohost(p.userId)}
                >
                  <Crown size={15} aria-hidden />
                  {p.role === 'cohost' && <span>โฮสต์ร่วม</span>}
                </button>
              )}
              {p.userId === m.organizerId ? (
                <span className="sbadge brand">ผู้จัด</span>
              ) : (
                <span className={'sbadge ' + (responseTone[p.response] ?? 'mute')}>{responseLabel[p.response] ?? p.response}</span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <MeetingRecord m={m} me={user?.id} />

      {organizer && attendance && attendance.length > 0 && (
        <section className="card meet-section">
          <div className="meet-section-head">
            <h2>บันทึกการเข้าห้อง</h2>
          </div>
          <div className="table-scroll">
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
                    <td>{a.leftAt ? formatTime(a.leftAt) : <span className="sbadge ok">อยู่ในห้อง</span>}</td>
                    <td>{Math.max(0, Math.round(((a.leftAt ?? now) - a.joinedAt) / 60_000))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
