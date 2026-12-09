import { useApprovalsEnabled, useTermsVersion } from '../lib/features';
import { useEffect, useState } from 'react';
import {
  BellRing,
  Bot,
  BookOpen,
  Building2,
  CircleCheck,
  ClipboardCheck,
  ClipboardList,
  Clock,
  FileText,
  Folder,
  LayoutGrid,
  LogOut,
  Megaphone,
  MessageCircle,
  ShieldCheck,
  User,
  Users,
  Video,
  type LucideIcon,
} from 'lucide-react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useOutletContext } from 'react-router';
import { api, errorMessage, logout, type Org } from '../lib/api';
import { enablePush, pushPermission, refreshPush } from '../lib/notify';
import { newBuildOut } from '../lib/appversion';
import { initEmbed, tabStore } from '../lib/embed';
import { prefs, useSession } from '../lib/session';
import { activeTab, DOC_SEGMENTS, TABS } from '../lib/tabs';
import { useMobile } from '../lib/useMobile';
import { isAdmin } from '../lib/workbench';
import { AnnouncementPopup } from './AnnouncementPopup';
import { TermsDialog } from './Terms';
import { Avatar } from './Avatar';
import { IncomingCall } from './IncomingCall';
import { Loading } from './Loading';
import { NotificationBell } from './Notifications';
import { StatusMenu } from './StatusMenu';
import { LiveToastStack, NavBadgePill, NavBadgesContext, useNavBadges, useProvideNavBadges } from './NavBadges';
import { DailyBriefingBanner, GlobalQuickSearch, PwaInstallButton } from './QuickFeatures';
import { useAppTheme } from '../lib/chatlook';

export interface OrgContext {
  orgs: Org[];
  org: Org | null;
  pick: (id: string) => void;
  signOut: () => void;
}

const TAB_ICONS: Record<string, LucideIcon> = { '/chats': MessageCircle, '/docs': FileText, '/work': LayoutGrid, '/contacts': Users, '/me': User };

/** Desktop side menu: the same apps as the phone workbench, grouped, with icons. */
const SIDE_GROUPS: { label: string; items: { to: string; label: string; icon: LucideIcon }[] }[] = [
  {
    label: 'สื่อสาร',
    items: [
      { to: '/chats', label: 'แชต', icon: MessageCircle },
      { to: '/announcements', label: 'ประกาศ', icon: Megaphone },
      { to: '/contacts', label: 'รายชื่อ', icon: Users },
      { to: '/meetings', label: 'การประชุม', icon: Video },
      { to: '/notify', label: 'การแจ้งเตือน (Notify)', icon: BellRing },
      { to: '/bots', label: 'บอตขององค์กร', icon: Bot },
    ],
  },
  {
    label: 'งานสำนักงาน',
    items: [
      { to: '/tasks', label: 'งาน', icon: CircleCheck },
      { to: '/approvals', label: 'อนุมัติ', icon: ClipboardCheck },
      { to: '/attendance', label: 'ลงเวลา', icon: Clock },
      { to: '/forms', label: 'ฟอร์ม', icon: ClipboardList },
    ],
  },
  {
    label: 'เอกสารและความรู้',
    items: [
      { to: '/drive', label: 'ไฟล์', icon: Folder },
      { to: '/docs', label: 'เอกสาร', icon: FileText },
      { to: '/wiki', label: 'คลังความรู้', icon: BookOpen },
    ],
  },
];

