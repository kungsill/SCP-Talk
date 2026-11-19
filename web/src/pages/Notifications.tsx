import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { notifications, type AppNotification } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { formatDate, formatTime } from '../lib/time';

/** Header bell: unread count, recent notifications, jump to the related item. */
export function NotificationBell() {
  const navigate = useNavigate();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    notifications
      .list()
      .then((r) => {
        setItems(r.items);
        setUnread(r.unread);
      })
      .catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  useEffect(() => subscribe((ev) => (ev.type === 'notification.new' || ev.type === 'hello') && load()), [load]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  async function go(n: AppNotification) {
    setOpen(false);
    if (!n.read) await notifications.read(n.id).catch(() => undefined);
    load();
    const d = n.data ?? {};
    if (n.type === 'notify.external' && !d.conversationId) navigate('/notify');
    else if (d.conversationId) navigate(`/chats/${d.conversationId}`);
    else if (d.meetingId) navigate(`/meetings/${d.meetingId}`);
    else if (d.approvalId) navigate(`/approvals/${d.approvalId}`);
    else if (d.taskId) navigate(`/tasks?open=${d.taskId}`);
    else if (d.announcementId) navigate(`/announcements?open=${d.announcementId}`);
    else if (d.docId) navigate(`/docs/${d.docId}`);
  }

  return (
    <div className="bell" ref={ref}>
      <button className="btn ghost" aria-label={`การแจ้งเตือน ${unread} รายการที่ยังไม่อ่าน`} onClick={() => setOpen((v) => !v)}>
        🔔{unread > 0 && <span className="badge">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="bell-menu card" role="menu">
          <header>
            <strong>การแจ้งเตือน</strong>
            {unread > 0 && (
              <button className="btn ghost small" onClick={() => notifications.readAll().then(load)}>
                อ่านทั้งหมด
              </button>
            )}
          </header>
          {items.length === 0 && <p className="muted small pad">ยังไม่มีการแจ้งเตือน</p>}
          <ul>
            {items.map((n) => (
              <li key={n.id}>
                <button className={'bell-item' + (n.read ? '' : ' unread-item')} onClick={() => go(n)}>
                  <strong>{n.title}</strong>
                  <span className="small">{n.body}</span>
                  <span className="muted small">
                    {formatDate(n.createdAt)} {formatTime(n.createdAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
