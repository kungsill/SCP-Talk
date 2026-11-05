import { useEffect, useState } from 'react';
import { Link, Outlet, useNavigate, useOutletContext } from 'react-router';
import { api, errorMessage, logout, type Org } from '../lib/api';
import { prefs, useSession } from '../lib/session';

export interface OrgContext {
  orgs: Org[];
  org: Org | null;
}

export function useOrg(): OrgContext {
  return useOutletContext<OrgContext>();
}

export function Layout() {
  const { user } = useSession();
  const navigate = useNavigate();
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
    <div className="shell">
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
        <span className="spacer" />
        <span className="user" title={user?.email}>
          {user?.displayName}
        </span>
        <button className="btn ghost" onClick={signOut}>
          ออกจากระบบ
        </button>
      </header>
      <main className="content">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {orgs === null && !error && <p className="muted">กำลังโหลด…</p>}
        {orgs && orgs.length === 0 && (
          <div className="card">
            <h2>ยังไม่ได้อยู่ในองค์กร</h2>
            <p className="muted">สร้างหรือเข้าร่วมองค์กรผ่านแอป SCP Talk ก่อน แล้วกลับมาที่หน้านี้</p>
          </div>
        )}
        {orgs && orgs.length > 0 && <Outlet context={{ orgs, org } satisfies OrgContext} />}
      </main>
    </div>
  );
}
