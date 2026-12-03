import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Crown, DoorOpen, Search, X } from 'lucide-react';
import { api, errorMessage, type Meeting, type Member } from '../lib/api';
import { durationText, withDuration } from '../lib/meetview';
import { useSession } from '../lib/session';
import { fromLocalInput, nextQuarter, toLocalInput } from '../lib/time';
import { Avatar } from './Avatar';
import { useOrg } from './Layout';

/** Quick meeting lengths, in minutes. */
const LENGTHS = [30, 60, 90, 120];

export function MeetingFormPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const instant = !id && params.get('instant') === '1';
  const { org } = useOrg();
  const { user } = useSession();
  const navigate = useNavigate();

  const [existing, setExisting] = useState<Meeting | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [title, setTitle] = useState(instant ? 'ประชุมด่วน' : '');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const start0 = instant ? Date.now() : nextQuarter(Date.now() + 15 * 60_000);
  const [start, setStart] = useState(toLocalInput(start0));
  const [end, setEnd] = useState(toLocalInput(start0 + 60 * 60_000));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [lobby, setLobby] = useState(false);
  const [cohosts, setCohosts] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const orgId = existing?.orgId ?? org?.id;

  useEffect(() => {
    if (!id) return;
    api
      .meeting(id)
      .then((m) => {
        setExisting(m);
        setTitle(m.title);
        setDescription(m.description);
        setLocation(m.location);
        setStart(toLocalInput(m.startAt));
        setEnd(toLocalInput(m.endAt));
        setPicked(new Set(m.participants.map((p) => p.userId).filter((u) => u !== m.organizerId)));
        setLobby(m.lobbyEnabled);
        setCohosts(new Set(m.participants.filter((p) => p.role === 'cohost' && p.userId !== m.organizerId).map((p) => p.userId)));
      })
      .catch((e) => setError(errorMessage(e)));
  }, [id]);

  useEffect(() => {
    if (!orgId) return;
    api
      .members(orgId)
      .then(setMembers)
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);

  const others = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return members.filter(
      (m) =>
        m.userId !== user?.id &&
        (!q || [m.displayName, m.email, m.title, m.departmentName].some((v) => v?.toLowerCase().includes(q))),
    );
  }, [members, filter, user]);
  const chosen = members.filter((m) => picked.has(m.userId));
  const unpickedShown = others.filter((m) => !picked.has(m.userId));

  const startMs = fromLocalInput(start);
  const endMs = fromLocalInput(end);
  const minutes = Number.isNaN(startMs) || Number.isNaN(endMs) ? NaN : Math.round((endMs - startMs) / 60_000);

  function toggle(uid: string) {
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(uid)) n.delete(uid);
      else n.add(uid);
      return n;
    });
  }

  function toggleCohost(uid: string) {
    setCohosts((s) => {
      const n = new Set(s);
      if (n.has(uid)) n.delete(uid);
      else n.add(uid);
      return n;
    });
  }

  function changeStart(v: string) {
    // Moving the start keeps the length the same.
    if (minutes > 0) setEnd(withDuration(v, minutes) || end);
    setStart(v);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const startAt = fromLocalInput(start);
    const endAt = fromLocalInput(end);
    if (Number.isNaN(startAt) || Number.isNaN(endAt)) return setError('กรุณาระบุวันเวลาให้ครบ');
    if (endAt <= startAt) return setError('เวลาสิ้นสุดต้องหลังเวลาเริ่ม');
    setBusy(true);
    setError('');
    const cohostIds = [...cohosts].filter((u) => picked.has(u)); // someone taken off the list stops being co-host
    const body = { title: title.trim(), description, location, startAt, endAt, participantIds: [...picked], lobbyEnabled: lobby, cohostIds };
    try {
      const m = existing ? await api.updateMeeting(existing.id, body) : await api.createMeeting({ ...body, orgId });
      navigate(instant ? `/meet/${m.id}` : `/meetings/${m.id}`, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const heading = existing ? 'แก้ไขการประชุม' : instant ? 'ประชุมทันที' : 'นัดประชุม';
  const hint = existing
    ? 'ผู้เข้าร่วมจะได้รับแจ้งเมื่อมีการเปลี่ยนแปลง'
    : instant
      ? 'เปิดห้องประชุมเดี๋ยวนี้ คนที่เลือกจะได้รับแจ้งให้เข้าร่วม'
      : 'คนที่เลือกจะได้รับคำเชิญ และตอบรับหรือปฏิเสธได้';

  return (
    <form className="card form meet-form" onSubmit={submit}>
      <div>
        <h1>{heading}</h1>
        <p className="muted small">{hint}</p>
      </div>
      <label>
        หัวข้อ
        <input required maxLength={150} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      {!instant && (
        <div className="meet-when">
          <div className="grid2">
            <label>
              เริ่ม
              <input type="datetime-local" required value={start} onChange={(e) => changeStart(e.target.value)} />
            </label>
            <label>
              สิ้นสุด
              <input type="datetime-local" required value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
          </div>
          <div className="dur-chips" role="group" aria-label="ระยะเวลา">
            <span className="muted small">ระยะเวลา</span>
            {LENGTHS.map((n) => (
              <button
                type="button"
                key={n}
                className={'pill' + (minutes === n ? ' on' : '')}
                aria-pressed={minutes === n}
                onClick={() => setEnd(withDuration(start, n) || end)}
              >
                {durationText(0, n * 60_000)}
              </button>
            ))}
            {minutes > 0 && !LENGTHS.includes(minutes) && <span className="small">{durationText(0, minutes * 60_000)}</span>}
            {minutes <= 0 && <span className="small error-text">เวลาสิ้นสุดต้องหลังเวลาเริ่ม</span>}
          </div>
        </div>
      )}
      {!instant && (
        <>
          <label>
            สถานที่ (ถ้ามี)
            <input maxLength={200} value={location} placeholder="เช่น ห้องประชุม 1 ชั้น 3 หรือเว้นว่างถ้าประชุมออนไลน์อย่างเดียว" onChange={(e) => setLocation(e.target.value)} />
          </label>
          <label>
            รายละเอียด
            <textarea rows={3} maxLength={4000} value={description} placeholder="วาระ หรือสิ่งที่ต้องเตรียม" onChange={(e) => setDescription(e.target.value)} />
          </label>
        </>
      )}

      <fieldset className="meet-invite">
        <legend>
          ผู้เข้าร่วม <span className="muted">({picked.size} คน + คุณ)</span>
        </legend>
        {chosen.length > 0 && (
          <div className="picked">
            {chosen.map((m) => (
              <button type="button" key={m.userId} className="picked-chip" onClick={() => toggle(m.userId)} aria-label={'เอา ' + m.displayName + ' ออก'}>
                <Avatar name={m.displayName} size="sm" userId={m.userId} fileId={m.avatarFileId} />
                {m.displayName.split(' ')[0]}
                <X size={13} aria-hidden />
              </button>
            ))}
          </div>
        )}
        <div className="meet-invite-bar">
          <label className="search grow">
            <Search size={18} aria-hidden />
            <input type="search" placeholder="ค้นหาชื่อ อีเมล หรือหน่วยงาน" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="ค้นหาผู้เข้าร่วม" />
          </label>
          {filter.trim() && unpickedShown.length > 1 && (
            <button type="button" className="btn ghost small" onClick={() => setPicked((s) => new Set([...s, ...unpickedShown.map((m) => m.userId)]))}>
              เลือกทั้งหมด {unpickedShown.length} คน
            </button>
          )}
        </div>
        <ul className="people-pick meet-pick">
          {others.map((m) => (
            <li key={m.userId}>
              <label className={'person-row' + (picked.has(m.userId) ? ' on' : '')}>
                <Avatar name={m.displayName} userId={m.userId} fileId={m.avatarFileId} />
                <span className="grow person-text">
                  <strong>{m.displayName}</strong>
                  <span className="muted small">{[m.title, m.departmentName].filter(Boolean).join(' · ') || m.email}</span>
                </span>
                <input type="checkbox" checked={picked.has(m.userId)} onChange={() => toggle(m.userId)} />
              </label>
            </li>
          ))}
          {others.length === 0 && <li className="muted small pad">{filter.trim() ? 'ไม่พบคนที่ค้นหา' : 'ไม่พบสมาชิกอื่นในองค์กร'}</li>}
        </ul>
      </fieldset>

      {chosen.length > 0 && (
        <fieldset className="meet-cohosts">
          <legend>
            <Crown size={18} aria-hidden /> โฮสต์ร่วม <span className="muted">(ไม่บังคับ)</span>
          </legend>
          <p className="muted small">ดูแลห้องแทนคุณได้ แม้คุณไม่ได้เข้าห้อง: อนุญาตคนเข้าห้อง ปิดไมค์ เชิญออก ล็อกห้อง และบันทึกการประชุม</p>
          <div className="cohost-chips">
            {chosen.map((m) => (
              <label key={m.userId} className={'cohost-chip' + (cohosts.has(m.userId) ? ' on' : '')}>
                <input type="checkbox" checked={cohosts.has(m.userId)} onChange={() => toggleCohost(m.userId)} aria-label={'ให้ ' + m.displayName + ' เป็นโฮสต์ร่วม'} />
                <Avatar name={m.displayName} size="sm" userId={m.userId} fileId={m.avatarFileId} />
                {m.displayName.split(' ')[0]}
                {cohosts.has(m.userId) && <Crown size={14} aria-hidden />}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <label className={'meet-lobby' + (lobby ? ' on' : '')}>
        <DoorOpen size={20} aria-hidden />
        <span className="grow">
          ห้องรอ: ผู้จัดหรือโฮสต์ร่วมต้องอนุญาตก่อนเข้าห้อง
          <span className="muted small"> ผู้จัดและโฮสต์ร่วมเข้าได้ทันที</span>
        </span>
        <input type="checkbox" checked={lobby} onChange={(e) => setLobby(e.target.checked)} />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <Link className="btn ghost" to={existing ? `/meetings/${existing.id}` : '/meetings'}>
          ยกเลิก
        </Link>
        <button className="btn primary" disabled={busy || !orgId}>
          {busy ? 'กำลังบันทึก…' : existing ? 'บันทึก' : instant ? 'เริ่มประชุม' : 'สร้างนัด'}
        </button>
      </div>
    </form>
  );
}
