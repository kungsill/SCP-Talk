import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { BellRing, MessageCircle, Sparkles, X } from 'lucide-react';
import { useNavigate } from 'react-router';
import {
  announcementPending,
  announcements,
  api,
  approvals,
  attendance,
  chat,
  drive,
  notifications,
  request,
  tasks,
  trainingApi,
  type AppNotification,
  type Message,
  type Org,
  type Presence,
} from '../lib/api';
import { assistant } from '../lib/assistant';
import { bots } from '../lib/bots';
import { docs } from '../lib/docs';
import { useApprovalsEnabled, useTrainingEnabled } from '../lib/features';
import { forms } from '../lib/forms';
import { playAlertSound, setUnreadTitle, showDesktopNotification } from '../lib/notify';
import { subscribe } from '../lib/realtime';
import { isQuietNow, startMyStatusSync } from '../lib/quiet';
import { scpNotify } from '../lib/scpnotify';
import { useSession } from '../lib/session';
import { canJoin, meetingPhase } from '../lib/time';
import { isAdmin } from '../lib/workbench';

export type NavBadgeTone = 'brand' | 'danger' | 'warn' | 'ok' | 'live' | 'mute';

export interface NavBadge {
  text: string;
  tone: NavBadgeTone;
  dot?: boolean;
  title?: string;
}

export interface LiveToastItem {
  id: string;
  kind: 'chat' | 'ding' | 'ai' | 'notify';
  title: string;
  body: string;
  to: string;
  notifId?: string;
}

export interface NavBadgesState {
  byPath: Record<string, NavBadge | undefined>;
  chatUnread: number;
  workActionCount: number;
  canClock: boolean;
  toasts: LiveToastItem[];
  dismissToast: (id: string) => void;
  refresh: () => void;
}

const NavBadgesContext = createContext<NavBadgesState>({
  byPath: {},
  chatUnread: 0,
  workActionCount: 0,
  canClock: false,
  toasts: [],
  dismissToast: () => undefined,
  refresh: () => undefined,
});

export function useNavBadges(): NavBadgesState {
  return useContext(NavBadgesContext);
}

const DAY = 86_400_000;

function countBadge(n: number, tone: NavBadgeTone = 'brand', title?: string): NavBadge | undefined {
  if (n <= 0) return undefined;
  return { text: n > 99 ? '99+' : String(n), tone, title };
}

function previewBody(m: Message): string {
  if (m.type === 'image') return '📷 ส่งรูปภาพ';
  if (m.type === 'file') return `📎 ${m.file?.name || 'ส่งไฟล์'}`;
  if (m.type === 'sticker') return '😊 ส่งสติกเกอร์';
  const text = (m.body || '').replace(/\s+/g, ' ').trim();
  return text.length > 90 ? text.slice(0, 88) + '…' : text || 'ข้อความใหม่';
}

