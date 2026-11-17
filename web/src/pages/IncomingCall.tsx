import { useCallback, useEffect, useState } from 'react';
import { Phone, PhoneOff, Video } from 'lucide-react';
import { useNavigate } from 'react-router';
import { calls, type Call } from '../lib/api';
import { startTone } from '../lib/calls';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { Avatar } from './Avatar';

const RING_GIVE_UP = 45_000; // in case the "ended" event never arrives

/** A call ringing for me, on whatever page I am: รับสาย or ปฏิเสธ. */
export function IncomingCall() {
  const { user } = useSession();
  const navigate = useNavigate();
  const [ringing, setRinging] = useState<Call[]>([]);
  const me = user?.id;

  const load = useCallback(() => {
    calls
      .active()
      .then(setRinging)
      .catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  useEffect(
    () =>
      subscribe((ev) => {
        if (ev.type === 'hello') load();
        if (ev.type === 'call.ringing') {
          const c = ev.data as Call;
          setRinging((r) => [...r.filter((x) => x.id !== c.id), c]);
        }
        if (ev.type === 'call.updated') {
          const c = ev.data as Call;
          const mine = c.members.find((m) => m.userId === me);
          if (c.status === 'ended' || mine?.state !== 'ringing') setRinging((r) => r.filter((x) => x.id !== c.id));
        }
      }),
    [load, me],
  );

  const c = ringing[0];
  const callId = c?.id;
  useEffect(() => (callId ? startTone('ring') : undefined), [callId]);
  useEffect(() => {
    if (!c) return;
    const left = Math.max(0, c.createdAt + RING_GIVE_UP - Date.now());
    const t = window.setTimeout(() => setRinging((r) => r.filter((x) => x.id !== c.id)), left);
    return () => window.clearTimeout(t);
  }, [c]);

  if (!c) return null;
  const drop = () => setRinging((r) => r.filter((x) => x.id !== c.id));

  return (
    <div className="dialog-backdrop call-backdrop">
      <div className="incoming-call" role="dialog" aria-label="สายเรียกเข้า" aria-modal="true">
        <div className="incoming-pulse">
          <Avatar name={c.callerName} />
        </div>
        <div className="incoming-kind">
          {c.kind === 'video' ? <Video size={15} aria-hidden /> : <Phone size={15} aria-hidden />}
          {c.kind === 'video' ? 'วิดีโอคอลเข้า' : 'สายเรียกเข้า'}
          {c.isGroup && c.conversationName && ` · ${c.conversationName}`}
        </div>
        <h2>{c.callerName}</h2>
        <div className="incoming-actions">
          <span className="call-action">
            <button
              className="call-btn hangup"
              aria-label="ปฏิเสธ"
              onClick={() => {
                drop();
                void calls.decline(c.id).catch(() => undefined);
              }}
            >
              <PhoneOff size={26} aria-hidden />
            </button>
            ปฏิเสธ
          </span>
          <span className="call-action">
            <button
              className="call-btn accept"
              aria-label="รับสาย"
              onClick={() => {
                drop();
                navigate(`/call/${c.id}?answer=1`);
              }}
            >
              {c.kind === 'video' ? <Video size={26} aria-hidden /> : <Phone size={26} aria-hidden />}
            </button>
            รับสาย
          </span>
        </div>
      </div>
    </div>
  );
}
