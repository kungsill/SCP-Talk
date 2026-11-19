import { useCallback, useEffect, useState } from 'react';
import { CheckCheck, Megaphone } from 'lucide-react';
import { useNavigate } from 'react-router';
import { announcementPending, announcements, type Announcement } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { formatDate, formatTime } from '../lib/time';
import { AnnouncementFiles, AnnouncementLinks, LinkedText } from './AnnouncementParts';

/**
 * Pops up the oldest announcement still waiting for this person: read it
 * (ปิด) or acknowledge it (รับทราบ) and the next one follows.
 */
export function AnnouncementPopup({ orgId }: { orgId: string }) {
  const navigate = useNavigate();
  const [queue, setQueue] = useState<Announcement[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    announcements
      .list(orgId)
      .then((l) => setQueue(l.filter(announcementPending).sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.createdAt - b.createdAt)))
      .catch(() => undefined);
  }, [orgId]);
  useEffect(load, [load]);
  useEffect(() => subscribe((ev) => (ev.type === 'notification.new' || ev.type === 'hello') && load()), [load]);

  const a = queue[0];
  if (!a) return null;

  async function done(ack: boolean) {
    setBusy(true);
    try {
      await (ack ? announcements.ack(a.id) : announcements.read(a.id));
      setQueue((q) => q.slice(1));
    } catch {
      load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop">
      <div className="dialog card ann-pop" role="dialog" aria-label="ประกาศ" aria-modal="true">
        <div className="ann-pop-head">
          <span className="ann-icon" aria-hidden>
            <Megaphone size={22} />
          </span>
          <div>
            <div className="ann-kicker">
              ประกาศ · {a.authorName} · {formatDate(a.createdAt)} {formatTime(a.createdAt)}
            </div>
            <h2>{a.title}</h2>
          </div>
        </div>
        {a.body && <LinkedText className="pre ann-body" text={a.body} />}
        <AnnouncementFiles files={a.files} />
        <AnnouncementLinks links={a.links} />
        {queue.length > 1 && <p className="muted small">ยังมีประกาศอีก {queue.length - 1} รายการ</p>}
        <div className="actions">
          <button
            className="btn ghost"
            onClick={() => {
              void done(false);
              navigate('/announcements');
            }}
            disabled={busy}
          >
            ดูประกาศทั้งหมด
          </button>
          {a.requireAck ? (
            <button className="btn primary" onClick={() => done(true)} disabled={busy}>
              <CheckCheck size={16} aria-hidden />
              รับทราบ
            </button>
          ) : (
            <button className="btn primary" onClick={() => done(false)} disabled={busy}>
              ปิด
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