export function useProvideNavBadges(org: Org | null, pathname: string): NavBadgesState {
  const { user } = useSession();
  const navigate = useNavigate();
  const approvalsEnabled = useApprovalsEnabled();
  const trainingEnabled = useTrainingEnabled();
  const [byPath, setByPath] = useState<Record<string, NavBadge | undefined>>({});
  const [chatUnread, setChatUnread] = useState(0);
  const [workActionCount, setWorkActionCount] = useState(0);
  const [canClockState, setCanClockState] = useState(false);
  const [toasts, setToasts] = useState<LiveToastItem[]>([]);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const convNamesRef = useRef<Map<string, { name: string; assistant?: boolean }>>(new Map());
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const t = toastTimersRef.current.get(id);
    if (t) {
      window.clearTimeout(t);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((x) => x.id !== id));
  }, []);

  const pushToast = useCallback((item: LiveToastItem) => {
    setToasts((prev) => [item, ...prev.filter((x) => x.id !== item.id)].slice(0, 3));
    const old = toastTimersRef.current.get(item.id);
    if (old) window.clearTimeout(old);
    const timer = window.setTimeout(() => {
      toastTimersRef.current.delete(item.id);
      setToasts((prev) => prev.filter((x) => x.id !== item.id));
    }, 5500);
    toastTimersRef.current.set(item.id, timer);
  }, []);

  useEffect(() => {
    const map = toastTimersRef.current;
    return () => {
      map.forEach((t) => window.clearTimeout(t));
      map.clear();
    };
  }, []);

  const loadFast = useCallback(() => {
    if (!user) return;
    chat
      .list()
      .then((list) => {
        const cmap = new Map<string, { name: string; assistant?: boolean }>();
        let unread = 0;
        let dingConvs = 0;
        for (const c of list) {
          cmap.set(c.id, { name: c.name, assistant: c.assistant });
          if (!c.muted) unread += c.unread;
          if (c.unread > 0 && c.lastMessage?.ding) dingConvs += c.unread;
        }
        convNamesRef.current = cmap;
        setUnreadTitle(unread);
        setChatUnread(unread);
        setByPath((prev) => ({
          ...prev,
          '/chats':
            dingConvs > 0
              ? { text: `DING ${dingConvs > 99 ? '99+' : dingConvs}`, tone: 'danger', title: `ข้อความ DING ด่วน ${dingConvs} รายการ` }
              : countBadge(unread, 'brand', `ข้อความยังไม่อ่าน ${unread} รายการ`),
        }));
      })
      .catch(() => undefined);
  }, [user]);

  const loadAll = useCallback(() => {
    if (!user || !org) return;
    const orgId = org.id;
    const admin = isAdmin(org.myRole);
    const superadmin = !!user.superadmin;
    const now = Date.now();

    loadFast();

    const pAnn = announcements.list(orgId).catch(() => []);
    const pTasks = tasks.list(orgId, 'assigned', 'open').catch(() => []);
    const pAtt = attendance.today(orgId).catch(() => null);
    const pForms = forms.list(orgId).catch(() => []);
    const pMeet = api.meetings(now - DAY, now + 30 * DAY).catch(() => []);
    const pAppr = approvalsEnabled ? approvals.list(orgId, 'todo').catch(() => []) : Promise.resolve([]);
    const pNotif = notifications.list().catch(() => ({ items: [], unread: 0 }));
    const pSubs = scpNotify.subscriptions().catch(() => []);
    const pBots = bots.list(orgId).catch(() => []);
    const pDrive = drive.list(orgId).catch(() => null);
    const pDocs = docs.list(orgId).catch(() => []);
    const pSpaces = docs.spaces(orgId).catch(() => []);

    void Promise.all([pAnn, pTasks, pAtt, pForms, pMeet, pAppr, pNotif, pSubs, pBots, pDrive, pDocs, pSpaces]).then(
      ([annList, taskList, attRes, formList, meetList, apprList, notifRes, subList, botList, driveRes, docList, spaceList]) => {
        const next: Record<string, NavBadge | undefined> = {};

        // 1. ประกาศ (/announcements)
        const pendingAnn = annList.filter(announcementPending).length;
        next['/announcements'] = countBadge(pendingAnn, 'danger', `ประกาศที่ยังไม่อ่าน/รับทราบ ${pendingAnn} รายการ`);

        // 2. งาน (/tasks)
        const openTasks = taskList.filter((t) => t.status === 'todo' || t.status === 'doing');
        const overdueTasks = openTasks.filter((t) => t.overdue || (t.dueAt && t.dueAt < now)).length;
        next['/tasks'] =
          openTasks.length > 0
            ? {
                text: openTasks.length > 99 ? '99+' : String(openTasks.length),
                tone: overdueTasks > 0 ? 'danger' : 'brand',
                title: overdueTasks > 0 ? `งานค้าง ${openTasks.length} งาน (เลยกำหนด ${overdueTasks})` : `งานที่ต้องทำ ${openTasks.length} งาน`,
              }
            : undefined;

        // 3. อนุมัติ (/approvals)
        const pendingAppr = apprList.length;
        next['/approvals'] = countBadge(pendingAppr, 'warn', `คำขอรออนุมัติ ${pendingAppr} รายการ`);

        // 4. ลงเวลา (/attendance)
        let attAction = 0;
        const canClock =
          !attRes?.settings ||
          attRes.settings.clockAccessMode !== 'selected' ||
          (attRes.settings.clockUserIds ?? []).includes(user.id);
        setCanClockState(canClock);
        if (attRes?.today && canClock) {
          const td = attRes.today;
          if (td.status === 'leave') {
            next['/attendance'] = { text: 'ลา', tone: 'mute', title: 'วันนี้ลา' };
          } else if (td.status === 'off' || td.status === 'holiday') {
            next['/attendance'] = { text: td.status === 'holiday' ? 'วันหยุด' : 'หยุด', tone: 'mute', title: td.holiday || 'วันหยุด' };
          } else if (!td.in) {
            next['/attendance'] = { text: 'ยังไม่ลง', tone: 'warn', dot: true, title: 'ยังไม่ได้ลงเวลาเข้างานวันนี้' };
            attAction = 1;
          } else if (td.in && !td.out) {
            next['/attendance'] = { text: 'เข้าแล้ว', tone: 'ok', dot: true, title: 'ลงเวลาเข้างานแล้ว' };
          } else {
            next['/attendance'] = { text: '✓ ครบ', tone: 'mute', title: 'ลงเวลาเข้า-ออกครบแล้ว' };
          }
        }

        // 5. ฟอร์ม (/forms)
        const pendingForms = formList.filter((f) => f.status === 'open' && f.canSubmit && f.myResponseCount === 0).length;
        next['/forms'] = countBadge(pendingForms, 'brand', `แบบฟอร์มรอตอบ ${pendingForms} รายการ`);

        // 6. การประชุม (/meetings)
        const orgMeets = meetList.filter((m) => !m.orgId || m.orgId === orgId);
        const liveMeets = orgMeets.filter((m) => canJoin(meetingPhase(m, now)));
        const waitingMeets = orgMeets.filter(
          (m) => !['ended', 'cancelled'].includes(meetingPhase(m, now)) && m.organizerId !== user.id && m.myResponse === 'pending',
        );
        if (liveMeets.length > 0) {
          next['/meetings'] = {
            text: liveMeets.length > 1 ? `LIVE ${liveMeets.length}` : 'LIVE',
            tone: 'live',
            dot: true,
            title: `มีห้องประชุมกำลังเปิดอยู่ ${liveMeets.length} ห้อง`,
          };
        } else if (waitingMeets.length > 0) {
          next['/meetings'] = {
            text: `${waitingMeets.length} รอตอบ`,
            tone: 'warn',
            title: `คำเชิญประชุมรอตอบรับ ${waitingMeets.length} รายการ`,
          };
        }

        // 7. การแจ้งเตือน SCP Notify (/notify) สำหรับบุคลากรทุกคน
        const unreadExt = notifRes.items.filter((n) => n.type === 'notify.external' && !n.read).length;
        if (unreadExt > 0) {
          next['/notify'] = countBadge(unreadExt, 'danger', `แจ้งเตือนใหม่จากระบบโรงพยาบาล ${unreadExt} รายการ`);
        } else if (subList.length > 0) {
          next['/notify'] = { text: `${subList.length} เชื่อมแล้ว`, tone: 'ok', dot: true, title: `เชื่อมรับแจ้งเตือนแล้ว ${subList.length} ระบบ` };
        }

        // 8. บอตขององค์กร (/bots) & จัดการบอต (/bots/admin)
        const activeBots = botList.filter((b) => b.enabled).length;
        if (activeBots > 0) {
          next['/bots'] = { text: `${activeBots} บอต`, tone: 'brand', title: `บอตพร้อมใช้งาน ${activeBots} ตัว` };
          if (admin) {
            next['/bots/admin'] = { text: `${activeBots} บอต`, tone: 'brand', title: `บอตที่เปิดใช้งาน ${activeBots} ตัว` };
          }
        }

        // 9. เอกสารและความรู้: ไฟล์ (/drive), เอกสาร (/docs), คลังความรู้ (/wiki)
        if (driveRes) {
          const newFiles = driveRes.files.filter((f) => now - f.updatedAt < DAY).length;
          const totalDrive = driveRes.files.length + driveRes.folders.length;
          if (newFiles > 0) {
            next['/drive'] = { text: `ใหม่ ${newFiles}`, tone: 'brand', dot: true, title: `มีไฟล์อัปเดตใหม่วันนี้ ${newFiles} ไฟล์` };
          } else if (totalDrive > 0) {
            next['/drive'] = { text: `${totalDrive}`, tone: 'mute', title: `ไฟล์และโฟลเดอร์ ${totalDrive} รายการ` };
          }
        }

        const newDocs = docList.filter((d) => now - d.updatedAt < DAY).length;
        if (newDocs > 0) {
          next['/docs'] = { text: `ใหม่ ${newDocs}`, tone: 'brand', dot: true, title: `มีเอกสารอัปเดตใหม่วันนี้ ${newDocs} ฉบับ` };
        } else if (docList.length > 0) {
          next['/docs'] = { text: `${docList.length}`, tone: 'mute', title: `เอกสารทั้งหมด ${docList.length} ฉบับ` };
        }

        const totalPages = spaceList.reduce((acc, s) => acc + (s.pages || 0), 0);
        if (totalPages > 0 || spaceList.length > 0) {
          next['/wiki'] = {
            text: totalPages > 0 ? `${totalPages} หน้า` : `${spaceList.length} หมวด`,
            tone: 'mute',
            title: `คลังความรู้ ${spaceList.length} หมวด · ${totalPages} หน้า`,
          };
        }

        // 10. องค์กร (/org)
        if (org.memberCount > 0) {
          next['/org'] = { text: `${org.memberCount} คน`, tone: 'mute', title: `สมาชิกในองค์กร ${org.memberCount} คน` };
        }

        setWorkActionCount(pendingAnn + openTasks.length + pendingAppr + pendingForms + waitingMeets.length + unreadExt + attAction);
        setByPath((prev) => ({ ...prev, ...next }));
      },
    );

    // Training progress badge on คลังความรู้ (/wiki) if linked
    if (trainingEnabled) {
      trainingApi
        .me(orgId)
        .then((tr) => {
          const reqs = tr.requirements ?? [];
          if (reqs.length > 0) {
            const done = reqs.filter((r) => r.options.some((o) => tr.uploadedCourses.includes(o.name))).length;
            const pct = Math.round((done / reqs.length) * 100);
            setByPath((prev) => ({
              ...prev,
              '/wiki':
                pct >= 100
                  ? { text: '✓ อบรมครบ', tone: 'ok', title: `ส่งหลักฐานอบรมครบ ${done}/${reqs.length} หมวด` }
                  : { text: `อบรม ${pct}%`, tone: 'warn', dot: true, title: `ความก้าวหน้าอบรมออนไลน์ ${done}/${reqs.length} หมวด (${pct}%)` },
            }));
          }
        })
        .catch(() => undefined);
    }

    // Online count for รายชื่อ (/contacts) & สถิติการใช้งาน (/stats)
    if (admin) {
      request<{ onlineNow: number; onDutyNow: number }>('GET', `/api/v1/orgs/${encodeURIComponent(orgId)}/stats`)
        .then((st) => {
          const activeCount = Math.max(st.onlineNow, st.onDutyNow);
          setByPath((prev) => ({
            ...prev,
            '/contacts':
              activeCount > 0
                ? { text: `${activeCount} ออนไลน์`, tone: 'ok', dot: true, title: `ออนไลน์ตอนนี้ ${st.onlineNow} คน · ปฏิบัติงาน ${st.onDutyNow} คน` }
                : org.memberCount > 0
                  ? { text: `${org.memberCount}`, tone: 'mute', title: `สมาชิกทั้งหมด ${org.memberCount} คน` }
                  : undefined,
            '/stats': st.onlineNow > 0 ? { text: `${st.onlineNow} ออนไลน์`, tone: 'ok', dot: true } : undefined,
          }));
        })
        .catch(() => undefined);
    } else {
      api
        .members(orgId)
        .then((members) => {
          const ids = members.slice(0, 300).map((m) => m.userId);
          if (!ids.length) return;
          return request<Record<string, Presence>>('GET', '/api/v1/presence?ids=' + encodeURIComponent(ids.join(','))).then((pres) => {
            const onCount = Object.values(pres).filter((p) => p.online ?? (p.status === 'online' || p.status === 'on_duty')).length;
            setByPath((prev) => ({
              ...prev,
              '/contacts':
                onCount > 0
                  ? { text: `${onCount} ออนไลน์`, tone: 'ok', dot: true, title: `ออนไลน์/ปฏิบัติงาน ${onCount} คน` }
                  : { text: `${members.length}`, tone: 'mute', title: `สมาชิกทั้งหมด ${members.length} คน` },
            }));
          });
        })
        .catch(() => undefined);
    }

    // Admin management badges: ลงเวลา (/attendance/admin), ตั้งค่า SCP Notify, น้องชมพู (AI), ผู้ดูแลระบบ
    if (admin) {
      attendance
        .faceEnrollments(orgId)
        .then((enrolls) => {
          const pendingFaces = enrolls.filter((e) => e.status === 'pending').length;
          const activeFaces = enrolls.filter((e) => e.status === 'active').length;
          setByPath((prev) => ({
            ...prev,
            '/attendance/admin':
              pendingFaces > 0
                ? { text: `${pendingFaces} รออนุมัติหน้า`, tone: 'warn', dot: true, title: `มีใบหน้ารอ HRD อนุมัติ ${pendingFaces} คน` }
                : activeFaces > 0
                  ? { text: `${activeFaces} ใบหน้า`, tone: 'ok', title: `อนุมัติใบหน้าแล้ว ${activeFaces} คน` }
                  : { text: 'ตั้งค่า', tone: 'mute', title: 'จัดการใบหน้าและตั้งค่าระบบลงเวลา' },
            '/admin':
              pendingFaces > 0
                ? { text: `${pendingFaces} รออนุมัติหน้า`, tone: 'warn', dot: true, title: `มีใบหน้ารอ HRD อนุมัติ ${pendingFaces} คน` }
                : prev['/admin'] ?? { text: 'ศูนย์ตั้งค่า', tone: 'brand', title: 'ศูนย์ผู้ดูแลระบบและการตั้งค่าทั้งหมด' },
          }));
        })
        .catch(() => undefined);

      scpNotify
        .apps(orgId)
        .then((apps) => {
          const activeApps = apps.filter((a) => !a.revoked).length;
          if (activeApps > 0) {
            setByPath((prev) => ({
              ...prev,
              '/notify/admin': { text: `${activeApps} เว็บ`, tone: 'ok', dot: true, title: `เชื่อมต่อระบบภายนอก ${activeApps} เว็บไซต์` },
            }));
          }
        })
        .catch(() => undefined);

      assistant
        .info(orgId)
        .then((info) => {
          if (info?.userId) {
            setByPath((prev) => ({
              ...prev,
              '/assistant/admin': info.enabled
                ? { text: 'AI พร้อม', tone: 'ok', dot: true, title: `${info.name} เปิดให้บริการอยู่` }
                : { text: 'ปิด', tone: 'mute', title: `${info.name} ปิดอยู่` },
            }));
          }
        })
        .catch(() => undefined);
    }

    if (superadmin) {
      api
        .adminSummary()
        .then((sum) => {
          setByPath((prev) => ({
            ...prev,
            '/admin':
              sum.mustChange > 0
                ? { text: `${sum.mustChange} รอตั้งรหัส`, tone: 'warn', title: `ผู้ใช้ยังใช้รหัสชั่วคราว ${sum.mustChange} คน` }
                : { text: `${sum.active}`, tone: 'mute', title: `บัญชีที่ใช้งานปกติ ${sum.active} คน` },
          }));
        })
        .catch(() => undefined);
    }
  }, [user, org, approvalsEnabled, trainingEnabled, loadFast]);

  // Initial load & refresh on route change or focus
  useEffect(() => {
    loadAll();
  }, [loadAll, pathname]);

  useEffect(() => {
    const onFocus = () => loadAll();
    window.addEventListener('focus', onFocus);
    const iv = window.setInterval(loadAll, 60_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(iv);
    };
  }, [loadAll]);

  // WebSocket live updates + distinct audio tones + OS desktop notification + live toast popups
  useEffect(() => {
    if (!user) return;
    let debounce = 0;
    const scheduleFast = () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(loadFast, 450);
    };
    const scheduleAll = () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(loadAll, 550);
    };

    // "Do not disturb" or "in a meeting": lists still update, but no sound, pop-up or desktop notification.
    startMyStatusSync();
    const off = subscribe((ev) => {
      if (ev.type === 'message.new') {
        const m = ev.data as Message;
        const here = pathRef.current === '/chats/' + m.conversationId && !document.hidden;
        if (m.senderId && m.senderId !== user.id && m.type !== 'system' && !here && !isQuietNow()) {
          const conv = convNamesRef.current.get(m.conversationId);
          const isAi = conv?.assistant || m.senderName.includes('น้องชมพู');
          const kind: LiveToastItem['kind'] = m.ding ? 'ding' : isAi ? 'ai' : 'chat';
          playAlertSound(kind);
          const title = m.ding
            ? `🚨 DING ด่วน · ${m.senderName || conv?.name || 'แชต'}`
            : conv?.name && conv.name !== m.senderName
              ? `${m.senderName} (${conv.name})`
              : m.senderName || conv?.name || 'ข้อความใหม่';
          const body = previewBody(m);
          const to = `/chats/${m.conversationId}`;
          pushToast({
            id: 'msg-' + m.id,
            kind,
            title,
            body,
            to,
          });
          if (document.hidden || m.ding) {
            showDesktopNotification({
              title,
              body,
              tag: 'scp-chat-' + m.conversationId,
              urgent: m.ding,
              onClick: () => navigate(to),
            });
          }
        }
        scheduleFast();
      } else if (
        ev.type === 'conversation.updated' ||
        ev.type === 'conversation.read' ||
        ev.type === 'message.recalled'
      ) {
        scheduleFast();
      } else if (ev.type === 'notification.new') {
        const n = ev.data as AppNotification | undefined;
        if (n && n.title && !isQuietNow()) {
          const d = n.data ?? {};
          let to = '/notify';
          if (d.conversationId) to = `/chats/${d.conversationId}`;
          else if (d.meetingId) to = `/meetings/${d.meetingId}`;
          else if (d.approvalId) to = `/approvals/${d.approvalId}`;
          else if (d.taskId) to = `/tasks?open=${d.taskId}`;
          else if (d.announcementId) to = `/announcements?open=${d.announcementId}`;
          else if (d.docId) to = `/docs/${d.docId}`;
          const body = (n.body || '').slice(0, 120);
          playAlertSound('notify');
          pushToast({
            id: 'notif-' + (n.id || Date.now()),
            kind: 'notify',
            title: n.title,
            body,
            to,
            notifId: n.id,
          });
          if (document.hidden) {
            showDesktopNotification({
              title: n.title,
              body,
              tag: 'scp-notif-' + (n.id || Date.now()),
              onClick: () => navigate(to),
            });
          }
        }
        scheduleAll();
      } else if (ev.type === 'approval.updated' || ev.type === 'task.updated' || ev.type === 'hello') {
        scheduleAll();
      }
    });

    return () => {
      off();
      window.clearTimeout(debounce);
    };
  }, [user, loadFast, loadAll, pushToast, navigate]);

  return {
    byPath,
    chatUnread,
    workActionCount,
    canClock: canClockState,
    toasts,
    dismissToast,
    refresh: loadAll,
  };
}

