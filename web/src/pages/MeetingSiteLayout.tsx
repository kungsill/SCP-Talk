import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router';
import { Bot, CalendarDays, ExternalLink, LogOut, Plus } from 'lucide-react';
import { api, errorMessage, logout, type Org } from '../lib/api';
import { prefs, useSession } from '../lib/session';
import { useTermsVersion } from '../lib/features';
import { talkSiteUrl } from '../lib/site';
import { Avatar } from './Avatar';
import { Loading } from './Loading';
import { TermsDialog } from './Terms';
import type { OrgContext } from './Layout';

/** The meeting site's frame: meetings and AI connections only, same accounts as SCP Talk. */
export function MeetingSiteLayout() {
  const { user } = useSession();
  const navigate = useNavigate();
  const termsVersion = useTermsVersion();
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
  const talk = talkSiteUrl();

  return (
    <div className="meet-site">
      <header className="meet-site-top">
        <Link to="/meetings" className="brand">
          <img className="brand-logo" src="/icon-192.png" alt="" />
          SCP Meeting
        </Link>
        {orgs && orgs.length > 1 ? (
          <select aria-label="องค์กร" value={org?.id} onChange={(e) => pick(e.target.value)}>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="org-name">{org?.name}</span>
        )}
        <nav className="meet-site-nav" aria-label="เมนู">
          <NavLink to="/meetings" end>
            <CalendarDays size={16} aria-hidden /> ประชุมของฉัน
          </NavLink>
          <NavLink to="/meetings/new">
            <Plus size={16} aria-hidden /> นัดประชุม
          </NavLink>
          <NavLink to="/ai">
            <Bot size={16} aria-hidden /> เชื่อม AI ช่วยสรุป
          </NavLink>
          {talk && (
            <a href={talk} title="เปิด SCP Talk (แชต งาน เอกสาร ลงเวลา)">
              <ExternalLink size={16} aria-hidden /> SCP Talk
            </a>
          )}
        </nav>
        <span className="spacer" />
        <span className="user user-chip" title={user?.email}>
          <Avatar name={user?.displayName ?? '?'} size="sm" userId={user?.id} fileId={user?.avatarFileId} />
          <span className="meet-site-name">{user?.displayName}</span>
        </span>
        <button className="btn ghost small" onClick={() => void signOut()}>
          <LogOut size={16} aria-hidden /> ออกจากระบบ
        </button>
      </header>
      <main className="content meet-site-main">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {orgs === null && !error && <Loading />}
        {orgs && orgs.length === 0 && (
          <section className="card">
            <h1>ยังไม่ได้อยู่ในองค์กร</h1>
            <p>บัญชีนี้ยังไม่ได้เข้าร่วมองค์กรใน SCP Talk ให้ผู้ดูแลเพิ่มคุณเข้าองค์กรก่อน แล้วจึงนัดและเข้าประชุมได้</p>
          </section>
        )}
        {orgs && orgs.length > 0 && (
          <div className="page">
            <Outlet context={{ orgs, org, pick, signOut } satisfies OrgContext} />
          </div>
        )}
      </main>
      {user && termsVersion && user.termsVersion !== termsVersion && <TermsDialog onSignOut={signOut} />}
    </div>
  );
}
