import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, chat, errorMessage, type Conversation, type Member, type Message } from '../lib/api';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';
import { useOrg } from './Layout';

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

function preview(m: Message | null): string {
  if (!m) return '';
  if (m.recalled) return 'ข้อความถูกยกเลิก';
  if (m.body.startsWith('enc:v1:')) return '🔒 ข้อความเข้ารหัส';
  if (m.type === 'image') return '🖼️ รูปภาพ';
  if (m.type === 'file') return '📎 ' + (m.file?.name ?? 'ไฟล์');
  return m.body;
}

/** Chats: conversation list and the open conversation, updated in real time. */
export function ChatsPage() {
  const { id } = useParams();
  const [list, setList] = useState<Conversation[] | null>(null);
  const [filter, setFilter] = useState('');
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
        if (['message.new', 'message.recalled', 'conversation.updated', 'conversation.removed', 'conversation.read', 'hello'].includes(ev.type)) load();
      }),
    [load],
  );

  const shown = (list ?? []).filter((c) => !filter.trim() || c.name.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className={'chats' + (id || creating ? ' has-open' : '')}>
      <aside className="chat-list card">
        <div className="chat-list-head">
          <input placeholder="ค้นหาแชต" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="ค้นหาแชต" />
          <button className="btn primary small" onClick={() => setCreating(true)}>
            แชตใหม่
          </button>
        </div>
        {error && <p className="error">{error}</p>}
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
                    </strong>
                    {c.lastMessage && <span className="muted small">{formatTime(c.lastMessage.createdAt)}</span>}
                  </span>
                  <span className="muted small ellipsis">{preview(c.lastMessage)}</span>
                </span>
                {c.unread > 0 && <span className="unread">{c.unread > 99 ? '99+' : c.unread}</span>}
              </Link>
            </li>
          ))}
        </ul>
      </aside>
      <section className="chat-main">
        {creating ? (
          <NewChat onClose={() => setCreating(false)} onCreated={load} />
        ) : id ? (
          <ConversationView key={id} id={id} onChanged={load} />
        ) : (
          <div className="card empty">
            <p>เลือกแชตทางซ้าย หรือเริ่มแชตใหม่</p>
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

function ConversationView({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { user } = useSession();
  const { org } = useOrg();
  const navigate = useNavigate();
  const [conv, setConv] = useState<Conversation | null>(null);
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [more, setMore] = useState(true);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const bottom = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const merge = useCallback((incoming: Message[]) => {
    setMsgs((cur) => {
      const byId = new Map(cur.map((m) => [m.id, m]));
      for (const m of incoming) byId.set(m.id, m);
      return [...byId.values()].sort((a, b) => a.seq - b.seq);
    });
  }, []);

  useEffect(() => {
    chat.get(id).then(setConv).catch((e) => setError(errorMessage(e)));
    chat
      .messages(id)
      .then((m) => {
        merge(m);
        setMore(m.length >= 50);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [id, merge]);

  const lastSeq = msgs.length ? msgs[msgs.length - 1].seq : 0;
  // Mark as read and keep the newest message in view.
  useEffect(() => {
    if (!lastSeq) return;
    chat.read(id, lastSeq).then(onChanged).catch(() => undefined);
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [id, lastSeq, onChanged]);

  const lastSeqRef = useRef(0);
  lastSeqRef.current = lastSeq;
  useEffect(
    () =>
      subscribe((ev) => {
        const d = ev.data as { conversationId?: string } | null;
        if (ev.type === 'message.new' && d?.conversationId === id) merge([ev.data as Message]);
        else if (ev.type === 'message.recalled' && d?.conversationId === id) chat.messages(id).then(merge).catch(() => undefined);
        else if (ev.type === 'hello' && lastSeqRef.current)
          // Reconnected: fetch anything missed while offline.
          chat.messages(id, { after: lastSeqRef.current, limit: 200 }).then(merge).catch(() => undefined);
      }),
    [id, merge],
  );

  async function older() {
    if (!msgs.length) return;
    const page = await chat.messages(id, { before: msgs[0].seq });
    merge(page);
    setMore(page.length >= 50);
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    try {
      merge([await chat.send(id, { body, clientMsgId: uuid() })]);
      setText('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  async function attach(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    setSending(true);
    setError('');
    try {
      const info = await chat.upload(id, f);
      merge([await chat.send(id, { type: info.mime.startsWith('image/') ? 'image' : 'file', fileId: info.id, clientMsgId: uuid() })]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function startMeeting() {
    if (!conv) return;
    const orgId = conv.orgId ?? org?.id;
    if (!orgId) return;
    setError('');
    try {
      const people = (conv.members ?? []).map((m) => m.userId).filter((u) => u !== user?.id);
      const start = Date.now();
      const m = await api.createMeeting({ orgId, title: 'ประชุม: ' + conv.name, startAt: start, endAt: start + 60 * 60_000, participantIds: people });
      await chat.send(id, { body: `เริ่มประชุมแล้ว เข้าร่วมที่ ${location.origin}/meet/${m.id}`, clientMsgId: uuid() });
      navigate(`/meet/${m.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  let lastDay = '';
  return (
    <div className="conversation card">
      <header className="conv-head">
        <Link to="/chats" className="btn ghost small back">
          ←
        </Link>
        <div className="grow">
          <h2>{conv?.name ?? '…'}</h2>
          {conv && <span className="muted small">{conv.type === 'group' ? `${conv.memberCount} คน` : 'แชตส่วนตัว'}</span>}
        </div>
        {conv && !conv.secret && (
          <button className="btn small" onClick={startMeeting} title="สร้างห้องประชุมกับทุกคนในแชตนี้">
            📹 ประชุม
          </button>
        )}
      </header>
      <div className="messages" aria-live="polite">
        {more && msgs.length > 0 && (
          <button className="btn ghost small load-older" onClick={older}>
            โหลดข้อความก่อนหน้า
          </button>
        )}
        {msgs.map((m) => {
          const day = formatDate(m.createdAt);
          const sep = day !== lastDay;
          lastDay = day;
          return (
            <div key={m.id}>
              {sep && <div className="day-sep">{day}</div>}
              <MessageRow m={m} mine={m.senderId === user?.id} group={conv?.type === 'group'} />
            </div>
          );
        })}
        <div ref={bottom} />
      </div>
      {error && (
        <p className="error pad" role="alert">
          {error}
        </p>
      )}
      {conv?.secret ? (
        <p className="notice">🔒 แชตเข้ารหัส: กุญแจอยู่ในอุปกรณ์ของสมาชิก อ่านและส่งข้อความได้ในแอป SCP Talk เท่านั้น</p>
      ) : (
        <form className="composer" onSubmit={send}>
          <input ref={fileInput} type="file" hidden onChange={(e) => attach(e.target.files)} aria-label="แนบไฟล์" />
          <button type="button" className="btn ghost" onClick={() => fileInput.current?.click()} disabled={sending} title="แนบไฟล์หรือรูป">
            📎
          </button>
          <textarea
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            placeholder="พิมพ์ข้อความ… (Enter ส่ง, Shift+Enter ขึ้นบรรทัดใหม่)"
            aria-label="พิมพ์ข้อความ"
            maxLength={5000}
          />
          <button className="btn primary" disabled={sending || !text.trim()}>
            ส่ง
          </button>
        </form>
      )}
    </div>
  );
}

function MessageRow({ m, mine, group }: { m: Message; mine: boolean; group: boolean }) {
  if (m.type === 'system') return <div className="sys-msg">{m.body}</div>;
  return (
    <div className={'msg' + (mine ? ' mine' : '')} data-seq={m.seq}>
      {!mine && group && <div className="msg-sender">{m.senderName}</div>}
      <div className={'bubble' + (m.ding ? ' ding' : '')}>
        {m.forwardedFrom && <div className="muted small">ส่งต่อจาก {m.forwardedFrom}</div>}
        {m.recalled ? (
          <em className="muted">ข้อความถูกยกเลิก</em>
        ) : m.body.startsWith('enc:v1:') ? (
          <em className="muted">🔒 ข้อความเข้ารหัส เปิดอ่านในแอป</em>
        ) : m.type === 'image' && m.file ? (
          <ImageThumb id={m.file.id} name={m.file.name} />
        ) : m.type === 'file' && m.file ? (
          <FileLink id={m.file.id} name={m.file.name} size={m.file.size} />
        ) : (
          <Linkified text={m.body} />
        )}
        <span className="msg-time">
          {m.ding && 'DING · '}
          {formatTime(m.createdAt)}
        </span>
      </div>
    </div>
  );
}

/** Plain text with http(s) links made clickable; never rendered as HTML. */
function Linkified({ text }: { text: string }) {
  const parts = useMemo(() => text.split(/(https?:\/\/[^\s<>"']+)/g), [text]);
  return (
    <span className="msg-text">
      {parts.map((p, i) =>
        /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer">
            {p}
          </a>
        ) : (
          p
        ),
      )}
    </span>
  );
}

function useBlobUrl(id: string) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let u = '';
    chat
      .fileBlob(id)
      .then((b) => setUrl((u = URL.createObjectURL(b))))
      .catch(() => setUrl(''));
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [id]);
  return url;
}

function ImageThumb({ id, name }: { id: string; name: string }) {
  const url = useBlobUrl(id);
  return url ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      <img src={url} alt={name} className="msg-img" />
    </a>
  ) : (
    <span className="muted small">กำลังโหลดรูป…</span>
  );
}

function FileLink({ id, name, size }: { id: string; name: string; size: number }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const url = URL.createObjectURL(await chat.fileBlob(id));
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className="file-link" onClick={download} disabled={busy}>
      📎 {name} <span className="muted small">({Math.max(1, Math.round(size / 1024))} KB)</span>
    </button>
  );
}