export { NavBadgesContext };

/** Renders a right-side pill badge in the desktop sidebar or on mobile workbench tiles. */
export function NavBadgePill({ badge, className = '' }: { badge?: NavBadge; className?: string }) {
  if (!badge) return null;
  return (
    <span
      className={`nav-badge tone-${badge.tone}${badge.dot ? ' has-dot' : ''}${className ? ' ' + className : ''}`}
      title={badge.title || badge.text}
      aria-label={badge.title || badge.text}
    >
      {badge.dot && <span className="nav-badge-dot" aria-hidden />}
      <span className="nav-badge-text">{badge.text}</span>
    </span>
  );
}

/** Floating live toast stack (top-right on desktop, top on mobile) for incoming messages & notifications. */
export function LiveToastStack() {
  const { toasts, dismissToast } = useNavBadges();
  const navigate = useNavigate();
  if (toasts.length === 0) return null;

  return (
    <div className="live-toast-stack" role="region" aria-label="การแจ้งเตือนล่าสุด" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`live-toast kind-${t.kind}`}>
          <button
            type="button"
            className="live-toast-main"
            onClick={() => {
              if (t.notifId) void notifications.read(t.notifId).catch(() => undefined);
              dismissToast(t.id);
              navigate(t.to);
            }}
          >
            <span className="live-toast-icon" aria-hidden>
              {t.kind === 'ai' ? <Sparkles size={18} /> : t.kind === 'notify' || t.kind === 'ding' ? <BellRing size={18} /> : <MessageCircle size={18} />}
            </span>
            <span className="live-toast-content">
              <strong className="live-toast-title">{t.title}</strong>
              <span className="live-toast-body">{t.body}</span>
            </span>
          </button>
          <button type="button" className="live-toast-close" aria-label="ปิดการแจ้งเตือน" onClick={() => dismissToast(t.id)}>
            <X size={15} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}
