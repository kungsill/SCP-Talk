import { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  CircleCheck,
  Copy,
  History,
  KeyRound,
  LogIn,
  Search,
  ShieldCheck,
  ShieldAlert,
  UserCog,
  Users,
  UserX,
  type LucideIcon,
} from 'lucide-react';
import { api, errorMessage, type AdminSummary, type AdminUser, type AuditEntry } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';
import { Loading } from './Loading';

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

function Accounts({ onShowLog }: { onShowLog: (u: AdminUser) => void }) {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status>('');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [summary, setSummary] = useState<AdminSummary | null>(null);
  const [notice, setNotice] = useState<{ name: string; temp: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState('');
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
                <span className="grow">
                  <span className="acc-name">{u.displayName}</span>
                  <span className="muted small acc-meta">{[u.title, u.email].filter(Boolean).join(' · ') || '—'}</span>
                  <span className="acc-badges">
                    <span className={u.disabled ? 'sbadge off' : 'sbadge ok'}>{u.disabled ? 'ระงับแล้ว' : 'ใช้งาน'}</span>
                    {u.mustChangePassword && <span className="sbadge wait">รอเปลี่ยนรหัส</span>}
                    {u.superadmin && <span className="sbadge brand">ผู้ดูแลระบบ</span>}
                    {u.managed && <span className="sbadge">นำเข้าจาก HR</span>}
                  </span>
                </span>
                <span className="acc-actions">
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

/** ผู้ดูแลระบบ: every account (reset, suspend) and the audit log. Superadmins only. */
export function AdminPage() {
  const { user } = useSession();
  const [tab, setTab] = useState<'accounts' | 'log'>('accounts');
  const [logUser, setLogUser] = useState<AdminUser | null>(null);
  if (!user?.superadmin)
    return (
      <div className="empty-state">
        <ShieldAlert size={40} aria-hidden />
        <p>หน้านี้เฉพาะผู้ดูแลระบบ</p>
      </div>
    );
  return (
    <>
      <div className="page-head">
        <div>
          <h1>ผู้ดูแลระบบ</h1>
          <p className="muted small">จัดการบัญชีทุกคนในระบบ และดูบันทึกการใช้งาน</p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'accounts'} className={tab === 'accounts' ? 'active' : ''} onClick={() => setTab('accounts')}>
          บัญชี
        </button>
        <button role="tab" aria-selected={tab === 'log'} className={tab === 'log' ? 'active' : ''} onClick={() => setTab('log')}>
          บันทึกการใช้งาน
        </button>
      </div>
      {tab === 'accounts' ? (
        <Accounts
          onShowLog={(u) => {
            setLogUser(u);
            setTab('log');
          }}
        />
      ) : (
        <AuditLog user={logUser} onClearUser={() => setLogUser(null)} />
      )}
    </>
  );
}
