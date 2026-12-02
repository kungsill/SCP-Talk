import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Bot, CalendarDays, CalendarPlus, History, MapPin, Users, Video } from 'lucide-react';
import { api, errorMessage, type Meeting, type Participant } from '../lib/api';
import { durationText, meetingDays, startsText } from '../lib/meetview';
import { useSession } from '../lib/session';
import { isMeetingSite, meetingSiteUrl } from '../lib/site';
import { canJoin, formatRange, formatTime, meetingPhase, type Phase } from '../lib/time';
import { Avatar } from './Avatar';
import { useOrg } from './Layout';
import { Loading } from './Loading';

const DAY = 86_400_000;

export const phaseLabel: Record<Phase, string> = {
  live: 'กำลังประชุม',
  soon: 'ใกล้เริ่ม',
  upcoming: 'กำหนดการ',
  ended: 'จบแล้ว',
  cancelled: 'ยกเลิก',
};

/** Badge colour for each phase (.sbadge tones). */
export const phaseTone: Record<Phase, string> = {
  live: 'ok',
  soon: 'wait',
  upcoming: 'brand',
  ended: 'mute',
  cancelled: 'off',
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
  const { user } = useSession();
  const [meetings, setMeetings] = useState<Meeting[] | null>(null);
  const [error, setError] = useState('');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'past' ? 'past' : 'next';
  const now = useNow();

  useEffect(() => {
    const t = Date.now();
    api
      .meetings(t - 7 * DAY, t + 90 * DAY)
      .then(setMeetings)
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const mine = (meetings ?? []).filter((m) => !org || m.orgId === org.id);
  const live = mine.filter((m) => canJoin(meetingPhase(m, now))).sort((a, b) => a.startAt - b.startAt);
  const days = meetingDays(
    mine.filter((m) => meetingPhase(m, now) === 'upcoming'),
    now,
  );
  const past = mine.filter((m) => ['ended', 'cancelled'].includes(meetingPhase(m, now))).sort((a, b) => b.startAt - a.startAt);
  const waiting = mine.filter((m) => !['ended', 'cancelled'].includes(meetingPhase(m, now)) && awaitsMe(m, user?.id)).length;

  return (
    <div className="meetings-page">
      <div className="page-head">
        <div>
          <h1>การประชุม</h1>
          <p className="muted small">ประชุมออนไลน์ด้วยภาพและเสียง นัดล่วงหน้าหรือเริ่มทันที</p>
        </div>
        <div className="actions">
          {!isMeetingSite() && meetingSiteUrl() && (
            <button
              type="button"
              className="btn ghost"
              title="เปิดเว็บประชุมแยก ที่ต่อ AI ของคุณเองมาช่วยสรุปได้"
              onClick={() => {
                // Open the tab now (pop-up blockers), then send it there signed in.
                const tab = window.open('', '_blank');
                void api
                  .handoff('/meetings', 'meeting')
                  .then((h) => {
                    if (tab) tab.location.href = h.url ?? meetingSiteUrl() + '/meetings';
                  })
                  .catch(() => {
                    if (tab) tab.location.href = meetingSiteUrl() + '/meetings';
                  });
              }}
            >
              <Bot size={18} aria-hidden />
              เว็บประชุม + AI สรุป
            </button>
          )}
          <Link className="btn" to="/meetings/new">
            <CalendarPlus size={18} aria-hidden />
            นัดประชุม
          </Link>
          <Link className="btn primary" to="/meetings/new?instant=1">
            <Video size={18} aria-hidden />
            ประชุมทันที
          </Link>
        </div>
      </div>

      <div className="seg" role="tablist" aria-label="ช่วงเวลา">
        <button role="tab" aria-selected={tab === 'next'} className={tab === 'next' ? 'active' : ''} onClick={() => setParams({}, { replace: true })}>
          <CalendarDays size={16} aria-hidden />
          กำลังจะมา
          {waiting > 0 && (
            <span className="box-count" aria-label={`รอคุณตอบ ${waiting}`}>
              {waiting}
            </span>
          )}
        </button>
        <button role="tab" aria-selected={tab === 'past'} className={tab === 'past' ? 'active' : ''} onClick={() => setParams({ tab: 'past' }, { replace: true })}>
          <History size={16} aria-hidden />
          ที่ผ่านมา
        </button>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {meetings === null && !error && <Loading />}

      {meetings && tab === 'next' && (
        <>
          {live.length === 0 && days.length === 0 && (
            <div className="empty-state card">
              <CalendarDays size={40} aria-hidden />
              <p>ยังไม่มีการประชุมที่กำลังจะมา</p>
              <p className="small">กด "ประชุมทันที" เพื่อเปิดห้องและเชิญเพื่อนร่วมงาน หรือ "นัดประชุม" เพื่อนัดล่วงหน้า</p>
              {org && org.memberCount <= 1 && (
                <p className="small">
                  องค์กรยังมีคุณคนเดียว <Link to="/org">ชวนเพื่อนร่วมงานด้วยรหัสเชิญ</Link>
                </p>
              )}
            </div>
          )}
          {live.length > 0 && (
            <ul className="meet-live-list">
              {live.map((m) => {
                const phase = meetingPhase(m, now);
                return (
                  <li key={m.id} className={'meet-live card ' + phase}>
                    <div className="meet-live-top">
                      <span className={'sbadge ' + phaseTone[phase]}>{phaseLabel[phase]}</span>
                      <span className="muted small">{startsText(m, now)}</span>
                    </div>
                    <Link to={`/meetings/${m.id}`} className="row-main">
                      <span className="row-title">{m.title}</span>
                      <span className="muted small">
                        {formatTime(m.startAt)}–{formatTime(m.endAt)} น. · โดย {m.organizerName}
                        {m.location && ` · ${m.location}`}
                      </span>
                    </Link>
                    <div className="meet-live-foot">
                      <Faces people={m.participants} />
                      <Link className="btn primary" to={`/meet/${m.id}`}>
                        <Video size={18} aria-hidden />
                        เข้าร่วม
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {days.map((d) => (
            <section key={d.key} className="task-group meet-day">
              <h3 className={'task-group-title' + (d.label === 'วันนี้' ? ' today' : '')}>
                {d.label} <span className="muted">{d.items.length}</span>
              </h3>
              <ul className="meet-list card">
                {d.items.map((m) => (
                  <MeetingRow key={m.id} m={m} me={user?.id} />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}

      {meetings && tab === 'past' && (
        <>
          {past.length === 0 ? (
            <div className="empty-state card">
              <History size={40} aria-hidden />
              <p>ไม่มีการประชุมที่ผ่านมาใน 7 วัน</p>
            </div>
          ) : (
            <ul className="meet-list card">
              {past.map((m) => (
                <MeetingRow key={m.id} m={m} me={user?.id} phase={meetingPhase(m, now)} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/** An invite I have not answered (organizers have nothing to answer). */
function awaitsMe(m: Meeting, me?: string): boolean {
  return !!me && m.organizerId !== me && m.myResponse === 'pending';
}

function MeetingRow({ m, me, phase }: { m: Meeting; me?: string; phase?: Phase }) {
  const closed = phase === 'ended' || phase === 'cancelled';
  return (
    <li className={'meet-row' + (closed ? ' closed' : '')}>
      <div className="meet-time">
        <strong>{formatTime(m.startAt)}</strong>
        <span>{durationText(m.startAt, m.endAt)}</span>
      </div>
      <Link to={`/meetings/${m.id}`} className="row-main">
        <span className="row-title">{m.title}</span>
        <span className="meet-meta">
          {closed && <span>{formatRange(m.startAt, m.endAt)}</span>}
          {m.location && (
            <span>
              <MapPin size={13} aria-hidden /> {m.location}
            </span>
          )}
          <span>
            <Users size={13} aria-hidden /> {m.participants.length} คน
          </span>
          <span>โดย {m.organizerName}</span>
        </span>
      </Link>
      {phase && closed ? (
        <span className={'sbadge ' + phaseTone[phase]}>{phaseLabel[phase]}</span>
      ) : awaitsMe(m, me) ? (
        <span className="sbadge wait">รอคุณตอบ</span>
      ) : m.myResponse === 'declined' && m.organizerId !== me ? (
        <span className="sbadge mute">ไม่เข้าร่วม</span>
      ) : (
        <Faces people={m.participants} max={3} />
      )}
    </li>
  );
}

/** Overlapping faces of the first few people, then +N. */
export function Faces({ people, max = 4 }: { people: Participant[]; max?: number }) {
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  return (
    <span className="faces" aria-label={`ผู้เข้าร่วม ${people.length} คน`}>
      {shown.map((p) => (
        <Avatar key={p.userId} name={p.displayName} size="sm" userId={p.userId} fileId={p.avatarFileId} />
      ))}
      {more > 0 && <span className="faces-more">+{more}</span>}
    </span>
  );
}
