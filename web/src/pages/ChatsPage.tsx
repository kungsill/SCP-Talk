import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, chat, errorMessage, type Conversation, type Member, type Message } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';
import { ConversationView, preview } from './Conversation';
import { useOrg } from './Layout';

/** Chats: conversation list (with message search) and the open conversation. */
export function ChatsPage() {
  const { id } = useParams();
  const [list, setList] = useState<Conversation[] | null>(null);
  const [filter, setFilter] = useState('');
  const [results, setResults] = useState<Message[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    chat
      .list()
      .then(setList)
      .catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);
  useEffect(
    () =>
      subscribe((ev) => {
        if (['message.new', 'message.recalled', 'message.updated', 'conversation.updated', 'conversation.removed', 'conversation.read', 'hello'].includes(ev.type)) load();
      }),
    [load],
  );

  async function searchMessages(e: FormEvent) {
    e.preventDefault();
    const q = filter.trim();
    if (!q) return setResults(null);
    try {
      setResults(await chat.search(q));
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const names = new Map((list ?? []).map((c) => [c.id, c.name]));
  const shown = (list ?? []).filter((c) => !filter.trim() || c.name.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className={'chats' + (id || creating ? ' has-open' : '')}>
      <aside className="chat-list card">
        <form className="chat-list-head" onSubmit={searchMessages}>
          <input
            placeholder="ค้นหาแชต / Enter ค้นข้อความ"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              if (!e.target.value) setResults(null);
            }}
            aria-label="ค้นหาแชต"
          />
          <button type="button" className="btn primary small" onClick={() => setCreating(true)}>
            แชตใหม่
          </button>
        </form>
        {error && <p className="error pad">{error}</p>}
        {results ? (
          <>
            <div className="list-note">
              ผลค้นหาข้อความ {results.length} รายการ{' '}
              <button className="btn ghost small" onClick={() => setResults(null)}>
                ล้าง
              </button>
            </div>
            <ul>
              {results.map((m) => (
                <li key={m.id}>
                  <Link to={`/chats/${m.conversationId}#m-${m.seq}`} className="chat-item">
                    <span className="chat-item-main">
                      <span className="chat-item-top">
                        <strong>{names.get(m.conversationId) ?? 'แชต'}</strong>
                        <span className="muted small">{formatDate(m.createdAt)}</span>
                      </span>
                      <span className="small ellipsis">
                        {m.senderName}: {preview(m)}
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            {list === null && !error && <p className="muted pad">กำลังโหลด…</p>}
            {list && list.length === 0 && <p className="muted pad">ยังไม่มีแชต กด "แชตใหม่" เพื่อเริ่มคุยกับเพื่อนร่วมงาน</p>}
            <ul>
              {shown.map((c) => (
                <li key={c.id}>
                  <Link to={`/chats/${c.id}`} className={'chat-item' + (c.id === id ? ' active' : '')}>
                    <span className="avatar" aria-hidden>
                      {c.type === 'group' ? '👥' : c.name.slice(0, 1)}
                    </span>
                    <span className="chat-item-main">
                      <span className="chat-item-top">
                        <strong>
                          {c.secret && '🔒 '}
                          {c.name}
                          {c.muted && ' 🔕'}
                        </strong>
                        {c.lastMessage && <span className="muted small">{formatTime(c.lastMessage.createdAt)}</span>}
                      </span>
                      <span className="muted small ellipsis">{preview(c.lastMessage)}</span>
                    </span>
                    {c.unread > 0 && <span className={'unread' + (c.muted ? ' muted-badge' : '')}>{c.unread > 99 ? '99+' : c.unread}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </aside>
      <section className="chat-main">
        {creating ? (
          <NewChat onClose={() => setCreating(false)} onCreated={load} />
        ) : id ? (
          <ConversationView key={id} id={id} conversations={list ?? []} onChanged={load} />
        ) : (
          <div className="card empty">
            <p>เลือกแชตทางซ้าย หรือเริ่มแชตใหม่</p>
            <p className="muted small">
              หาเพื่อนร่วมงานได้ที่ <Link to="/contacts">รายชื่อ</Link>
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

function NewChat({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const { org } = useOrg();
  const { user } = useSession();
  const navigate = useNavigate();
  const [members, setMembers] = useState<Member[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [name, setName] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (org) api.members(org.id).then(setMembers).catch((e) => setError(errorMessage(e)));
  }, [org]);

  const others = members.filter((m) => m.userId !== user?.id && (!q.trim() || (m.displayName + m.email).toLowerCase().includes(q.trim().toLowerCase())));
  const toggle = (uid: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(uid)) n.delete(uid);
      else n.add(uid);
      return n;
    });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!org || picked.size === 0) return;
    setBusy(true);
    setError('');
    try {
      const ids = [...picked];
      const c = ids.length === 1 && !name.trim() ? await chat.openDirect(ids[0]) : await chat.createGroup(org.id, name.trim() || 'กลุ่มใหม่', ids);
      onCreated();
      onClose();
      navigate(`/chats/${c.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form className="card form new-chat" onSubmit={submit}>
      <h2>แชตใหม่</h2>
      <p className="muted small">เลือก 1 คนเพื่อแชตส่วนตัว หรือหลายคนพร้อมตั้งชื่อเพื่อสร้างกลุ่ม</p>
      <input placeholder="ค้นหาชื่อหรืออีเมล" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาเพื่อนร่วมงาน" />
      <ul className="pick">
        {others.map((m) => (
          <li key={m.userId}>
            <label className="check">
              <input type="checkbox" checked={picked.has(m.userId)} onChange={() => toggle(m.userId)} />
              <span>
                {m.displayName} <span className="muted small">{m.title || m.email}</span>
              </span>
            </label>
          </li>
        ))}
        {others.length === 0 && <li className="muted small">ไม่พบเพื่อนร่วมงาน ชวนเข้าองค์กรได้ที่เมนู "องค์กร"</li>}
      </ul>
      {picked.size > 1 && (
        <label>
          ชื่อกลุ่ม
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="เช่น ทีมพยาบาลวอร์ด 3" />
        </label>
      )}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          ยกเลิก
        </button>
        <button className="btn primary" disabled={busy || picked.size === 0}>
          {picked.size > 1 ? 'สร้างกลุ่ม' : 'เริ่มแชต'}
        </button>
      </div>
    </form>
  );
}