function SideNav({ superadmin, admin }: { superadmin: boolean; admin: boolean }) {
  const { byPath, canClock } = useNavBadges();
  const approvals = useApprovalsEnabled();
  const canManage = admin || superadmin;
  const showAttendance = canClock || canManage;
  const groups = [
    ...SIDE_GROUPS,
    ...(canManage
      ? [
          {
            label: 'จัดการ',
            items: [{ to: '/admin', label: 'ผู้ดูแลระบบ (Admin)', icon: ShieldCheck }],
          },
        ]
      : [
          {
            label: 'จัดการ',
            items: [{ to: '/org', label: 'องค์กร', icon: Building2 }],
          },
        ]),
  ];
  return (
    <nav className="side" aria-label="เมนูด้านข้าง">
      {groups.map((g) => (
        <div key={g.label}>
          <div className="side-group">{g.label}</div>
          {g.items
            .filter((i) => (approvals || i.to !== '/approvals') && (showAttendance || i.to !== '/attendance'))
            .map(({ to, label, icon: Icon }) => {
            const badge = byPath[to];
            return (
              <NavLink key={to} to={to} end={to === '/notify' || to === '/bots' || to === '/attendance'} title={badge?.title ? `${label} · ${badge.title}` : label}>
                <Icon size={19} aria-hidden />
                <span className="side-label">{label}</span>
                <NavBadgePill badge={badge} />
              </NavLink>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** Android-style bottom tabs for phones. */
function TabBar({ pathname }: { pathname: string }) {
  const active = activeTab(pathname);
  const { chatUnread, workActionCount, byPath } = useNavBadges();
  return (
    <nav className="tabbar" aria-label="เมนูหลัก">
      {TABS.map((t) => {
        const Icon = TAB_ICONS[t.path];
        const count = t.path === '/chats' ? chatUnread : t.path === '/work' ? workActionCount : 0;
        const isDing = t.path === '/chats' && byPath['/chats']?.tone === 'danger';
        return (
          <Link key={t.path} to={t.path} aria-current={active === t.path ? 'page' : undefined}>
            <span className="tabbar-icon-wrap">
              <Icon size={22} aria-hidden />
              {count > 0 && (
                <span className={`tabbar-badge${isDing ? ' ding' : ''}`} aria-label={`${count} รายการ`}>
                  {count > 99 ? '99+' : count}
                </span>
              )}
            </span>
            <span>{t.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** เอกสาร | ไฟล์ | คลังความรู้: the docs tab's segmented button, as in the Android app. */
function DocSegments({ pathname }: { pathname: string }) {
  return (
    <nav className="segments" aria-label="ประเภทเอกสาร">
      {DOC_SEGMENTS.map((d) => (
        <Link key={d.path} to={d.path} aria-current={pathname === d.path ? 'page' : undefined}>
          {d.label}
        </Link>
      ))}
    </nav>
  );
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
  useAppTheme(user?.avatarFileId);
  const navigate = useNavigate();
  // Runs before orgId's initializer so an org chosen in the app wins.
  const [embedded] = useState(() => initEmbed(location.search, tabStore(), (id) => prefs.set('org', id)));
  const { pathname } = useLocation();
  const mobile = useMobile() && !embedded;
  const termsVersion = useTermsVersion();
  const inChat = pathname.startsWith('/chats/');
  // Writing a document: the whole screen is for the page (the editor has its own back button).
  const inDoc = /^\/docs\/[^/]+$/.test(pathname);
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
  const navBadges = useProvideNavBadges(org, pathname);

  function pick(id: string) {
    setOrgId(id);
    prefs.set('org', id);
  }

  async function signOut() {
    await logout().catch(() => undefined);
    navigate('/login', { replace: true });
  }

  const ready = !!orgs && orgs.length > 0;
  const shellClass = embedded ? 'shell embedded' : mobile ? 'shell mobile' + (inChat ? ' in-chat' : '') + (inDoc ? ' in-doc' : '') : 'shell desk' + (ready ? ' with-side' : '');
  // Pages ease in when moving between sections (not between chats in one section).
  const section = pathname.split('/')[1] ?? '';
  return (
    <NavBadgesContext.Provider value={navBadges}>
      <div className={shellClass}>
        {mobile && !inChat && (
          <header className="mtop">
            <img className="brand-logo" src="/icon-192.png" alt="" />
            <span className="mtop-org">{org?.name ?? 'SCP Talk'}</span>
            <span className="spacer" />
            {ready && <GlobalQuickSearch org={org} />}
            {ready && <PwaInstallButton />}
            {ready && <StatusMenu />}
            {ready && <NotificationBell />}
          </header>
        )}
        {!embedded && !mobile && (
          <header className="topbar">
            <Link to="/chats" className="brand">
              <img className="brand-logo" src="/icon-192.png" alt="" />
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
            {orgs && orgs.length > 0 && <GlobalQuickSearch org={org} />}
            {orgs && orgs.length > 0 && <PwaInstallButton />}
            {orgs && orgs.length > 0 && <StatusMenu />}
            {orgs && orgs.length > 0 && <NotificationBell />}
            <Link to="/me" className="user user-chip" title={user?.email}>
              <Avatar name={user?.displayName ?? '?'} size="sm" userId={user?.id} fileId={user?.avatarFileId} />
              {user?.displayName}
            </Link>
            <button className="btn ghost small" onClick={signOut}>
              <LogOut size={16} aria-hidden />
              ออกจากระบบ
            </button>
          </header>
        )}
        {!embedded && !mobile && ready && <SideNav superadmin={!!user?.superadmin} admin={isAdmin(org?.myRole ?? '')} />}
        <main className="content">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {orgs === null && !error && <Loading />}
          {orgs && orgs.length === 0 && (
            <Onboarding
              name={user?.displayName ?? ''}
              onDone={(o) => {
                setOrgs([o]);
                pick(o.id);
              }}
            />
          )}
          {ready && (
            <div className="page" key={section}>
              {!inChat && !inDoc && <DailyBriefingBanner org={org} />}
              {mobile && DOC_SEGMENTS.some((d) => d.path === pathname) && <DocSegments pathname={pathname} />}
              <Outlet context={{ orgs, org, pick, signOut } satisfies OrgContext} />
            </div>
          )}
        </main>
        {ready && mobile && !inChat && !inDoc && <TabBar pathname={pathname} />}
        {ready && !embedded && org && pathname !== '/announcements' && <AnnouncementPopup key={org.id} orgId={org.id} />}
        {ready && !embedded && <IncomingCall />}
        {ready && !embedded && <LiveToastStack />}
        {ready && !embedded && <ChatAlerts />}
        {ready && <NewVersionBar />}
        {user && termsVersion && user.termsVersion !== termsVersion && <TermsDialog onSignOut={signOut} />}
      </div>
    </NavBadgesContext.Provider>
  );
}

/**
 * After an update, a tab left open (a phone keeps SCP Talk open for days)
 * offers to load the new version. Never reloads by itself: a draft or a call
 * may be open. Checks on start, when the app comes back to the screen, and
 * every 5 minutes.
 */
function NewVersionBar() {
  const [out, setOut] = useState(false);
  useEffect(() => {
    if (out) return;
    let live = true;
    const check = () => void newBuildOut().then((n) => live && n && setOut(true));
    const shown = () => document.visibilityState === 'visible' && check();
    check();
    const timer = window.setInterval(check, 5 * 60_000);
    document.addEventListener('visibilitychange', shown);
    window.addEventListener('online', check);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
      window.removeEventListener('online', check);
    };
  }, [out]);
  if (!out) return null;
  return (
    <div className="new-version" role="status">
      <span>SCP Talk มีเวอร์ชันใหม่</span>
      <button type="button" className="btn primary small" onClick={() => window.location.reload()}>
        โหลดใหม่
      </button>
    </div>
  );
}

/**
 * One-time offer to turn on browser push notifications.
 */
function ChatAlerts() {
  const [ask, setAsk] = useState(() => pushPermission() === 'default' && !localStorageGet('push-asked'));
  useEffect(() => {
    refreshPush();
  }, []);
  if (!ask) return null;
  return (
    <div className="push-offer card" role="dialog" aria-label="เปิดการแจ้งเตือน">
      <BellRing size={22} aria-hidden />
      <span className="grow">
        <strong>เปิดการแจ้งเตือน</strong>
        <span className="muted small"> ไม่พลาดข้อความ DING และสายเรียกเข้า แม้ปิดหน้านี้อยู่</span>
      </span>
      <button
        className="btn primary small"
        onClick={() =>
          void enablePush()
            .catch(() => false)
            .finally(() => (localStorageSet('push-asked', '1'), setAsk(false)))
        }
      >
        เปิด
      </button>
      <button className="btn ghost small" onClick={() => (localStorageSet('push-asked', '1'), setAsk(false))}>
        ไว้ทีหลัง
      </button>
    </div>
  );
}

function localStorageGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function localStorageSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
}
