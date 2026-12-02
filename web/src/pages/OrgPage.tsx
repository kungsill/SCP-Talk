import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, Clock, Copy, KeyRound, MessageSquareShare, Pencil, Plus, RefreshCw, ScanFace, Search, Trash2, UserMinus, UserRound, X } from 'lucide-react';
import { api, errorMessage, type AutoGroup, type Member, type Org } from '../lib/api';
import { useNavigate } from 'react-router';
import { deptTree, withSubDepts } from '../lib/orgview';
import { useSession } from '../lib/session';
import { Avatar } from './Avatar';
import { HrdPersonModal } from './HrdPersonModal';
import { useOrg } from './Layout';
import { OrgStickers } from './OrgStickers';

const roleLabel: Record<string, string> = { owner: 'เจ้าของ', admin: 'ผู้ดูแล', member: 'สมาชิก' };
const roleTone: Record<string, string> = { owner: 'brand', admin: 'info', member: 'mute' };
const NONE = '__none__';
const NO_BO = '__no_backoffice__';
type Dept = { id: string; name: string; parentId: string | null; memberCount: number };

/** Organization: members (HRD edits title, department, role), departments, and the invite code. */
export function OrgPage() {
  const { org: current } = useOrg();
  const { user } = useSession();
  const [org, setOrg] = useState<Org | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [depts, setDepts] = useState<Dept[]>([]);
  const [tab, setTab] = useState<'members' | 'depts' | 'groups' | 'invite' | 'stickers'>('members');
  const [q, setQ] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [editing, setEditing] = useState<Member | null>(null);
  const [hrdView, setHrdView] = useState<{ userId: string; tab: 'profile' | 'face' | 'attendance' } | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [notice, setNotice] = useState('');
  const opened = useRef(false);

  const load = useCallback(() => {
    if (!current) return;
    setError('');
    Promise.all([api.org(current.id), api.members(current.id), api.departments(current.id).catch(() => [] as Dept[])])
      .then(([o, m, d]) => {
        setOrg(o);
        setMembers(m);
        setDepts(d);
        // A new organization has nobody to manage yet: start on the invite code.
        if (!opened.current && m.length <= 1 && o.inviteCode) setTab('invite');
        opened.current = true;
      })
      .catch((e) => setError(errorMessage(e)));
  }, [current]);
  useEffect(load, [load]);

  const tree = useMemo(() => deptTree(depts), [depts]);
  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    const inDept = deptFilter && deptFilter !== NONE && deptFilter !== NO_BO ? withSubDepts(depts, deptFilter) : null;
    return members
      .filter((m) => (deptFilter === NONE ? !m.departmentId : inDept ? !!m.departmentId && inDept.has(m.departmentId) : true))
      .filter((m) => (deptFilter === NO_BO ? !m.backofficeId : true))
      .filter((m) => !term || `${m.displayName} ${m.title} ${m.email} ${m.departmentName ?? ''}`.toLowerCase().includes(term) || m.backofficeId === term)
      .sort((a, b) => (a.role === b.role ? a.displayName.localeCompare(b.displayName, 'th') : rank(b.role) - rank(a.role)));
  }, [members, q, deptFilter, depts]);

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      setError('คัดลอกไม่สำเร็จ');
    }
  }

  async function run(fn: () => Promise<unknown>, done?: string) {
    setError('');
    try {
      await fn();
      if (done) setNotice(done);
      load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function rotate() {
    if (!org || !window.confirm('สร้างรหัสเชิญใหม่? รหัสเดิมจะใช้ไม่ได้ทันที')) return;
    try {
      setOrg(await api.rotateInvite(org.id));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function resetPassword(m: Member) {
    if (!org || !window.confirm(`รีเซ็ตรหัสผ่านของ ${m.displayName} กลับเป็นรหัสผ่านเริ่มต้น? เขาจะถูกออกจากระบบทุกอุปกรณ์ และต้องตั้งรหัสใหม่ภายใน 14 วัน`)) return;
    setError('');
    try {
      await api.resetStaffPassword(org.id, m.userId);
      setNotice(`รีเซ็ตแล้ว: ${m.displayName} เข้าสู่ระบบด้วยเลขบัตรประชาชนและรหัสผ่านเริ่มต้นได้อีก 14 วัน`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const isAdmin = org?.myRole === 'owner' || org?.myRole === 'admin';
  if (!org) return error ? <p className="error">{error}</p> : <p className="muted">กำลังโหลด…</p>;
  const signUpLink = `${location.origin}/login?mode=register`;

  return (
    <div className="org-page">
      <div className="page-head org-head">
        <div className="space-head-main">
          <span className="space-icon" aria-hidden>
            <Building2 size={24} />
          </span>
          <div>
            <h1 className="org-title">{org.name}</h1>
            <p className="muted small page-sub">
              <span className={'sbadge ' + roleTone[org.myRole]}>{roleLabel[org.myRole] ?? org.myRole}</span> {members.length.toLocaleString('th-TH')} คน ·{' '}
              {depts.length} หน่วยงาน
            </p>
          </div>
        </div>
      </div>

      {isAdmin && (
        <div className="seg" role="tablist" aria-label="ส่วนของหน้าองค์กร">
          {(
            [
              ['members', 'สมาชิก'],
              ['depts', 'หน่วยงาน'],
              ['groups', 'แชตกลุ่ม'],
              ['invite', 'ชวนเข้าองค์กร'],
              ['stickers', 'สติกเกอร์'],
            ] as const
          ).map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </div>
      )}

      {notice && (
        <p className="notice org-notice" role="status">
          <span className="grow">{notice}</span>
          <button className="icon-btn" aria-label="ปิดข้อความ" onClick={() => setNotice('')}>
            <X size={16} aria-hidden />
          </button>
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {tab === 'members' && (
        <section className="org-section">
          <div className="report-tools">
            <label className="search">
              <Search size={18} aria-hidden />
              <input type="search" placeholder={isAdmin ? 'ค้นหาชื่อ ตำแหน่ง อีเมล หรือ BACKoffice ID' : 'ค้นหาชื่อ ตำแหน่ง หรืออีเมล'} value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาสมาชิก" />
            </label>
            {depts.length > 0 && (
              <select className="dept-filter" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)} aria-label="กรองตามหน่วยงาน">
                <option value="">ทุกหน่วยงาน</option>
                {tree.map((d) => (
                  <option key={d.id} value={d.id}>
                    {'  '.repeat(d.depth) + d.name}
                  </option>
                ))}
                <option value={NONE}>ยังไม่ระบุหน่วยงาน</option>
                {isAdmin && <option value={NO_BO}>ยังไม่มี BACKoffice ID</option>}
              </select>
            )}
          </div>
          <p className="muted small">
            แสดง {shown.length.toLocaleString('th-TH')} จาก {members.length.toLocaleString('th-TH')} คน
          </p>
          <ul className="people card contact-list org-members">
            {shown.map((m) => (
              <li key={m.userId}>
                <button
                  type="button"
                  className="contact-main"
                  onClick={() => (isAdmin ? setHrdView({ userId: m.userId, tab: 'profile' }) : undefined)}
                  title={isAdmin ? `กดเพื่อดูข้อมูลโปรไฟล์ รูปใบหน้า และตารางลงเวลาของ ${m.displayName}` : m.displayName}
                >
                  <Avatar name={m.displayName} userId={m.userId} fileId={m.avatarFileId} />
                  <span className="contact-text">
                    <strong>
                      {m.displayName}
                      {m.userId === user?.id && <span className="sbadge brand">คุณ</span>}
                    </strong>
                    <span className="muted small">
                      {[m.title || m.email, m.departmentName].filter(Boolean).join(' · ')}
                      {isAdmin && (m.backofficeId ? ` · BACKoffice #${m.backofficeId}` : ' · ไม่มี BACKoffice ID')}
                    </span>
                  </span>
                </button>
                {m.role !== 'member' && <span className={'sbadge ' + roleTone[m.role]}>{roleLabel[m.role] ?? m.role}</span>}
                {isAdmin && (
                  <span className="contact-actions">
                    <button
                      type="button"
                      className="btn ghost small"
                      title="ดูและแก้ไขข้อมูลโปรไฟล์"
                      onClick={() => setHrdView({ userId: m.userId, tab: 'profile' })}
                    >
                      <UserRound size={15} aria-hidden /> โปรไฟล์
                    </button>
                    <button
                      type="button"
                      className="btn ghost small"
                      title="ดูรูปใบหน้าสแกนและอนุมัติ/รีเซ็ตใบหน้า"
                      onClick={() => setHrdView({ userId: m.userId, tab: 'face' })}
                    >
                      <ScanFace size={15} aria-hidden /> ใบหน้า
                    </button>
                    <button
                      type="button"
                      className="btn ghost small"
                      title="ดูตารางลงเวลาและปรับเวลาเข้า-ออก"
                      onClick={() => setHrdView({ userId: m.userId, tab: 'attendance' })}
                    >
                      <Clock size={15} aria-hidden /> ลงเวลา
                    </button>
                    {m.managed && m.userId !== user?.id && (
                      <button className="icon-btn" aria-label="รีเซ็ตรหัสผ่าน" title="รีเซ็ตรหัสผ่านกลับเป็นรหัสเริ่มต้น" onClick={() => resetPassword(m)}>
                        <KeyRound size={18} aria-hidden />
                      </button>
                    )}
                  </span>
                )}
              </li>
            ))}
            {shown.length === 0 && <li className="muted">ไม่พบสมาชิกที่ค้นหา</li>}
          </ul>
        </section>
      )}

      {tab === 'depts' && isAdmin && (
        <section className="org-section">
          <NewDept orgId={org.id} tree={tree} onDone={(name) => run(async () => undefined, `เพิ่มหน่วยงาน "${name}" แล้ว`)} onError={setError} />
          {tree.length === 0 ? (
            <div className="empty-state card">
              <Building2 size={34} aria-hidden />
              <p>ยังไม่มีหน่วยงาน เพิ่มหน่วยงานแรกได้ด้านบน</p>
            </div>
          ) : (
            <ul className="card dept-tree">
              {tree.map((d) => (
                <li key={d.id} style={{ paddingLeft: `${0.6 + d.depth * 1.4}rem` }}>
                  <Building2 size={16} aria-hidden className="dept-tree-icon" />
                  <span className="grow">{d.name}</span>
                  <button
                    className="dept-count link-count"
                    title="ดูสมาชิกในหน่วยงานนี้"
                    onClick={() => {
                      setDeptFilter(d.id);
                      setTab('members');
                    }}
                  >
                    {d.memberCount} คน
                  </button>
                  <button
                    className="icon-btn"
                    aria-label={`เปลี่ยนชื่อ ${d.name}`}
                    onClick={() => {
                      const name = window.prompt('ชื่อหน่วยงานใหม่', d.name)?.trim();
                      if (name && name !== d.name) void run(() => api.renameDepartment(org.id, d.id, name));
                    }}
                  >
                    <Pencil size={16} aria-hidden />
                  </button>
                  <button
                    className="icon-btn danger-text"
                    aria-label={`ลบ ${d.name}`}
                    onClick={() => {
                      if (window.confirm(`ลบหน่วยงาน "${d.name}"? สมาชิก ${d.memberCount} คนในหน่วยงานนี้จะเป็น "ยังไม่ระบุหน่วยงาน"`))
                        void run(() => api.deleteDepartment(org.id, d.id), `ลบหน่วยงาน "${d.name}" แล้ว`);
                    }}
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === 'stickers' && isAdmin && <OrgStickers orgId={org.id} />}
      {tab === 'groups' && isAdmin && <AutoGroups orgId={org.id} tree={tree} />}

      {(tab === 'invite' || !isAdmin) &&
        (org.inviteCode ? (
          <section className="card invite">
            <h2>ชวนเพื่อนร่วมงาน</h2>
            <p className="muted small">ส่งรหัสเชิญนี้ให้เพื่อนร่วมงาน ให้สมัครที่หน้าเว็บนี้หรือในแอป แล้วกรอกรหัสในช่อง "รหัสเชิญองค์กร"</p>
            <div className="invite-code" aria-label="รหัสเชิญ">
              {org.inviteCode}
            </div>
            <div className="actions wrap">
              <button className="btn primary" onClick={() => copy(org.inviteCode!, 'code')}>
                <Copy size={16} aria-hidden /> {copied === 'code' ? 'คัดลอกแล้ว' : 'คัดลอกรหัสเชิญ'}
              </button>
              <button className="btn" onClick={() => copy(`สมัคร SCP Talk ที่ ${signUpLink} แล้วใช้รหัสเชิญ ${org.inviteCode}`, 'msg')}>
                <MessageSquareShare size={16} aria-hidden /> {copied === 'msg' ? 'คัดลอกแล้ว' : 'คัดลอกข้อความเชิญพร้อมลิงก์'}
              </button>
              <button className="btn ghost" onClick={rotate}>
                <RefreshCw size={16} aria-hidden /> สร้างรหัสใหม่
              </button>
            </div>
            <p className="muted small">พนักงานที่นำเข้าจากไฟล์ HR เข้าสู่ระบบด้วยเลขบัตรประชาชนได้เลย ไม่ต้องใช้รหัสเชิญ</p>
          </section>
        ) : (
          !isAdmin && <p className="notice">ขอรหัสเชิญจากผู้ดูแลองค์กรเพื่อชวนเพื่อนร่วมงาน</p>
        ))}

      {hrdView && (
        <HrdPersonModal
          orgId={org.id}
          userId={hrdView.userId}
          initialTab={hrdView.tab}
          onClose={() => setHrdView(null)}
          onChanged={load}
        />
      )}
      {editing && (
        <EditMember
          org={org}
          member={editing}
          self={editing.userId === user?.id}
          tree={tree}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            void run(async () => undefined, msg);
          }}
          onReset={() => {
            const m = editing;
            setEditing(null);
            void resetPassword(m);
          }}
        />
      )}
    </div>
  );
}

const rank = (role: string) => ({ owner: 3, admin: 2, member: 1 })[role] ?? 0;

function NewDept({ orgId, tree, onDone, onError }: { orgId: string; tree: (Dept & { depth: number })[]; onDone: (name: string) => void; onError: (e: string) => void }) {
  const [name, setName] = useState('');
  const [parent, setParent] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card row-form wrap new-dept"
      onSubmit={async (e) => {
        e.preventDefault();
        const n = name.trim();
        if (!n) return;
        setBusy(true);
        try {
          await api.createDepartment(orgId, n, parent);
          setName('');
          onDone(n);
        } catch (err) {
          onError(errorMessage(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="grow">
        ชื่อหน่วยงานใหม่
        <input required maxLength={100} value={name} placeholder="เช่น งานผู้ป่วยใน" onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        อยู่ใต้
        <select value={parent} onChange={(e) => setParent(e.target.value)}>
          <option value="">— ระดับบนสุด —</option>
          {tree.map((d) => (
            <option key={d.id} value={d.id}>
              {'  '.repeat(d.depth) + d.name}
            </option>
          ))}
        </select>
      </label>
      <button className="btn primary" disabled={busy}>
        <Plus size={16} aria-hidden /> เพิ่มหน่วยงาน
      </button>
    </form>
  );
}

function EditMember({
  org,
  member,
  self,
  tree,
  onClose,
  onSaved,
  onReset,
}: {
  org: Org;
  member: Member;
  /** Editing oneself: title and department only (no role change, no removal). */
  self: boolean;
  tree: (Dept & { depth: number })[];
  onClose: () => void;
  onSaved: (msg: string) => void;
  onReset: () => void;
}) {
  const [title, setTitle] = useState(member.title ?? '');
  const [name, setName] = useState(member.displayName);
  const [bo, setBo] = useState(member.backofficeId ?? '');
  const canRename = !!member.managed || self;
  const [dept, setDept] = useState(member.departmentId ?? '');
  const [role, setRole] = useState(member.role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const owner = org.myRole === 'owner' && !self;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (role === 'owner' && !window.confirm(`โอนความเป็นเจ้าขององค์กรให้ ${member.displayName}? คุณจะเป็นผู้ดูแลแทน`)) return;
    setBusy(true);
    setError('');
    try {
      await api.updateMember(org.id, member.userId, {
        title: title.trim(),
        departmentId: dept,
        backofficeId: bo.trim(),
        ...(canRename && name.trim() !== member.displayName ? { displayName: name.trim() } : {}),
        ...(owner && role !== member.role ? { role } : {}),
      });
      onSaved(`บันทึกข้อมูลของ ${member.displayName} แล้ว`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`นำ ${member.displayName} ออกจากองค์กร? เขาจะเข้าแชต ไฟล์ และข้อมูลขององค์กรนี้ไม่ได้อีก`)) return;
    setBusy(true);
    try {
      await api.removeOrgMember(org.id, member.userId);
      onSaved(`นำ ${member.displayName} ออกจากองค์กรแล้ว`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog card form edit-member" role="dialog" aria-label={'แก้ไข ' + member.displayName} onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <header className="edit-member-head">
          <Avatar name={member.displayName} userId={member.userId} fileId={member.avatarFileId} />
          <div className="grow">
            <h2>{member.displayName}</h2>
            <span className="muted small">{member.email}</span>
          </div>
          <button type="button" className="icon-btn" aria-label="ปิด" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </header>
        {canRename && (
          <label>
            ชื่อ-นามสกุล
            <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label>
          BACKoffice ID (เลขเดียวกับในเครื่องสแกนนิ้ว)
          <input inputMode="numeric" pattern="[0-9]*" maxLength={10} value={bo} placeholder="เช่น 305" onChange={(e) => setBo(e.target.value.replace(/\D/g, ''))} />
        </label>
        <label>
          ตำแหน่ง
          <input maxLength={100} value={title} placeholder="เช่น พยาบาลวิชาชีพชำนาญการ" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          หน่วยงาน
          <select value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">ยังไม่ระบุหน่วยงาน</option>
            {tree.map((d) => (
              <option key={d.id} value={d.id}>
                {'  '.repeat(d.depth) + d.name}
              </option>
            ))}
          </select>
        </label>
        {owner && (
          <label>
            บทบาท
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="member">สมาชิก</option>
              <option value="admin">ผู้ดูแล (จัดการสมาชิก ประกาศ อนุมัติแม่แบบ)</option>
              <option value="owner">เจ้าของ (โอนความเป็นเจ้าของ)</option>
            </select>
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="edit-member-foot">
          {!self && (
            <button type="button" className="btn ghost small danger-text" onClick={remove} disabled={busy}>
              <UserMinus size={16} aria-hidden /> นำออกจากองค์กร
            </button>
          )}
          {member.managed && !self && (
            <button type="button" className="btn ghost small" onClick={onReset} disabled={busy}>
              <KeyRound size={16} aria-hidden /> รีเซ็ตรหัสผ่าน
            </button>
          )}
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={busy}>
            บันทึก
          </button>
        </div>
      </form>
    </div>
  );
}

/** HRD: group chats whose members follow the organization or a department. */
function AutoGroups({ orgId, tree }: { orgId: string; tree: (Dept & { depth: number })[] }) {
  const [groups, setGroups] = useState<AutoGroup[] | null>(null);
  const [name, setName] = useState('');
  const [dept, setDept] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api
      .autoGroups(orgId)
      .then(setGroups)
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);
  async function run(fn: () => Promise<AutoGroup[]>, done: (before: number, after: AutoGroup[]) => string) {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const before = groups?.length ?? 0;
      const after = await fn();
      setGroups(after);
      setMsg(done(before, after));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const navigate = useNavigate();
  return (
    <>
      <section className="card form">
        <h2>สร้างแชตกลุ่มอัตโนมัติ</h2>
        <p className="muted small">
          สมาชิกของกลุ่มเป็นไปตามองค์กรหรือหน่วยงานเอง: คนใหม่เข้ากลุ่มให้อัตโนมัติ ย้ายหน่วยงานก็ย้ายกลุ่มตาม · กลุ่มหน่วยงานเห็นได้เฉพาะคนในหน่วยงาน (รวมหน่วยงานย่อย)
          และคนที่สมาชิกเชิญเข้ามา · ใครออกจากกลุ่มเองจะไม่ถูกดึงกลับ
        </p>
        <div className="row-form wrap">
          <input value={name} maxLength={80} placeholder="ชื่อกลุ่มทั้งองค์กร เช่น ตลาดนัด โรงพยาบาลสีชมพู" onChange={(e) => setName(e.target.value)} aria-label="ชื่อกลุ่มทั้งองค์กร" />
          <button
            className="btn primary small"
            disabled={busy || !name.trim()}
            onClick={() =>
              void run(
                () => api.createAutoGroups(orgId, { scope: 'org', name: name.trim() }),
                () => {
                  const n = name.trim();
                  setName('');
                  return `สร้างกลุ่ม "${n}" ให้ทุกคนในองค์กรแล้ว`;
                },
              )
            }
          >
            สร้างกลุ่มทั้งองค์กร
          </button>
        </div>
        <div className="row-form wrap">
          <button
            className="btn small"
            disabled={busy}
            onClick={() => void run(() => api.createAutoGroups(orgId, { scope: 'all_departments' }), (b, a) => `สร้างกลุ่มหน่วยงานใหม่ ${a.length - b} กลุ่ม`)}
          >
            สร้างกลุ่มให้ทุกหน่วยงาน
          </button>
          <span className="muted small">(เฉพาะหน่วยงานที่มีคนสังกัดโดยตรงและยังไม่มีกลุ่ม)</span>
        </div>
        <div className="row-form wrap">
          <select value={dept} onChange={(e) => setDept(e.target.value)} aria-label="หน่วยงาน">
            <option value="">เลือกหน่วยงาน (รวมหน่วยงานย่อย)…</option>
            {tree.map((d) => (
              <option key={d.id} value={d.id}>
                {'  '.repeat(d.depth) + d.name}
              </option>
            ))}
          </select>
          <button
            className="btn small"
            disabled={busy || !dept}
            onClick={() => void run(() => api.createAutoGroups(orgId, { scope: 'dept', departmentId: dept }), (b, a) => (a.length > b ? 'สร้างกลุ่มหน่วยงานแล้ว' : 'หน่วยงานนี้มีกลุ่มอยู่แล้ว'))}
          >
            สร้างกลุ่มหน่วยงานนี้
          </button>
        </div>
        {msg && <p className="notice">{msg}</p>}
        {error && <p className="error">{error}</p>}
      </section>
      <section className="card">
        <h2>กลุ่มอัตโนมัติ ({groups?.length ?? 0})</h2>
        {!groups ? (
          <p className="muted">กำลังโหลด…</p>
        ) : groups.length === 0 ? (
          <p className="muted">ยังไม่มี</p>
        ) : (
          <ul className="face-list">
            {groups.map((g) => (
              <li key={g.id}>
                <span className="grow">
                  <strong>{g.name}</strong>
                  <span className="muted small">
                    {' '}
                    · {g.scopeLabel} · {g.members.toLocaleString('th-TH')} คน{g.deptMissing && ' · หน่วยงานถูกลบแล้ว'}
                  </span>
                </span>
                {g.iAmIn ? (
                  <button className="btn small" onClick={() => navigate('/chats/' + g.id)}>
                    เปิดแชต
                  </button>
                ) : (
                  <button className="btn ghost small" disabled={busy} onClick={() => void run(() => api.joinAutoGroup(orgId, g.id), () => `เข้าร่วม "${g.name}" แล้ว (ในฐานะผู้ดูแลกลุ่ม)`)}>
                    เข้าร่วมเพื่อดูแล
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
