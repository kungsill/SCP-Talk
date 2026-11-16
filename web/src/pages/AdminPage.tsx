import { useEffect, useState } from 'react';
import { api, errorMessage, type AdminUser, type AuditEntry } from '../lib/api';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';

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

function Accounts({ onShowLog }: { onShowLog: (u: AdminUser) => void }) {
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [notice, setNotice] = useState<{ name: string; temp: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      api
        .adminUsers(q.trim())
        .then(setUsers)
        .catch((e) => setError(errorMessage(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  function update(id: string, change: Partial<AdminUser>) {
    setUsers((us) => us?.map((u) => (u.id === id ? { ...u, ...change } : u)) ?? null);
  }

  async function reset(u: AdminUser) {
    if (!window.confirm(`รีเซ็ตรหัสผ่านของ ${u.displayName}? เขาจะถูกออกจากระบบทุกอุปกรณ์ และต้องตั้งรหัสใหม่ทันทีที่เข้าสู่ระบบ`)) return;
    setError('');
    try {
      const r = await api.adminResetPassword(u.id);
      update(u.id, { mustChangePassword: true });
      setNotice({ name: u.displayName, temp: r.temporaryPassword });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function setDisabled(u: AdminUser, disabled: boolean) {
    if (disabled && !window.confirm(`ระงับบัญชี ${u.displayName}? เขาจะถูกออกจากระบบทันทีและเข้าใช้งานไม่ได้จนกว่าจะเปิดใช้`)) return;
    setError('');
    try {
      await api.adminSetDisabled(u.id, disabled);
      update(u.id, { disabled });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <>
      <label>
        ค้นหาบัญชี
        <input type="search" placeholder="ชื่อ อีเมล หรือตำแหน่ง" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {notice && (
        <div className="notice" role="status">
          {notice.temp ? (
            <>
              รีเซ็ตแล้ว: แจ้ง {notice.name} ให้เข้าสู่ระบบด้วยรหัสชั่วคราว <strong className="temp-password">{notice.temp}</strong> (แสดงครั้งเดียว ใช้ได้ 14 วัน
              และต้องตั้งรหัสใหม่ทันที)
            </>
          ) : (
            <>รีเซ็ตแล้ว: {notice.name} เข้าสู่ระบบด้วยเลขบัตรประชาชนและรหัสผ่านเริ่มต้นขององค์กรได้อีก 14 วัน และต้องตั้งรหัสใหม่ทันที</>
          )}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!users ? (
        <p className="muted">กำลังโหลด…</p>
      ) : (
        <>
          <p className="muted small">{users.length >= 500 ? 'แสดง 500 รายการแรก พิมพ์ค้นหาเพื่อหาให้ตรงขึ้น' : `${users.length} บัญชี`}</p>
          <ul className="people card accounts">
            {users.map((u) => (
              <li key={u.id}>
                <span className="avatar" aria-hidden>
                  {u.displayName.slice(0, 1)}
                </span>
                <span className="grow">
                  {u.displayName}
                  <span className="muted small"> {[u.title, u.email].filter(Boolean).join(' · ')}</span>
                  <br />
                  <span className={u.disabled ? 'chip small danger' : 'chip small'}>{u.disabled ? 'ระงับแล้ว' : 'ใช้งาน'}</span>
                  {u.mustChangePassword && <span className="chip small"> รอเปลี่ยนรหัส</span>}
                  {u.superadmin && <span className="chip small"> ผู้ดูแลระบบ</span>}
                </span>
                <span className="actions wrap">
                  {!u.superadmin && (
                    <>
                      <button className="btn ghost small" onClick={() => reset(u)}>
                        รีเซ็ตรหัสผ่าน
                      </button>
                      <button className={u.disabled ? 'btn small' : 'btn ghost small'} onClick={() => setDisabled(u, !u.disabled)}>
                        {u.disabled ? 'เปิดใช้' : 'ระงับ'}
                      </button>
                    </>
                  )}
                  <button className="btn ghost small" onClick={() => onShowLog(u)}>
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

  return (
    <>
      <div className="actions wrap">
        <label>
          ประเภท
          <select value={prefix} onChange={(e) => setPrefix(e.target.value)}>
            {CATEGORIES.map((c) => (
              <option key={c.prefix} value={c.prefix}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        {user && (
          <span className="chip">
            เฉพาะ {user.displayName}{' '}
            <button className="btn ghost small" onClick={onClearUser} aria-label="ดูทุกบัญชี">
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
        <p className="muted">กำลังโหลด…</p>
      ) : items.length === 0 ? (
        <p className="muted">ยังไม่มีบันทึก</p>
      ) : (
        <ul className="audit card">
          {items.map((a) => (
            <li key={a.id}>
              <span className="muted small">
                {formatDate(a.createdAt)} {formatTime(a.createdAt)}
              </span>{' '}
              <strong>{ACTION_LABEL[a.action] ?? a.action}</strong>
              <span className="small">
                {' '}
                โดย {a.actorName ?? 'ระบบ / ไม่ทราบ'}
                {a.targetName && a.targetName !== a.actorName && <> → {a.targetName}</>}
                {a.orgName && <> · {a.orgName}</>}
              </span>
              {a.ip && <span className="muted small"> · {a.ip}</span>}
            </li>
          ))}
        </ul>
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
  if (!user?.superadmin) return <p className="notice">หน้านี้เฉพาะผู้ดูแลระบบ</p>;
  return (
    <>
      <h1>ผู้ดูแลระบบ</h1>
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
