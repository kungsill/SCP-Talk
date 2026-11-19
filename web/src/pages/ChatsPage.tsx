import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BellOff, Bot, Lock, MessagesSquare, Search, Sparkles, SquarePen, X } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, chat, errorMessage, type Conversation, type Member, type Message } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { listTime } from '../lib/chatview';
import { Avatar } from './Avatar';
import { ConversationView, preview } from './Conversation';
import { useOrg } from './Layout';
import { assistant, type AssistantInfo } from '../lib/assistant';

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

  const convs = new Map((list ?? []).map((c) => [c.id, c]));
  const shown = (list ?? []).filter((c) => !filter.trim() || c.name.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className={'chats' + (id || creating ? ' has-open' : '')}>
      <aside className="chat-list card">
        <div className="chat-list-top">
          <h1>แชต</h1>
          <Link className="btn ghost small" to="/bots" aria-label="บอตขององค์กร"><Bot size={19} aria-hidden />บอต</Link>
          <button type="button" className="icon-btn" onClick={() => setCreating(true)} aria-label="แชตใหม่" title="แชตใหม่">
            <SquarePen size={20} aria-hidden />
          </button>
        </div>
        <AssistantEntry />
        <form className="chat-list-head" onSubmit={searchMessages}>
          <label className="search">
            <Search size={17} aria-hidden />
            <input
              type="search"
              placeholder="ค้นหาแชต · Enter ค้นในข้อความ"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                if (!e.target.value) setResults(null);
              }}
              aria-label="ค้นหาแชต"
            />
          </label>
        </form>
        {error && <p className="error pad">{error}</p>}
        {results ? (
          <>
            <div className="list-note">
              <span>ข้อความที่ตรงกัน {results.length} รายการ</span>
              <button className="btn ghost small" onClick={() => setResults(null)}>
                <X size={14} aria-hidden /> ล้าง
              </button>
            </div>
            <ul>
              {results.map((m) => {
                const c = convs.get(m.conversationId);
                const name = c?.name ?? 'แชต';
                return (
                  <li key={m.id}>
                    <Link to={`/chats/${m.conversationId}#m-${m.seq}`} className="chat-item">
                      <Avatar name={name} group={c?.type === 'group'} userId={c?.peerId} fileId={c?.peerAvatarFileId} />
                      <span className="chat-item-main">
                        <span className="chat-item-top">
                          <strong>{name}</strong>
                          <span className="chat-time">{listTime(m.createdAt)}</span>
                        </span>
                        <span className="chat-preview">
                          {m.senderName}: {preview(m)}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <>
            {list === null && !error && <p className="muted pad">กำลังโหลด…</p>}
            {list && list.length === 0 && (
              <div className="empty-state">
                <MessagesSquare size={36} aria-hidden />
                <p>ยังไม่มีแชต</p>
                <button className="btn primary small" onClick={() => setCreating(true)}>
                  เริ่มคุยกับเพื่อนร่วมงาน
                </button>
              </div>
            )}
            <ul>
              {shown.map((c) => (
                <li key={c.id}>
                  <Link to={`/chats/${c.id}`} className={'chat-item' + (c.id === id ? ' active' : '') + (c.unread > 0 ? ' has-unread' : '')}>
                    <Avatar name={c.name} group={c.type === 'group'} userId={c.peerId} fileId={c.peerAvatarFileId} />
                    <span className="chat-item-main">
                      <span className="chat-item-top">
                        <strong>
                          {c.secret && <Lock size={13} aria-label="เข้ารหัส" className="inline-icon" />}
                          {c.name}
                          {c.bot && <span className="bot-badge">BOT</span>}
                          {c.muted && <BellOff size={13} aria-label="ปิดเสียง" className="inline-icon muted" />}
                        </strong>
                        {c.lastMessage && <span className="chat-time">{listTime(c.lastMessage.createdAt)}</span>}
                      </span>
                      <span className="chat-item-bottom">
                        <span className="chat-preview">
                          {c.type === 'group' && c.lastMessage && c.lastMessage.type !== 'system' && c.lastMessage.senderName && <>{c.lastMessage.senderName.split(' ')[0]}: </>}
                          {preview(c.lastMessage)}
                        </span>
                        {c.unread > 0 && <span className={'unread' + (c.muted ? ' muted-badge' : '')}>{c.unread > 99 ? '99+' : c.unread}</span>}
                      </span>
                    </span>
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
          <div className="card chat-empty">
            <span className="chat-empty-icon" aria-hidden>
              <MessagesSquare size={30} />
            </span>
            <h2>เลือกแชตเพื่อเริ่มคุย</h2>
            <p className="muted small">
              หรือ <button className="link-btn" onClick={() => setCreating(true)}>เริ่มคุยกับเพื่อนร่วมงาน</button> · หาเพื่อนร่วมงานได้ที่ <Link to="/contacts">รายชื่อ</Link>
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
      <div className="new-chat-head">
        <h2>แชตใหม่</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="ปิด">
          <X size={18} aria-hidden />
        </button>
      </div>
      <p className="muted small">เลือก 1 คนเพื่อแชตส่วนตัว หรือหลายคนเพื่อสร้างกลุ่ม</p>
      <label className="search">
        <Search size={17} aria-hidden />
        <input type="search" placeholder="ค้นหาชื่อหรืออีเมล" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาเพื่อนร่วมงาน" />
      </label>
      {picked.size > 0 && (
        <div className="picked">
          {members
            .filter((m) => picked.has(m.userId))
            .map((m) => (
              <button type="button" key={m.userId} className="picked-chip" onClick={() => toggle(m.userId)} aria-label={'เอา ' + m.displayName + ' ออก'}>
                <Avatar name={m.displayName} size="sm" userId={m.userId} fileId={m.avatarFileId} />
                {m.displayName.split(' ')[0]}
                <X size={13} aria-hidden />
              </button>
            ))}
        </div>
      )}
      <ul className="pick people-pick">
        {others.map((m) => (
          <li key={m.userId}>
            <label className={'person-row' + (picked.has(m.userId) ? ' on' : '')}>
              <Avatar name={m.displayName} userId={m.userId} fileId={m.avatarFileId} />
              <span className="grow person-text">
                <strong>{m.displayName}</strong>
                <span className="muted small">{m.title || m.departmentName || m.email}</span>
              </span>
              <input type="checkbox" checked={picked.has(m.userId)} onChange={() => toggle(m.userId)} />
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
          {picked.size > 1 ? `สร้างกลุ่ม (${picked.size} คน)` : 'เริ่มแชต'}
        </button>
      </div>
    </form>
  );
}

/** "Talk to น้องชมพู": opens (or creates) the member's private room with the assistant. */
function AssistantEntry() {
  const { org } = useOrg();
  const navigate = useNavigate();
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!org) return;
    let live = true;
    void assistant.info(org.id).then((i) => live && setInfo(i)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [org]);
  if (!org || !info?.enabled) return null;
  return (
    <button
      type="button"
      className="ai-entry"
      onClick={async () => {
        try {
          const id = info.conversationId ?? (await assistant.open(org.id)).conversationId;
          navigate('/chats/' + id);
        } catch (e) {
          setError(errorMessage(e));
        }
      }}
    >
      <span className="ai-avatar small" aria-hidden>
        <Sparkles size={18} />
      </span>
      <span className="grow">
        <strong>คุยกับ{info.name}</strong>
        <span className="muted small">{error || 'ผู้ช่วย AI · ถามระเบียบ IT แบบฟอร์ม ประกาศ'}</span>
      </span>
    </button>
  );
}
