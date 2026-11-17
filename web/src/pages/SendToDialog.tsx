import { useEffect, useMemo, useState } from 'react';
import { Forward, Search, X } from 'lucide-react';
import { api, chat, errorMessage, type Conversation, type Member } from '../lib/api';
import { forwardTargets, type ForwardTarget } from '../lib/chatfun';
import { Avatar } from './Avatar';

interface Props {
  title: string;
  /** One line saying what is being sent. */
  what: string;
  /** The send button's verb. */
  action?: string;
  /** The caller's chats; loaded here when not given. */
  conversations?: Conversation[];
  orgId: string | null;
  me: string;
  /** Sends to these conversation ids. */
  onSend: (conversationIds: string[]) => Promise<unknown>;
  onClose: () => void;
  onError: (e: string) => void;
}

/** Pick up to 20 chats or people (a chat is opened for people without one), then send. */
export function SendToDialog({ title, what, action = 'ส่ง', conversations, orgId, me, onSend, onClose, onError }: Props) {
  const [loaded, setLoaded] = useState<Conversation[]>([]);
  const [people, setPeople] = useState<Member[]>([]);
  const [picked, setPicked] = useState<Map<string, ForwardTarget>>(new Map());
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  useEffect(() => {
    if (!conversations) chat.list().then(setLoaded).catch(() => setLoaded([]));
  }, [conversations]);
  useEffect(() => {
    if (orgId) api.members(orgId).then(setPeople).catch(() => setPeople([]));
  }, [orgId]);
  const convs = conversations ?? loaded;
  const targets = useMemo(() => forwardTargets(convs, people, me, query), [convs, people, me, query]);
  function toggle(t: ForwardTarget) {
    setPicked((s) => {
      const n = new Map(s);
      if (n.has(t.key)) n.delete(t.key);
      else if (n.size < 20) n.set(t.key, t);
      return n;
    });
  }
  async function go() {
    setBusy(true);
    try {
      // People without a chat yet get one first; then everything goes in one request.
      const ids = await Promise.all([...picked.values()].map((t) => (t.kind === 'conv' ? t.id : chat.openDirect(t.id).then((c) => c.id))));
      await onSend(ids);
      setDone(ids.length);
      setTimeout(onClose, 900);
    } catch (e) {
      onError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card send-to" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="ปิด">
            ✕
          </button>
        </header>
        <p className="forward-preview muted small">{what}</p>
        <label className="search">
          <Search size={16} aria-hidden />
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ค้นหาแชต ชื่อคน หรือหน่วยงาน" aria-label="ค้นหาผู้รับ" />
        </label>
        {picked.size > 0 && (
          <div className="forward-chips">
            {[...picked.values()].map((t) => (
              <button key={t.key} type="button" className="chip" onClick={() => toggle(t)} aria-label={'เอา ' + t.name + ' ออก'}>
                {t.name} <X size={12} aria-hidden />
              </button>
            ))}
          </div>
        )}
        <ul className="pick forward-list">
          {targets.slice(0, 200).map((t) => (
            <li key={t.key}>
              <label className="check">
                <input type="checkbox" checked={picked.has(t.key)} onChange={() => toggle(t)} disabled={!picked.has(t.key) && picked.size >= 20} />
                <Avatar name={t.name} size="sm" group={t.kind === 'conv' && t.sub.startsWith('กลุ่ม')} userId={t.kind === 'person' ? t.id : undefined} />
                <span className="grow">
                  {t.name}
                  {t.sub && <span className="muted small"> · {t.sub}</span>}
                </span>
              </label>
            </li>
          ))}
          {targets.length === 0 && <li className="muted small pad">ไม่พบ</li>}
        </ul>
        <div className="actions">
          <span className="muted small grow" role="status">
            {done ? `${action}แล้ว ${done} แห่ง` : 'เลือกได้สูงสุด 20'}
          </span>
          <button className="btn primary" disabled={busy || picked.size === 0} onClick={go}>
            <Forward size={16} aria-hidden /> {action} ({picked.size})
          </button>
        </div>
      </div>
    </div>
  );
}
