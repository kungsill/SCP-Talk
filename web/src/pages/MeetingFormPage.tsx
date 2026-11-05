import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, errorMessage, type Meeting, type Member } from '../lib/api';
import { useSession } from '../lib/session';
import { fromLocalInput, nextQuarter, toLocalInput } from '../lib/time';
import { useOrg } from './Layout';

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
    return members.filter((m) => m.userId !== user?.id && (!q || m.displayName.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)));
  }, [members, filter, user]);

  function toggle(uid: string) {
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(uid)) n.delete(uid);
      else n.add(uid);
      return n;
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const startAt = fromLocalInput(start);
    const endAt = fromLocalInput(end);
    if (Number.isNaN(startAt) || Number.isNaN(endAt)) return setError('กรุณาระบุวันเวลาให้ครบ');
    if (endAt <= startAt) return setError('เวลาสิ้นสุดต้องหลังเวลาเริ่ม');
    setBusy(true);
    setError('');
    const body = { title: title.trim(), description, location, startAt, endAt, participantIds: [...picked], lobbyEnabled: lobby };
    try {
      const m = existing ? await api.updateMeeting(existing.id, body) : await api.createMeeting({ ...body, orgId });
      navigate(instant ? `/meet/${m.id}` : `/meetings/${m.id}`, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const heading = existing ? 'แก้ไขการประชุม' : instant ? 'ประชุมทันที' : 'นัดประชุม';

  return (
    <form className="card form" onSubmit={submit}>
      <h1>{heading}</h1>
      <label>
        หัวข้อ
        <input required maxLength={150} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </label>
      {!instant && (
        <div className="grid2">
          <label>
            เริ่ม
            <input type="datetime-local" required value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label>
            สิ้นสุด
            <input type="datetime-local" required value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
      )}
      {!instant && (
        <>
          <label>
            สถานที่ (ถ้ามี)
            <input maxLength={200} value={location} onChange={(e) => setLocation(e.target.value)} />
          </label>
          <label>
            รายละเอียด
            <textarea rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
        </>
      )}
      <fieldset>
        <legend>
          ผู้เข้าร่วม <span className="muted">({picked.size} คน + คุณ)</span>
        </legend>
        <input placeholder="ค้นหาชื่อหรืออีเมล" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="ค้นหาผู้เข้าร่วม" />
        <ul className="pick">
          {others.map((m) => (
            <li key={m.userId}>
              <label className="check">
                <input type="checkbox" checked={picked.has(m.userId)} onChange={() => toggle(m.userId)} />
                <span>
                  {m.displayName}
                  <span className="muted small"> {m.title || m.email}</span>
                </span>
              </label>
            </li>
          ))}
          {others.length === 0 && <li className="muted small">ไม่พบสมาชิกอื่นในองค์กร</li>}
        </ul>
      </fieldset>
      <label className="check">
        <input type="checkbox" checked={lobby} onChange={(e) => setLobby(e.target.checked)} />
        <span>
          ห้องรอ: ผู้จัดต้องอนุญาตก่อนเข้าห้อง
          <span className="muted small"> (ผู้จัดและโฮสต์ร่วมเข้าได้ทันที)</span>
        </span>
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
