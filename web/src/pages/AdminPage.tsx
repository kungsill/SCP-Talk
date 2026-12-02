import { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  BarChart3,
  BellRing,
  Bot,
  Building2,
  CircleCheck,
  Clock,
  Copy,
  History,
  KeyRound,
  LogIn,
  Printer,
  QrCode,
  Search,
  ShieldCheck,
  ShieldAlert,
  Sparkles,
  UserCog,
  Users,
  UserX,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { api, attendance, errorMessage, request, type AdminSummary, type AdminUser, type AuditEntry } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';
import { isAdmin } from '../lib/workbench';
import { followUps } from '../lib/attview';
import { AssistantAdminPage } from './AssistantAdminPage';
import { AttendancePage } from './AttendancePage';
import { BotsPage } from './BotsPage';
import { HrdPersonModal } from './HrdPersonModal';
import { useOrg } from './Layout';
import { Loading } from './Loading';
import { NotifyAdminPage } from './NotifyAdminPage';
import { OrgPage } from './OrgPage';
import { StatsPage } from './StatsPage';

/** Thai names for audit actions; anything else is shown as recorded. */
const ACTION_LABEL: Record<string, string> = {
  'auth.login': 'เข้าสู่ระบบ',
  'auth.login_failed': 'เข้าสู่ระบบไม่สำเร็จ',
  'auth.initial_password_expired': 'รหัสผ่านเริ่มต้นหมดอายุ',
  'auth.password_changed': 'เปลี่ยนรหัสผ่าน',
  'admin.password_reset': 'รีเซ็ตรหัสผ่าน (ผู้ดูแลระบบ)',
  'admin.user_disabled': 'ระงับบัญชี',
  'admin.user_enabled': 'เปิดใช้บัญชี',
  'member.password_reset': 'รีเซ็ตรหัสผ่าน (HRD)',
  'user.register': 'สมัครสมาชิก',
  'org.create': 'สร้างองค์กร',
  'org.join': 'เข้าร่วมองค์กร',
  'org.leave': 'ออกจากองค์กร',
  'org.member_role': 'เปลี่ยนบทบาทสมาชิก',
  'org.member_department': 'ย้ายหน่วยงาน',
  'org.member_removed': 'นำสมาชิกออก',
  'org.invite_rotated': 'เปลี่ยนรหัสเชิญ',
};

const CATEGORIES: { label: string; prefix: string }[] = [
  { label: 'ทั้งหมด', prefix: '' },
  { label: 'การเข้าสู่ระบบและรหัสผ่าน', prefix: 'auth.' },
  { label: 'ผู้ดูแลระบบ', prefix: 'admin.' },
  { label: 'องค์กรและสมาชิก', prefix: 'org.' },
];

/** Icon and tone for an audit entry, by what kind of action it is. */
function actionLook(action: string): { icon: LucideIcon; tone: string } {
  if (action === 'auth.login_failed' || action === 'auth.initial_password_expired' || action === 'admin.user_disabled') return { icon: ShieldAlert, tone: 'off' };
  if (action.startsWith('auth.login')) return { icon: LogIn, tone: 'ok' };
  if (action.includes('password')) return { icon: KeyRound, tone: 'wait' };
  if (action.startsWith('admin.')) return { icon: ShieldCheck, tone: 'brand' };
  return { icon: UserCog, tone: '' };
}

type Status = '' | 'active' | 'disabled' | 'mustChange';

const STATS: { key: Status; label: string; field: keyof AdminSummary; icon: LucideIcon; tone: string }[] = [
  { key: '', label: 'บัญชีทั้งหมด', field: 'total', icon: Users, tone: 'brand' },
  { key: 'active', label: 'ใช้งาน', field: 'active', icon: CircleCheck, tone: 'ok' },
  { key: 'disabled', label: 'ระงับแล้ว', field: 'disabled', icon: UserX, tone: 'off' },
  { key: 'mustChange', label: 'รอเปลี่ยนรหัส', field: 'mustChange', icon: KeyRound, tone: 'wait' },
];

function Accounts({ onShowLog, orgId }: { onShowLog: (u: AdminUser) => void; orgId?: string }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status>('');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [summary, setSummary] = useState<AdminSummary | null>(null);
  const [notice, setNotice] = useState<{ name: string; temp: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState('');
  const [hrdUser, setHrdUser] = useState<string | null>(null);
  const [error, setError] = useState('');

  const refreshSummary = useCallback(() => {
    api
      .adminSummary()
      .then(setSummary)
      .catch(() => undefined);
  }, []);
  useEffect(refreshSummary, [refreshSummary]);

  useEffect(() => {
    const t = setTimeout(() => {
      api
        .adminUsers(q.trim(), status)
        .then(setUsers)
        .catch((e) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q, status]);

  function update(id: string, change: Partial<AdminUser>) {
    setUsers((us) => us?.map((u) => (u.id === id ? { ...u, ...change } : u)) ?? null);
    refreshSummary();
  }

  async function act(u: AdminUser, fn: () => Promise<void>) {
    setError('');
    setBusy(u.id);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }

  function reset(u: AdminUser) {
    if (!window.confirm(`รีเซ็ตรหัสผ่านของ ${u.displayName}? เขาจะถูกออกจากระบบทุกอุปกรณ์ และต้องตั้งรหัสใหม่ทันทีที่เข้าสู่ระบบ`)) return;
    act(u, async () => {
      const r = await api.adminResetPassword(u.id);
      update(u.id, { mustChangePassword: true });
      setCopied(false);
      setNotice({ name: u.displayName, temp: r.temporaryPassword });
    });
  }

  function setDisabled(u: AdminUser, disabled: boolean) {
    if (disabled && !window.confirm(`ระงับบัญชี ${u.displayName}? เขาจะถูกออกจากระบบทันทีและเข้าใช้งานไม่ได้จนกว่าจะเปิดใช้`)) return;
    act(u, async () => {
      await api.adminSetDisabled(u.id, disabled);
      update(u.id, { disabled });
    });
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <div className="stats">
        {STATS.map(({ key, label, field, icon: Icon, tone }) => (
          <button key={label} className={'stat ' + tone + (status === key ? ' on' : '')} aria-pressed={status === key} onClick={() => setStatus(key)}>
            <span className="stat-icon" aria-hidden>
              <Icon size={20} />
            </span>
            <span className="stat-num">{summary ? summary[field].toLocaleString('th-TH') : '–'}</span>
            <span className="stat-label">{label}</span>
          </button>
        ))}
      </div>

      <label className="search">
        <span className="sr-only">ค้นหาบัญชี</span>
        <Search size={18} aria-hidden />
        <input type="search" aria-label="ค้นหาบัญชี" placeholder="ค้นหาด้วยชื่อ อีเมล หรือตำแหน่ง" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>

      {notice && (
        <div className="notice temp-card" role="status">
          <span className="stat-icon wait" aria-hidden>
            <KeyRound size={20} />
          </span>
          <div>
            {notice.temp ? (
              <>
                <strong>รีเซ็ตรหัสผ่านของ {notice.name} แล้ว</strong>
                <div className="temp-row">
                  รหัสชั่วคราว <code className="temp-password">{notice.temp}</code>
                  <button className="btn small" onClick={() => copy(notice.temp)}>
                    <Copy size={14} aria-hidden />
                    {copied ? 'คัดลอกแล้ว' : 'คัดลอก'}
                  </button>
                </div>
                <span className="muted small">แสดงครั้งเดียว แจ้งเจ้าตัวให้เข้าสู่ระบบแล้วตั้งรหัสใหม่ทันที (ใช้ได้ 14 วัน)</span>
              </>
            ) : (
              <>
                <strong>รีเซ็ตรหัสผ่านของ {notice.name} แล้ว</strong>
                <div className="muted small">เข้าสู่ระบบด้วยเลขบัตรประชาชนและรหัสผ่านเริ่มต้นขององค์กรได้อีก 14 วัน และต้องตั้งรหัสใหม่ทันที</div>
              </>
            )}
          </div>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!users ? (
        <Loading />
      ) : users.length === 0 ? (
        <p className="empty muted">ไม่พบบัญชีที่ตรงกับเงื่อนไข</p>
      ) : (
        <>
          <p className="muted small">{users.length >= 500 ? 'แสดง 500 รายการแรก พิมพ์ค้นหาเพื่อหาให้ตรงขึ้น' : `พบ ${users.length.toLocaleString('th-TH')} บัญชี`}</p>
          <ul className="people card accounts">
            {users.map((u) => (
              <li key={u.id} className={u.disabled ? 'is-off' : ''}>
                <span className="avatar" aria-hidden>
                  {u.displayName.slice(0, 1)}
                </span>
                <button
                  type="button"
                  className="grow link-like"
                  onClick={() => orgId && setHrdUser(u.id)}
                  title="กดเพื่อดูและแก้ไขข้อมูลโปรไฟล์ รูปสแกนใบหน้า และตารางลงเวลา"
                >
                  <span className="acc-name">{u.displayName}</span>
                  <span className="muted small acc-meta">{[u.title, u.email].filter(Boolean).join(' · ') || '—'}</span>
                  <span className="acc-badges">
                    <span className={u.disabled ? 'sbadge off' : 'sbadge ok'}>{u.disabled ? 'ระงับแล้ว' : 'ใช้งาน'}</span>
                    {u.mustChangePassword && <span className="sbadge wait">รอเปลี่ยนรหัส</span>}
                    {u.superadmin && <span className="sbadge brand">ผู้ดูแลระบบ</span>}
                    {u.managed && <span className="sbadge">นำเข้าจาก HR</span>}
                  </span>
                </button>
                <span className="acc-actions">
                  {orgId && (
                    <button className="btn small ghost" onClick={() => setHrdUser(u.id)}>
                      โปรไฟล์ / ใบหน้า
                    </button>
                  )}
                  {!u.superadmin && (
                    <>
                      <button className="btn small" disabled={busy === u.id} onClick={() => reset(u)}>
                        <KeyRound size={15} aria-hidden />
                        รีเซ็ตรหัสผ่าน
                      </button>
                      <button className={u.disabled ? 'btn small primary' : 'btn small danger'} disabled={busy === u.id} onClick={() => setDisabled(u, !u.disabled)}>
                        {u.disabled ? <CircleCheck size={15} aria-hidden /> : <Ban size={15} aria-hidden />}
                        {u.disabled ? 'เปิดใช้' : 'ระงับ'}
                      </button>
                    </>
                  )}
                  <button className="btn small ghost" onClick={() => onShowLog(u)}>
                    <History size={15} aria-hidden />
                    ดูบันทึก
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {hrdUser && orgId && (
        <HrdPersonModal
          orgId={orgId}
          userId={hrdUser}
          initialTab="profile"
          onClose={() => setHrdUser(null)}
          onChanged={refreshSummary}
        />
      )}
    </>
  );
}

function dayLabel(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return 'วันนี้';
  if (d.toDateString() === yesterday.toDateString()) return 'เมื่อวาน';
  return formatDate(ms);
}

function AuditLog({ user, onClearUser }: { user: AdminUser | null; onClearUser: () => void }) {
  const [prefix, setPrefix] = useState('');
  const [items, setItems] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setItems(null);
    api
      .adminAudit({ user: user?.id, action: prefix })
      .then((r) => {
        setItems(r);
        setMore(r.length === 100);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [user, prefix]);

  async function loadMore() {
    if (!items?.length) return;
    try {
      const r = await api.adminAudit({ user: user?.id, action: prefix, before: items[items.length - 1].createdAt });
      setItems([...items, ...r]);
      setMore(r.length === 100);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // Group by day, newest first, as a timeline.
  const days: { label: string; items: AuditEntry[] }[] = [];
  for (const a of items ?? []) {
    const label = dayLabel(a.createdAt);
    if (days.at(-1)?.label === label) days.at(-1)!.items.push(a);
    else days.push({ label, items: [a] });
  }

  return (
    <>
      <div className="filters">
        <div className="pills" role="group" aria-label="ประเภท">
          {CATEGORIES.map((c) => (
            <button key={c.prefix} className={prefix === c.prefix ? 'pill on' : 'pill'} aria-pressed={prefix === c.prefix} onClick={() => setPrefix(c.prefix)}>
              {c.label}
            </button>
          ))}
        </div>
        {user && (
          <span className="pill on">
            เฉพาะ {user.displayName}
            <button className="pill-x" onClick={onClearUser} aria-label="ดูทุกบัญชี">
              ✕
            </button>
          </span>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!items ? (
        <Loading />
      ) : items.length === 0 ? (
        <p className="empty muted">ยังไม่มีบันทึก</p>
      ) : (
        days.map((d) => (
          <section key={d.label}>
            <h3 className="audit-day">{d.label}</h3>
            <ul className="audit card">
              {d.items.map((a) => {
                const { icon: Icon, tone } = actionLook(a.action);
                return (
                  <li key={a.id}>
                    <span className={'audit-icon ' + tone} aria-hidden>
                      <Icon size={16} />
                    </span>
                    <span className="grow">
                      <strong>{ACTION_LABEL[a.action] ?? a.action}</strong>
                      <span className="small">
                        {' '}
                        โดย {a.actorName ?? 'ระบบ / ไม่ทราบ'}
                        {a.targetName && a.targetName !== a.actorName && <> → {a.targetName}</>}
                      </span>
                      <span className="muted small audit-meta">
                        {[a.orgName, a.ip].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <time className="muted small">{formatTime(a.createdAt)}</time>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
      {more && (
        <button className="btn" onClick={loadMore}>
          โหลดเพิ่ม
        </button>
      )}
    </>
  );
}

export type AdminSection = 'org' | 'attendance' | 'stats' | 'notify' | 'bots' | 'assistant' | 'accounts' | 'log';

interface QuickExecStats {
  members: number;
  onlineNow: number;
  activeToday: number;
  onDutyNow: number;
  clockedInToday: number;
  pendingFaces: number;
  reviewClocks: number;
  boSent: number;
  /** People to follow up from yesterday (no clock-out, failed scan never made good). */
  followYesterday: number;
}

/** ศูนย์ผู้ดูแลระบบ (Admin & HRD Control Center): รวมการจัดการและการตั้งค่าทุกอย่างไว้ในหน้าเดียว */
export function AdminPage({ defaultSection }: { defaultSection?: AdminSection }) {
  const { user } = useSession();
  const { org } = useOrg();
  const [params, setParams] = useSearchParams();
  const superadmin = !!user?.superadmin;
  const admin = superadmin || isAdmin(org?.myRole ?? '');
  const sectionParam = (params.get('section') as AdminSection | null) ?? defaultSection ?? 'org';
  const section: AdminSection = !superadmin && (sectionParam === 'accounts' || sectionParam === 'log') ? 'org' : sectionParam;
  const [logUser, setLogUser] = useState<AdminUser | null>(null);
  const [exec, setExec] = useState<QuickExecStats | null>(null);
  const [showPoster, setShowPoster] = useState(false);

  useEffect(() => {
    if (!admin || !org) return;
    let live = true;
    const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
    const yesterdayStr = new Date(Date.now() - 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
    Promise.all([
      request<{ members: number; onlineNow: number; activeToday: number; onDutyNow: number; clockedInToday: number }>('GET', `/api/v1/orgs/${encodeURIComponent(org.id)}/stats`).catch(() => null),
      attendance.faceEnrollments(org.id).catch(() => []),
      attendance.log(org.id, todayStr).catch(() => ({ records: [] })),
      attendance.backoffice(org.id).catch(() => null),
      attendance.log(org.id, yesterdayStr).catch(() => null),
    ]).then(([st, enrolls, logRes, bo, yLog]) => {
      if (!live) return;
      setExec({
        members: st?.members ?? org.memberCount,
        onlineNow: st?.onlineNow ?? 0,
        activeToday: st?.activeToday ?? 0,
        onDutyNow: st?.onDutyNow ?? 0,
        clockedInToday: st?.clockedInToday ?? 0,
        pendingFaces: enrolls.filter((e) => e.status === 'pending').length,
        reviewClocks: logRes.records.filter((r) => r.faceStatus === 'review').length,
        boSent: bo?.counts.sent ?? 0,
        followYesterday: yLog ? followUps(yLog.records, yLog.failures ?? [], true).length : 0,
      });
    });
    return () => {
      live = false;
    };
  }, [admin, org, section]);

  if (!admin) {
    return (
      <div className="empty-state">
        <ShieldAlert size={40} aria-hidden />
        <p>หน้านี้เฉพาะผู้ดูแลระบบและ HRD</p>
      </div>
    );
  }

  const navItems: { id: AdminSection; label: string; sub: string; icon: LucideIcon; badge?: string }[] = [
    { id: 'org', label: 'องค์กร & บุคลากร', sub: 'สมาชิก แผนก กลุ่มแชต รหัสเชิญ', icon: Building2, badge: exec ? `${exec.members} คน` : undefined },
    {
      id: 'attendance',
      label: 'ลงเวลา (ใบหน้า & ตั้งค่า)',
      sub: 'อนุมัติใบหน้า เวลา/พื้นที่ BACKoffice',
      icon: Clock,
      badge: exec && exec.pendingFaces > 0 ? `${exec.pendingFaces} รอตรวจ` : undefined,
    },
    { id: 'stats', label: 'สถิติการใช้งาน', sub: 'ผู้ใช้งาน ออนไลน์ สุขภาพเซิร์ฟเวอร์', icon: BarChart3, badge: exec && exec.onlineNow > 0 ? `${exec.onlineNow} ออนไลน์` : undefined },
    { id: 'notify', label: 'SCP Notify', sub: 'เชื่อมแจ้งเตือนระบบโรงพยาบาล', icon: BellRing },
    { id: 'bots', label: 'บอตแชต', sub: 'สร้างและจัดการบอตในหน้าแชต', icon: Bot },
    { id: 'assistant', label: 'น้องชมพู (AI)', sub: 'ผู้ช่วย AI คลังความรู้ ระบบงาน', icon: Sparkles },
    ...(superadmin
      ? ([
          { id: 'accounts', label: 'บัญชีผู้ใช้ทั้งหมด', sub: 'รีเซ็ตรหัสผ่าน ระงับ/เปิดบัญชี', icon: Users },
          { id: 'log', label: 'ประวัติระบบ (Audit)', sub: 'บันทึกการเข้าใช้งานและการแก้ไข', icon: History },
        ] as const)
      : []),
  ];

  function pickSection(id: AdminSection) {
    setParams({ section: id });
  }

  const appUrl = location.origin;

  return (
    <div className="admin-hub">
      <header className="card admin-hub-head">
        <div className="admin-hub-title">
          <span className="admin-hub-badge" aria-hidden>
            <ShieldCheck size={24} />
          </span>
          <div className="grow">
            <h1>ผู้ดูแลระบบ & ตั้งค่าองค์กร</h1>
            <p className="muted small">ศูนย์รวมการจัดการบุคลากร (HRD) ตั้งค่าการลงเวลา ใบหน้า บอต AI และระบบทั้งหมดในที่เดียว</p>
          </div>
          <button type="button" className="btn small" onClick={() => setShowPoster(true)}>
            <QrCode size={16} aria-hidden /> พิมพ์ใบคู่มือ & ลิงก์เข้าใช้งาน
          </button>
        </div>

        {exec && (
          <div className="admin-exec-strip" aria-label="ภาพรวมวันนี้">
            <button type="button" className="admin-exec-kpi" onClick={() => pickSection('stats')}>
              <strong>{exec.onlineNow}</strong>
              <span>ออนไลน์ตอนนี้ (เข้าใช้วันนี้ {exec.activeToday} คน)</span>
            </button>
            <button type="button" className="admin-exec-kpi" onClick={() => pickSection('attendance')}>
              <strong>{exec.clockedInToday}</strong>
              <span>ลงเวลาเข้างานวันนี้ (ปฏิบัติงานอยู่ {exec.onDutyNow} คน)</span>
            </button>
            <button
              type="button"
              className={'admin-exec-kpi' + (exec.pendingFaces + exec.reviewClocks > 0 ? ' warn' : '')}
              onClick={() => pickSection('attendance')}
            >
              <strong>{exec.pendingFaces + exec.reviewClocks}</strong>
              <span>ใบหน้ารอ HRD อนุมัติ ({exec.pendingFaces}) · รอตรวจรูป ({exec.reviewClocks})</span>
            </button>
            <Link
              className={'admin-exec-kpi' + (exec.followYesterday > 0 ? ' warn' : ' ok')}
              to={`/attendance?tab=log&filter=follow&date=${new Date(Date.now() - 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' })}`}
            >
              <strong>{exec.followYesterday}</strong>
              <span>{exec.followYesterday > 0 ? 'คนที่เวลาเมื่อวานไม่ครบ ต้องตามแก้' : 'เวลาเมื่อวานครบทุกคน'}</span>
            </Link>
            <button type="button" className="admin-exec-kpi ok" onClick={() => pickSection('attendance')}>
              <strong>{exec.boSent}</strong>
              <span>ส่งเวลาเข้า BACKoffice สำเร็จ (31 วัน)</span>
            </button>
          </div>
        )}

        <nav className="admin-hub-nav" aria-label="หมวดการจัดการ">
          {navItems.map(({ id, label, sub, icon: Icon, badge }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                className={'admin-hub-tab' + (active ? ' active' : '')}
                aria-current={active ? 'page' : undefined}
                onClick={() => pickSection(id)}
              >
                <span className="admin-hub-tab-icon" aria-hidden>
                  <Icon size={19} />
                </span>
                <span className="admin-hub-tab-text">
                  <strong>
                    {label}
                    {badge && <span className="nav-badge tone-brand" style={{ marginLeft: 6 }}>{badge}</span>}
                  </strong>
                  <span className="muted small">{sub}</span>
                </span>
              </button>
            );
          })}
        </nav>
      </header>

      <div className="admin-hub-body">
        {section === 'org' && <OrgPage />}
        {section === 'attendance' && <AttendancePage manage />}
        {section === 'stats' && <StatsPage />}
        {section === 'notify' && <NotifyAdminPage />}
        {section === 'bots' && <BotsPage manage />}
        {section === 'assistant' && <AssistantAdminPage />}
        {section === 'accounts' && superadmin && (
          <Accounts
            orgId={org?.id}
            onShowLog={(u) => {
              setLogUser(u);
              pickSection('log');
            }}
          />
        )}
        {section === 'log' && superadmin && <AuditLog user={logUser} onClearUser={() => setLogUser(null)} />}
      </div>

      {showPoster && (
        <div className="dialog-backdrop" onClick={() => setShowPoster(false)}>
          <div className="dialog card onboarding-poster" role="dialog" aria-label="ใบคู่มือเข้าใช้งาน SCP Talk" onClick={(e) => e.stopPropagation()}>
            <header className="no-print">
              <h2>ใบแจ้งวิธีเข้าใช้งานสำหรับติดบอร์ดหน่วยงาน / วอร์ด</h2>
              <div className="actions">
                <button type="button" className="btn primary small" onClick={() => window.print()}>
                  <Printer size={15} aria-hidden /> พิมพ์ใบนี้ (A4)
                </button>
                <button type="button" className="icon-btn" onClick={() => setShowPoster(false)}>
                  <X size={18} />
                </button>
              </div>
            </header>
            <div className="poster-sheet">
              <div className="poster-brand">
                <img src="/icon-192.png" alt="" width={56} height={56} style={{ borderRadius: 14 }} />
                <div>
                  <h3>SCP Talk · {org?.name ?? 'โรงพยาบาลสีชมพู'}</h3>
                  <p className="muted">ระบบสื่อสาร แชต ประชุมออนไลน์ ลงเวลาสแกนใบหน้า และผู้ช่วย AI น้องชมพู</p>
                </div>
              </div>
              <ol className="poster-steps">
                <li>
                  <strong>1. เข้าเว็บไซต์หรือติดตั้งลงมือถือ:</strong> เปิดเบราว์เซอร์ Chrome หรือ Safari ไปที่{' '}
                  <code className="poster-url">{appUrl}</code>
                  {org?.inviteCode && (
                    <span>
                      {' '}
                      (รหัสเชิญองค์กรสำหรับผู้สมัครใหม่: <strong>{org.inviteCode}</strong>)
                    </span>
                  )}
                </li>
                <li>
                  <strong>2. การเข้าสู่ระบบครั้งแรก (สำหรับบุคลากรที่มีรายชื่อใน HR):</strong>
                  <ul>
                    <li>
                      ช่องอีเมลหรือเลขบัตรประชาชน: กรอก <strong>เลขบัตรประชาชน 13 หลัก</strong> ของท่าน
                    </li>
                    <li>
                      รหัสผ่านเริ่มต้น: กรอก <strong><code>Scp.10999</code></strong>
                    </li>
                    <li>ระบบจะให้ท่านตั้งรหัสผ่านส่วนตัวใหม่ (อย่างน้อย 8 ตัวอักษร มีพิมพ์ใหญ่ พิมพ์เล็ก ตัวเลข และอักขระพิเศษ)</li>
                  </ul>
                </li>
                <li>
                  <strong>3. ลงทะเบียนใบหน้าเพื่อสแกนลงเวลาเข้า-ออกงาน:</strong>
                  <ul>
                    <li>
                      ไปที่เมนู <strong>ลงเวลา</strong> › กด <strong>ลงทะเบียนใบหน้า</strong> (มองตรง หันซ้าย หันขวา) ครั้งเดียว
                    </li>
                    <li>เมื่อ HRD อนุมัติแล้ว สามารถกดลงเวลาเข้า-ออกงานจากมือถือได้ทันที และเวลาจะส่งเข้า BACKoffice อัตโนมัติ</li>
                  </ul>
                </li>
                <li>
                  <strong>4. เชื่อมรับแจ้งเตือนตารางเวร IPD / จองคิว Refer / ค่าไฟบ้านพัก:</strong>
                  <ul>
                    <li>
                      ไปที่เมนู <strong>บอตขององค์กร</strong> หรือคุยกับ <strong>น้องชมพู (AI)</strong> ในหน้าแชตได้ตลอด 24 ชม.
                    </li>
                  </ul>
                </li>
              </ol>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
