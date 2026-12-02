import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Building2, ChevronDown, Clock, Mail, MessageCircle, Phone, ScanFace, Search, Smartphone, UserRound, Users, Video, X } from 'lucide-react';
import { api, calls, chat, errorMessage, type Member } from '../lib/api';
import { useSession } from '../lib/session';
import { isAdmin } from '../lib/workbench';
import { Avatar } from './Avatar';
import { HrdPersonModal } from './HrdPersonModal';
import { useOrg } from './Layout';

type DirMember = Member & { departmentName?: string | null; phone?: string };

const NO_DEPT = 'ยังไม่ระบุหน่วยงาน';
// Big organizations start with departments folded so the page stays short.
const FOLD_OVER = 40;

/** Organization directory grouped by department: chat, call or phone anyone. */
export function ContactsPage() {
  const { org } = useOrg();
  const { user } = useSession();
  const navigate = useNavigate();
  const admin = isAdmin(org?.myRole ?? '');
  const [members, setMembers] = useState<DirMember[] | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [profile, setProfile] = useState<DirMember | null>(null);
  const [hrdView, setHrdView] = useState<{ userId: string; tab: 'profile' | 'face' | 'attendance' } | null>(null);
  const [error, setError] = useState('');

  const loadMembers = () => {
    if (!org) return;
    api
      .members(org.id)
      .then((m) => setMembers(m as DirMember[]))
      .catch((e) => setError(errorMessage(e)));
  };
  useEffect(loadMembers, [org]);

  const term = q.trim().toLowerCase();
  const groups = useMemo(() => {
    const map = new Map<string, DirMember[]>();
    for (const m of members ?? []) {
      if (term && !`${m.displayName} ${m.email} ${m.title} ${m.departmentName ?? ''} ${m.phone ?? ''}`.toLowerCase().includes(term)) continue;
      const key = m.departmentName || NO_DEPT;
      map.set(key, [...(map.get(key) ?? []), m]);
    }
    for (const list of map.values()) list.sort((a, b) => a.displayName.localeCompare(b.displayName, 'th'));
    return [...map.entries()].sort(([a], [b]) => (a === NO_DEPT ? 1 : b === NO_DEPT ? -1 : a.localeCompare(b, 'th')));
  }, [members, term]);
  const folded = (members?.length ?? 0) > FOLD_OVER && !term;
  const found = groups.reduce((n, [, p]) => n + p.length, 0);
  const deptCount = new Set((members ?? []).map((m) => m.departmentName).filter(Boolean)).size;

  async function talk(uid: string, kind?: 'audio' | 'video') {
    try {
      const c = await chat.openDirect(uid);
      if (!kind) return navigate(`/chats/${c.id}`);
      const r = await calls.start(c.id, kind);
      navigate(`/call/${r.call.id}`, { state: r });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const toggle = (dept: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(dept)) n.delete(dept);
      else n.add(dept);
      return n;
    });

  return (
    <div className="contacts">
      <div className="page-head">
        <div>
          <h1>รายชื่อ</h1>
          {members && (
            <p className="muted small page-sub">
              {members.length.toLocaleString('th-TH')} คน{deptCount > 0 && ` · ${deptCount} หน่วยงาน`}
            </p>
          )}
        </div>
      </div>
      <label className="search">
        <Search size={18} aria-hidden />
        <input type="search" placeholder="ค้นหาชื่อ ตำแหน่ง หน่วยงาน อีเมล หรือเบอร์โทร" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหารายชื่อ" />
      </label>
      {error && <p className="error">{error}</p>}
      {members === null && !error && <p className="muted">กำลังโหลด…</p>}
      {members && term && <p className="muted small">พบ {found} คน</p>}
      {members && groups.length === 0 && (
        <div className="empty-state card">
          <Users size={34} aria-hidden />
          <p>{term ? 'ไม่พบคนที่ค้นหา' : 'ยังไม่มีสมาชิกในองค์กร'}</p>
        </div>
      )}
      {groups.map(([dept, people]) => {
        const expanded = !folded || open.has(dept);
        return (
          <section key={dept} className="dept">
            <button className="dept-head" onClick={() => folded && toggle(dept)} aria-expanded={expanded} disabled={!folded}>
              <span className="dept-icon" aria-hidden>
                <Building2 size={16} />
              </span>
              <span className="grow">{dept}</span>
              <span className="dept-count">{people.length}</span>
              {folded && <ChevronDown size={18} className="dept-chevron" aria-hidden />}
            </button>
            {expanded && (
              <ul className="people card contact-list">
                {people.map((m) => {
                  const me = m.userId === user?.id;
                  return (
                    <li key={m.userId}>
                      <button className="contact-main" onClick={() => setProfile(m)} aria-label={`ข้อมูลของ ${m.displayName}`}>
                        <Avatar name={m.displayName} userId={m.userId} fileId={m.avatarFileId} />
                        <span className="contact-text">
                          <strong>
                            {m.displayName}
                            {me && <span className="sbadge brand">คุณ</span>}
                          </strong>
                          <span className="muted small">{[m.title, term ? m.departmentName : ''].filter(Boolean).join(' · ') || m.email}</span>
                        </span>
                      </button>
                      {!me && (
                        <span className="contact-actions">
                          <button className="icon-btn" aria-label="แชต" title="แชต" onClick={() => talk(m.userId)}>
                            <MessageCircle size={19} aria-hidden />
                          </button>
                          <button className="icon-btn" aria-label="โทรเสียง" title="โทรผ่าน SCP Talk" onClick={() => talk(m.userId, 'audio')}>
                            <Phone size={18} aria-hidden />
                          </button>
                          {m.phone && (
                            <a className="icon-btn" href={`tel:${m.phone}`} aria-label={`โทรศัพท์ ${m.phone}`} title={`โทรศัพท์ ${m.phone}`}>
                              <Smartphone size={18} aria-hidden />
                            </a>
                          )}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}

      {profile && (
        <div className="dialog-backdrop" onClick={() => setProfile(null)}>
          <div className="dialog card profile-card" role="dialog" aria-label={profile.displayName} onClick={(e) => e.stopPropagation()}>
            <button className="icon-btn profile-close" aria-label="ปิด" onClick={() => setProfile(null)}>
              <X size={18} aria-hidden />
            </button>
            <div className="profile-avatar">
              <Avatar name={profile.displayName} userId={profile.userId} fileId={profile.avatarFileId} />
            </div>
            <h2>{profile.displayName}</h2>
            {profile.title && <p className="muted">{profile.title}</p>}
            <dl className="profile-facts">
              {profile.departmentName && (
                <div>
                  <dt>
                    <Building2 size={16} aria-label="หน่วยงาน" />
                  </dt>
                  <dd>{profile.departmentName}</dd>
                </div>
              )}
              {profile.phone && (
                <div>
                  <dt>
                    <Smartphone size={16} aria-label="โทรศัพท์" />
                  </dt>
                  <dd>
                    <a href={`tel:${profile.phone}`}>{profile.phone}</a>
                  </dd>
                </div>
              )}
              {profile.email && (
                <div>
                  <dt>
                    <Mail size={16} aria-label="อีเมล" />
                  </dt>
                  <dd>
                    <a href={`mailto:${profile.email}`}>{profile.email}</a>
                  </dd>
                </div>
              )}
            </dl>
            {profile.userId !== user?.id && (
              <div className="profile-actions">
                <button className="btn primary" onClick={() => talk(profile.userId)}>
                  <MessageCircle size={17} aria-hidden /> แชต
                </button>
                <button className="btn" onClick={() => talk(profile.userId, 'audio')}>
                  <Phone size={17} aria-hidden /> โทร
                </button>
                <button className="btn" onClick={() => talk(profile.userId, 'video')}>
                  <Video size={17} aria-hidden /> วิดีโอคอล
                </button>
              </div>
            )}
            {admin && org && (
              <div className="profile-actions" style={{ marginTop: '0.4rem', paddingTop: '0.6rem', borderTop: '1px solid var(--border)' }}>
                <button
                  className="btn small"
                  onClick={() => {
                    const uid = profile.userId;
                    setProfile(null);
                    setHrdView({ userId: uid, tab: 'profile' });
                  }}
                >
                  <UserRound size={15} aria-hidden /> แก้ไขโปรไฟล์ (HRD)
                </button>
                <button
                  className="btn small"
                  onClick={() => {
                    const uid = profile.userId;
                    setProfile(null);
                    setHrdView({ userId: uid, tab: 'face' });
                  }}
                >
                  <ScanFace size={15} aria-hidden /> ดูใบหน้าสแกน
                </button>
                <button
                  className="btn small"
                  onClick={() => {
                    const uid = profile.userId;
                    setProfile(null);
                    setHrdView({ userId: uid, tab: 'attendance' });
                  }}
                >
                  <Clock size={15} aria-hidden /> ตารางลงเวลา
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {hrdView && org && (
        <HrdPersonModal
          orgId={org.id}
          userId={hrdView.userId}
          initialTab={hrdView.tab}
          onClose={() => setHrdView(null)}
          onChanged={loadMembers}
        />
      )}
    </div>
  );
}
