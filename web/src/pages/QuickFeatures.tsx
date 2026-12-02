import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  FileText,
  Folder,
  Megaphone,
  MessageCircle,
  Phone,
  Search,
  Sparkles,
  Users,
  Video,
  X,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import {
  announcements,
  api,
  chat,
  drive,
  type Announcement,
  type DriveFile,
  type Member,
  type Message,
  type Org,
} from '../lib/api';
import { docs, type DocumentInfo, type Space } from '../lib/docs';
import { useSession } from '../lib/session';
import { useApprovalsEnabled } from '../lib/features';
import { Avatar } from './Avatar';
import { useNavBadges } from './NavBadges';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Topbar button to install SCP Talk as a desktop/mobile PWA app. */
export function PwaInstallButton() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [iosTip, setIosTip] = useState(false);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onPrompt);
  }, []);

  const isIos = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent) && !('MSStream' in window);
  const isStandalone = typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches;
  if (isStandalone || (!deferred && !isIos)) return null;

  return (
    <>
      <button
        type="button"
        className="btn ghost small pwa-install-btn"
        title="ติดตั้งแอป SCP Talk ลงหน้าจอมือถือหรือคอมพิวเตอร์"
        onClick={async () => {
          if (deferred) {
            await deferred.prompt();
            setDeferred(null);
          } else {
            setIosTip(true);
          }
        }}
      >
        <Download size={15} aria-hidden />
        <span className="hide-sm">ติดตั้งแอป</span>
      </button>
      {iosTip && (
        <div className="dialog-backdrop" onClick={() => setIosTip(false)}>
          <div className="dialog card" role="dialog" aria-label="วิธีติดตั้งลงหน้าจอ iPhone/iPad" onClick={(e) => e.stopPropagation()}>
            <header>
              <h2>ติดตั้ง SCP Talk ลงหน้าจอ</h2>
              <button type="button" className="icon-btn" onClick={() => setIosTip(false)}>
                <X size={18} />
              </button>
            </header>
            <p className="small">
              สำหรับ iPhone / iPad (Safari): กดปุ่ม <strong>แชร์ (Share ⬆️)</strong> ด้านล่างของเบราว์เซอร์ แล้วเลือก{' '}
              <strong>"เพิ่มไปยังหน้าจอโฮม" (Add to Home Screen)</strong>
            </p>
            <button type="button" className="btn primary" onClick={() => setIosTip(false)}>
              เข้าใจแล้ว
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** Global Quick Search (Ctrl + K): searches staff, chats, announcements, files, docs, and wiki spaces in one modal. */
export function GlobalQuickSearch({ org }: { org: Org | null }) {
  const approvalsEnabled = useApprovalsEnabled();
  const { canClock } = useNavBadges();
  const showAttendance = canClock || org?.myRole === 'owner' || org?.myRole === 'admin';
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [members, setMembers] = useState<Member[]>([]);
  const [annList, setAnnList] = useState<Announcement[]>([]);
  const [driveFiles, setDriveFiles] = useState<DriveFile[]>([]);
  const [docList, setDocList] = useState<DocumentInfo[]>([]);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [msgHits, setMsgHits] = useState<Message[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (!open || !org) return;
    setTimeout(() => inputRef.current?.focus(), 40);
    api.members(org.id).then(setMembers).catch(() => undefined);
    announcements.list(org.id).then(setAnnList).catch(() => undefined);
    drive.list(org.id).then((d) => setDriveFiles(d.files)).catch(() => undefined);
    docs.list(org.id).then(setDocList).catch(() => undefined);
    docs.spaces(org.id).then(setSpaces).catch(() => undefined);
  }, [open, org]);

  useEffect(() => {
    if (!open) return;
    const term = q.trim();
    if (term.length < 2) {
      setMsgHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      chat.search(term).then((r) => setMsgHits(r.slice(0, 5))).catch(() => setMsgHits([]));
    }, 280);
    return () => window.clearTimeout(timer);
  }, [open, q]);

  const term = q.trim().toLowerCase();

  const matchedMembers = useMemo(
    () =>
      term
        ? members
            .filter((m) => `${m.displayName} ${m.title} ${m.departmentName ?? ''} ${m.phone ?? ''} ${m.email} ${m.backofficeId ?? ''}`.toLowerCase().includes(term))
            .slice(0, 6)
        : [],
    [members, term],
  );
  const matchedAnns = useMemo(
    () => (term ? annList.filter((a) => `${a.title} ${a.body}`.toLowerCase().includes(term)).slice(0, 4) : []),
    [annList, term],
  );
  const matchedFiles = useMemo(
    () => (term ? driveFiles.filter((f) => f.name.toLowerCase().includes(term)).slice(0, 4) : []),
    [driveFiles, term],
  );
  const matchedDocs = useMemo(
    () => (term ? docList.filter((d) => d.title.toLowerCase().includes(term)).slice(0, 4) : []),
    [docList, term],
  );
  const matchedSpaces = useMemo(
    () => (term ? spaces.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(term)).slice(0, 4) : []),
    [spaces, term],
  );

  function go(to: string) {
    setOpen(false);
    setQ('');
    navigate(to);
  }

  async function chatWith(uid: string) {
    try {
      const c = await chat.openDirect(uid);
      go(`/chats/${c.id}`);
    } catch {
      go('/contacts');
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn ghost small quick-search-trigger"
        onClick={() => setOpen(true)}
        aria-label="ค้นหาด่วน (Ctrl+K)"
        title="ค้นหาบุคลากร แชต ประกาศ ไฟล์ และคู่มือ (Ctrl+K)"
      >
        <Search size={16} aria-hidden />
        <span className="hide-sm">ค้นหาด่วน</span>
        <kbd className="quick-kbd hide-sm">Ctrl+K</kbd>
      </button>

      {open && (
        <div className="dialog-backdrop" onClick={() => setOpen(false)}>
          <div className="dialog card quick-search-modal" role="dialog" aria-label="ค้นหาด่วนทั้งระบบ" onClick={(e) => e.stopPropagation()}>
            <div className="quick-search-bar">
              <Search size={19} aria-hidden />
              <input
                ref={inputRef}
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="พิมพ์ชื่อบุคลากร แผนก เบอร์โทร ข้อความแชต ประกาศ ไฟล์ หรือคู่มือ…"
                aria-label="คำค้นหา"
              />
              <button type="button" className="icon-btn" aria-label="ปิด" onClick={() => setOpen(false)}>
                <X size={18} />
              </button>
            </div>

            {!term ? (
              <div className="quick-shortcuts">
                <p className="muted small">ทางลัดด่วน</p>
                <div className="quick-shortcut-grid">
                  {showAttendance && (
                    <button type="button" className="btn small" onClick={() => go('/attendance')}>
                      <Clock size={15} /> ลงเวลาเข้า-ออกงาน
                    </button>
                  )}
                  {approvalsEnabled && (
                    <button type="button" className="btn small" onClick={() => go('/approvals')}>
                      <ClipboardCheck size={15} /> ยื่นใบลา / ขอแก้เวลา
                    </button>
                  )}
                  <button type="button" className="btn small" onClick={() => go('/bots')}>
                    <Sparkles size={15} /> บอตเวร IPD / Refer / ค่าไฟ
                  </button>
                  <button type="button" className="btn small" onClick={() => go('/wiki')}>
                    <BookOpen size={15} /> คู่มือ & อบรมออนไลน์
                  </button>
                </div>
              </div>
            ) : (
              <div className="quick-results">
                {matchedMembers.length === 0 &&
                  msgHits.length === 0 &&
                  matchedAnns.length === 0 &&
                  matchedFiles.length === 0 &&
                  matchedDocs.length === 0 &&
                  matchedSpaces.length === 0 && <p className="muted small pad">ไม่พบข้อมูลที่ตรงกับ "{q}"</p>}

                {matchedMembers.length > 0 && (
                  <div className="quick-group">
                    <div className="quick-group-title">
                      <Users size={14} /> บุคลากร ({matchedMembers.length})
                    </div>
                    {matchedMembers.map((m) => (
                      <div key={m.userId} className="quick-item">
                        <Avatar name={m.displayName} userId={m.userId} fileId={m.avatarFileId} size="sm" />
                        <div className="grow">
                          <strong>{m.displayName}</strong>
                          <span className="muted small">
                            {' '}
                            · {[m.title, m.departmentName, m.phone].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                        <button type="button" className="btn ghost small" onClick={() => void chatWith(m.userId)}>
                          <MessageCircle size={14} /> แชต
                        </button>
                        {m.phone && (
                          <a className="btn ghost small" href={`tel:${m.phone}`}>
                            <Phone size={14} /> โทร
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {msgHits.length > 0 && (
                  <div className="quick-group">
                    <div className="quick-group-title">
                      <MessageCircle size={14} /> ข้อความในแชต ({msgHits.length})
                    </div>
                    {msgHits.map((m) => (
                      <button key={m.id} type="button" className="quick-item link" onClick={() => go(`/chats/${m.conversationId}#m-${m.seq}`)}>
                        <MessageCircle size={16} />
                        <div className="grow">
                          <strong>{m.senderName}:</strong> <span className="small">{m.body}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {matchedAnns.length > 0 && (
                  <div className="quick-group">
                    <div className="quick-group-title">
                      <Megaphone size={14} /> ประกาศ ({matchedAnns.length})
                    </div>
                    {matchedAnns.map((a) => (
                      <button key={a.id} type="button" className="quick-item link" onClick={() => go(`/announcements?open=${a.id}`)}>
                        <Megaphone size={16} />
                        <div className="grow">
                          <strong>{a.title}</strong>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {matchedSpaces.length > 0 && (
                  <div className="quick-group">
                    <div className="quick-group-title">
                      <BookOpen size={14} /> คลังความรู้ & คู่มือ ({matchedSpaces.length})
                    </div>
                    {matchedSpaces.map((s) => (
                      <button key={s.id} type="button" className="quick-item link" onClick={() => go(`/wiki/${s.id}`)}>
                        <BookOpen size={16} />
                        <div className="grow">
                          <strong>{s.name}</strong> <span className="muted small">({s.files} ไฟล์)</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {matchedDocs.length > 0 && (
                  <div className="quick-group">
                    <div className="quick-group-title">
                      <FileText size={14} /> เอกสารออนไลน์ ({matchedDocs.length})
                    </div>
                    {matchedDocs.map((d) => (
                      <button key={d.id} type="button" className="quick-item link" onClick={() => go(`/docs/${d.id}`)}>
                        <FileText size={16} />
                        <div className="grow">
                          <strong>{d.title}</strong>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {matchedFiles.length > 0 && (
                  <div className="quick-group">
                    <div className="quick-group-title">
                      <Folder size={14} /> ไฟล์ใน Drive ({matchedFiles.length})
                    </div>
                    {matchedFiles.map((f) => (
                      <button key={f.id} type="button" className="quick-item link" onClick={() => go('/drive')}>
                        <Folder size={16} />
                        <div className="grow">
                          <strong>{f.name}</strong>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** Daily Morning Briefing Banner shown at the top of the page when the user has actionable items today. */
export function DailyBriefingBanner({ org }: { org: Org | null }) {
  const { user } = useSession();
  const { byPath } = useNavBadges();
  const todayKey = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  const storageKey = `brief-dismiss-${todayKey}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });

  if (dismissed || !org || !user) return null;

  const att = byPath['/attendance'];
  const ann = byPath['/announcements'];
  const tasks = byPath['/tasks'];
  const appr = byPath['/approvals'];
  const meet = byPath['/meetings'];
  const notify = byPath['/notify'];

  const needClockIn = att?.text === 'ยังไม่ลง';
  const hasAnn = !!ann;
  const hasTasks = !!tasks;
  const hasAppr = !!appr;
  const hasMeet = !!meet;
  const hasNotify = notify?.tone === 'danger';

  if (!needClockIn && !hasAnn && !hasTasks && !hasAppr && !hasMeet && !hasNotify) return null;

  function dismiss() {
    setDismissed(true);
    try {
      sessionStorage.setItem(storageKey, '1');
    } catch {
      /* ignore */
    }
  }

  return (
    <section className="card daily-brief-banner" aria-label="สรุปงานประจำวัน">
      <div className="daily-brief-head">
        <span className="daily-brief-icon" aria-hidden>
          <Sparkles size={18} />
        </span>
        <div className="grow">
          <strong>สวัสดีคุณ{user.displayName} · สรุปสิ่งที่ต้องทำวันนี้</strong>
        </div>
        <button type="button" className="icon-btn" aria-label="ซ่อนสรุปวันนี้" title="ซ่อนสรุปวันนี้" onClick={dismiss}>
          <X size={16} />
        </button>
      </div>
      <div className="daily-brief-pills">
        {needClockIn && (
          <Link to="/attendance" className="daily-pill warn">
            <Clock size={14} /> ยังไม่ได้ลงเวลาเข้างานวันนี้
          </Link>
        )}
        {att?.text === 'เข้าแล้ว' && (
          <Link to="/attendance" className="daily-pill ok">
            <CheckCircle2 size={14} /> ลงเวลาเข้างานแล้ว
          </Link>
        )}
        {hasMeet && (
          <Link to="/meetings" className="daily-pill live">
            <Video size={14} /> ประชุม: {meet?.text}
          </Link>
        )}
        {hasAnn && (
          <Link to="/announcements" className="daily-pill danger">
            <Megaphone size={14} /> ประกาศใหม่ {ann?.text} เรื่อง
          </Link>
        )}
        {hasAppr && (
          <Link to="/approvals" className="daily-pill warn">
            <ClipboardCheck size={14} /> รอคุณอนุมัติ {appr?.text} รายการ
          </Link>
        )}
        {hasTasks && (
          <Link to="/tasks" className="daily-pill brand">
            <CheckCircle2 size={14} /> งานที่ต้องทำ {tasks?.text} งาน
          </Link>
        )}
        {hasNotify && (
          <Link to="/notify" className="daily-pill danger">
            <Sparkles size={14} /> แจ้งเตือนระบบ รพ. {notify?.text} รายการ
          </Link>
        )}
      </div>
    </section>
  );
}
