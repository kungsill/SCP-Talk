import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useOutletContext } from 'react-router';
import { api, errorMessage, logout, type Org } from '../lib/api';
import { initEmbed, tabStore } from '../lib/embed';
import { prefs, useSession } from '../lib/session';
import { NotificationBell } from './Notifications';

export interface OrgContext {
  orgs: Org[];
  org: Org | null;
}

export function useOrg(): OrgContext {
  return useOutletContext<OrgContext>();
}

/** First step after sign-up, as in the app: join with an invite code or create an organization. */
function Onboarding({ name, onDone }: { name: string; onDone: (o: Org) => void }) {
  const [code, setCode] = useState('');
  const [orgName, setOrgName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(fn: () => Promise<Org>) {
    setBusy(true);
    setError('');
    try {
      onDone(await fn());
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="onboarding">
      <h1>สวัสดี {name}</h1>
      <p className="muted">เริ่มใช้งานโดยเข้าร่วมองค์กรด้วยรหัสเชิญ หรือสร้างองค์กรใหม่</p>
      <form
        className="card form"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => api.joinOrg(code.trim().toUpperCase()));
        }}
      >
        <h2>เข้าร่วมองค์กร</h2>
        <label>
          รหัสเชิญ 8 หลัก
          <input required autoCapitalize="characters" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
        <button className="btn primary" disabled={busy}>
          เข้าร่วม
        </button>
      </form>
      <form
        className="card form"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => api.createOrg(orgName.trim()));
        }}
      >
        <h2>สร้างองค์กรใหม่</h2>
        <label>
          ชื่อองค์กร เช่น โรงพยาบาลสีชมพู
          <input required maxLength={100} value={orgName} onChange={(e) => setOrgName(e.target.value)} />
        </label>
        <button className="btn" disabled={busy}>
          สร้างองค์กร
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function Layout() {
  const { user } = useSession();
  const navigate = useNavigate();
  // Runs before orgId's initializer so an org chosen in the app wins.
  const [embedded] = useState(() => initEmbed(location.search, tabStore(), (id) => prefs.set('org', id)));
  const [orgs, setOrgs] = useState<Org[] | null>(null);
  const [orgId, setOrgId] = useState<string | null>(prefs.get('org'));
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .orgs()
      .then(setOrgs)
      .catch((e) => setError(errorMessage(e)));
  }, []);

  const org = orgs?.find((o) => o.id === orgId) ?? orgs?.[0] ?? null;

  function pick(id: string) {
    setOrgId(id);
    prefs.set('org', id);
  }

  async function signOut() {
    await logout().catch(() => undefined);
    navigate('/login', { replace: true });
  }

  return (
    <div className={embedded ? 'shell embedded' : 'shell'}>
      {!embedded && (
        <header className="topbar">
          <Link to="/meetings" className="brand">
            <span className="logo" aria-hidden>
              S
            </span>
            SCP Talk
          </Link>
          {orgs && orgs.length > 1 && (
            <select aria-label="องค์กร" value={org?.id} onChange={(e) => pick(e.target.value)}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          )}
          {orgs && orgs.length === 1 && <span className="org-name">{org?.name}</span>}
          {orgs && orgs.length > 0 && (
            <nav className="nav">
              <NavLink to="/chats">แชต</NavLink>
              <NavLink to="/contacts">รายชื่อ</NavLink>
              <NavLink to="/tasks">งาน</NavLink>
              <NavLink to="/drive">ไฟล์</NavLink>
              <NavLink to="/docs">เอกสาร</NavLink>
              <NavLink to="/wiki">คลังความรู้</NavLink>
              <NavLink to="/forms">ฟอร์ม</NavLink>
              <NavLink to="/approvals">อนุมัติ</NavLink>
              <NavLink to="/attendance">ลงเวลา</NavLink>
              <NavLink to="/meetings">การประชุม</NavLink>
              <NavLink to="/org">องค์กร</NavLink>
            </nav>
          )}
          <span className="spacer" />
          {orgs && orgs.length > 0 && <NotificationBell />}
          <span className="user" title={user?.email}>
            {user?.displayName}
          </span>
          <button className="btn ghost" onClick={signOut}>
            ออกจากระบบ
          </button>
        </header>
      )}
      <main className="content">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {orgs === null && !error && <p className="muted">กำลังโหลด…</p>}
        {orgs && orgs.length === 0 && (
          <Onboarding
            name={user?.displayName ?? ''}
            onDone={(o) => {
              setOrgs([o]);
              pick(o.id);
            }}
          />
        )}
        {orgs && orgs.length > 0 && <Outlet context={{ orgs, org } satisfies OrgContext} />}
      </main>
    </div>
  );
}
