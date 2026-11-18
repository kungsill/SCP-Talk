import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { BellRing, Check, ChevronLeft, FileText, Forward, Info, Lock, MoreHorizontal, Paperclip, Pencil, Phone, PhoneIncoming, PhoneMissed, Pin, Presentation, Reply, SendHorizontal, Smile, SmilePlus, Sticker, Video, X } from 'lucide-react';
import { api, calls, chat, errorMessage, fun, type Call, type Conversation, type ConversationMember, type Member, type Message } from '../lib/api';
import { callRecord } from '../lib/calls';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';
import { avatarColor, dayLabel, messageRuns } from '../lib/chatview';
import { Avatar } from './Avatar';
import { useOrg } from './Layout';
import { TaskForm } from './TasksPage';
import { saveBlob } from '../lib/download';
import { insertEmoji, myReaction, reactionChips, type StickerCatalog } from '../lib/chatfun';
import { SendToDialog } from './SendToDialog';
import { EmojiPicker, ReactionBar, ReactionChips, StickerPicker, StickerView, useStickers } from './ChatPickers';

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
const RECALL_WINDOW = 24 * 60 * 60_000; // server default SCP_RECALL_WINDOW

export function preview(m: Message | null): string {
  if (!m) return '';
  if (m.recalled) return 'ข้อความถูกยกเลิก';
  if (m.body.startsWith('enc:v1:')) return '🔒 ข้อความเข้ารหัส';
  if (callRecord(m)) return '📞 ' + m.body;
  if (m.type === 'image') return '🖼️ รูปภาพ';
  if (m.type === 'file') return '📎 ' + (m.file?.name ?? 'ไฟล์');
  if (m.type === 'sticker') return 'ส่งสติกเกอร์';
  return m.body;
}

type Overlay =
  | { kind: 'none' }
  | { kind: 'forward'; msg: Message }
  | { kind: 'reads'; msg: Message }
  | { kind: 'ding'; msg: Message }
  | { kind: 'task'; msg: Message }
  | { kind: 'info' };

export function ConversationView({ id, conversations, onChanged }: { id: string; conversations: Conversation[]; onChanged: () => void }) {
  const { user } = useSession();
  const { org } = useOrg();
  const navigate = useNavigate();
  const [conv, setConv] = useState<Conversation | null>(null);
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [more, setMore] = useState(true);
  const [pins, setPins] = useState<Message[]>([]);
  const [showPins, setShowPins] = useState(false);
  const [dings, setDings] = useState<Message[]>([]);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [overlay, setOverlay] = useState<Overlay>({ kind: 'none' });
  const [error, setError] = useState('');
  const bottom = useRef<HTMLDivElement>(null);

  const merge = useCallback((incoming: Message[]) => {
    setMsgs((cur) => {
      const byId = new Map(cur.map((m) => [m.id, m]));
      for (const m of incoming) byId.set(m.id, m);
      return [...byId.values()].sort((a, b) => a.seq - b.seq);
    });
  }, []);

  const loadConv = useCallback(() => chat.get(id).then(setConv).catch((e) => setError(errorMessage(e))), [id]);
  const loadPins = useCallback(() => chat.pins(id).then(setPins).catch(() => undefined), [id]);
  const loadDings = useCallback(() => chat.pendingDings(id).then(setDings).catch(() => undefined), [id]);

  useEffect(() => {
    void loadConv();
    void loadPins();
    void loadDings();
    chat
      .messages(id)
      .then((m) => {
        merge(m);
        setMore(m.length >= 50);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [id, merge, loadConv, loadPins, loadDings]);

  const lastSeq = msgs.length ? msgs[msgs.length - 1].seq : 0;
  useEffect(() => {
    if (!lastSeq) return;
    chat.read(id, lastSeq).then(onChanged).catch(() => undefined);
    const target = location.hash.startsWith('#m-') ? document.getElementById(location.hash.slice(1)) : null;
    (target ?? bottom.current)?.scrollIntoView({ block: target ? 'center' : 'end' });
  }, [id, lastSeq, onChanged]);

  const lastSeqRef = useRef(0);
  lastSeqRef.current = lastSeq;
  useEffect(
    () =>
      subscribe((ev) => {
        const d = ev.data as { conversationId?: string } | null;
        if (d?.conversationId !== id && ev.type !== 'hello') return;
        switch (ev.type) {
          case 'message.new':
            merge([ev.data as Message]);
            if ((ev.data as Message).ding) void loadDings();
            break;
          case 'message.updated':
            merge([ev.data as Message]);
            break;
          case 'message.recalled':
            chat.messages(id).then(merge).catch(() => undefined);
            void loadPins();
            break;
          case 'conversation.pins':
            void loadPins();
            break;
          case 'conversation.updated':
            void loadConv();
            break;
          case 'hello':
            if (lastSeqRef.current) chat.messages(id, { after: lastSeqRef.current, limit: 200 }).then(merge).catch(() => undefined);
            void loadDings();
            break;
        }
      }),
    [id, merge, loadPins, loadDings, loadConv],
  );

  async function older() {
    if (!msgs.length) return;
    const page = await chat.messages(id, { before: msgs[0].seq });
    merge(page);
    setMore(page.length >= 50);
  }

  async function run(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function startCall(kind: 'audio' | 'video') {
    try {
      const r = await calls.start(id, kind);
      navigate(`/call/${r.call.id}`, { state: r });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // A call going on in this chat that I am not in (declined, or joined late).
  const [liveCall, setLiveCall] = useState<Call | null>(null);
  useEffect(
    () =>
      subscribe((ev) => {
        if (ev.type !== 'call.updated' && ev.type !== 'call.ringing') return;
        const c = ev.data as Call;
        if (c.conversationId !== id) return;
        const mine = c.members.find((m) => m.userId === user?.id)?.state;
        setLiveCall(c.status !== 'ended' && mine !== 'joined' && mine !== 'ringing' ? c : null);
      }),
    [id, user?.id],
  );

  async function startMeeting() {
    if (!conv) return;
    const orgId = conv.orgId ?? org?.id;
    if (!orgId) return;
    await run(async () => {
      const people = (conv.members ?? []).map((m) => m.userId).filter((u) => u !== user?.id);
      const start = Date.now();
      const m = await api.createMeeting({ orgId, title: 'ประชุม: ' + conv.name, startAt: start, endAt: start + 60 * 60_000, participantIds: people });
      await chat.send(id, { body: `เริ่มประชุมแล้ว เข้าร่วมที่ ${location.origin}/meet/${m.id}`, clientMsgId: uuid() });
      navigate(`/meet/${m.id}`);
    });
  }

  const byId = useMemo(() => new Map(msgs.map((m) => [m.id, m])), [msgs]);
  const photos = useMemo(() => new Map((conv?.members ?? []).flatMap((m) => (m.avatarFileId ? [[m.userId, m.avatarFileId] as const] : []))), [conv?.members]);
  const pinned = useMemo(() => new Set(pins.map((p) => p.id)), [pins]);
  const names = useMemo(() => new Map((conv?.members ?? []).map((m) => [m.userId, m.displayName])), [conv?.members]);
  const stickers = useStickers(conv?.orgId ?? org?.id ?? null);
  const isGroup = conv?.type === 'group';
  const runs = useMemo(() => messageRuns(msgs), [msgs]);
  let lastDay = '';

  return (
    <div className="conversation card">
      <header className="conv-head">
        <Link to="/chats" className="icon-btn back" aria-label="กลับไปรายการแชต">
          <ChevronLeft size={22} aria-hidden />
        </Link>
        {conv && <Avatar name={conv.name} group={isGroup} userId={conv.peerId} fileId={conv.peerAvatarFileId} />}
        <div className="grow conv-title">
          <h2>
            {conv?.secret && <Lock size={14} aria-label="เข้ารหัส" className="inline-icon" />}
            {conv?.name ?? '…'}
          </h2>
          {conv && <span className="muted small">{isGroup ? `สมาชิก ${conv.memberCount} คน` : 'แชตส่วนตัว'}</span>}
        </div>
        {conv && !conv.secret && (
          <>
            <button className="icon-btn" onClick={() => startCall('audio')} aria-label="โทรเสียง" title="โทรเสียง">
              <Phone size={20} aria-hidden />
            </button>
            <button className="icon-btn" onClick={() => startCall('video')} aria-label="วิดีโอคอล" title="วิดีโอคอล">
              <Video size={21} aria-hidden />
            </button>
            <button className="btn small conv-meet" onClick={startMeeting} title="สร้างห้องประชุมกับทุกคนในแชตนี้" aria-label="ประชุม">
              <Presentation size={17} aria-hidden />
              <span className="conv-meet-label">ประชุม</span>
            </button>
          </>
        )}
        {conv && (
          <button className="icon-btn" onClick={() => setOverlay({ kind: 'info' })} aria-label="ข้อมูลแชต" title="ข้อมูลแชต">
            <Info size={20} aria-hidden />
          </button>
        )}
      </header>

      {liveCall && (
        <div className="live-call-bar">
          <PhoneIncoming size={16} aria-hidden />
          <span className="grow">มีการโทรอยู่ในแชตนี้</span>
          <button className="btn primary small" onClick={() => startCall(liveCall.kind)}>
            เข้าร่วม
          </button>
        </div>
      )}

      {pins.length > 0 && (
        <div className="pins-bar">
          <button className="pins-toggle" onClick={() => setShowPins((v) => !v)}>
            <Pin size={14} aria-hidden className="pin-icon" />
            <span className="ellipsis">
              <strong>ปักหมุด {pins.length}</strong> · {preview(pins[0])}
            </span>
          </button>
          {showPins && (
            <ul>
              {pins.map((p) => (
                <li key={p.id}>
                  <a href={`#m-${p.seq}`} onClick={() => setShowPins(false)}>
                    <strong>{p.senderName}</strong>: {preview(p)}
                  </a>
                  <button className="btn ghost small" onClick={() => run(() => chat.pin(id, p.id, false).then(loadPins))}>
                    เลิกปักหมุด
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {dings.length > 0 && (
        <div className="ding-bar" role="alert">
          {dings.map((d) => (
            <div key={d.id} className="ding-item">
              <BellRing size={18} aria-hidden className="ding-icon" />
              <span className="grow ding-text">
                <span className="small">DING จาก {d.senderName}</span>
                <span className="ding-body">{preview(d)}</span>
              </span>
              <button
                className="btn primary small"
                onClick={() =>
                  // Reads stop before an unacknowledged DING; acknowledging lets them advance.
                  run(() => chat.ackDing(d.id).then(() => Promise.all([loadDings(), lastSeq && chat.read(id, lastSeq).then(onChanged)])))
                }
              >
                รับทราบ
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="messages" aria-live="polite">
        {more && msgs.length > 0 && (
          <button className="btn ghost small load-older" onClick={older}>
            โหลดข้อความก่อนหน้า
          </button>
        )}
        {msgs.map((m, i) => {
          const day = dayLabel(m.createdAt);
          const sep = day !== lastDay;
          lastDay = day;
          const mine = m.senderId === user?.id;
          return (
            <div key={m.id} id={`m-${m.seq}`} className={runs[i]?.first ? 'run-start' : undefined}>
              {sep && (
                <div className="day-sep">
                  <span>{day}</span>
                </div>
              )}
              <MessageRow
                m={m}
                first={runs[i]?.first ?? true}
                last={runs[i]?.last ?? true}
                mine={mine}
                group={isGroup}
                photo={m.senderId ? photos.get(m.senderId) : undefined}
                me={user?.id ?? ''}
                myName={user?.displayName ?? ''}
                quoted={m.replyTo ? byId.get(m.replyTo) ?? null : null}
                pinned={pinned.has(m.id)}
                secret={!!conv?.secret}
                stickers={stickers}
                nameOf={(u) => names.get(u) ?? 'สมาชิก'}
                onReact={(emoji) => run(() => chat.react(m.id, emoji).then((x) => x && merge([x])))}
                onReply={() => setReplyTo(m)}
                onForward={() => setOverlay({ kind: 'forward', msg: m })}
                onPin={() => run(() => chat.pin(id, m.id, !pinned.has(m.id)).then(loadPins))}
                onEdit={() => setEditing(m)}
                onRecall={() => {
                  if (window.confirm('ยกเลิกข้อความนี้สำหรับทุกคน?')) void run(() => chat.recall(m.id).then(() => chat.messages(id).then(merge)));
                }}
                onReads={() => setOverlay({ kind: 'reads', msg: m })}
                onDing={() => setOverlay({ kind: 'ding', msg: m })}
                onTask={() => setOverlay({ kind: 'task', msg: m })}
              />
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
        <p className="notice secret-notice">
          <Lock size={16} aria-hidden /> แชตเข้ารหัส: กุญแจอยู่ในอุปกรณ์ของสมาชิก อ่านและส่งข้อความได้ในแอป SCP Talk เท่านั้น
        </p>
      ) : conv ? (
        <Composer
          conv={conv}
          me={user?.id ?? ''}
          replyTo={replyTo}
          editing={editing}
          onCancel={() => {
            setReplyTo(null);
            setEditing(null);
          }}
          onSent={(m) => {
            merge([m]);
            setReplyTo(null);
            setEditing(null);
          }}
          onError={setError}
          stickers={stickers}
        />
      ) : null}

      {overlay.kind === 'forward' && <ForwardDialog msg={overlay.msg} conversations={conversations} orgId={conv?.orgId ?? org?.id ?? null} me={user?.id ?? ''} onClose={() => setOverlay({ kind: 'none' })} onError={setError} onDone={onChanged} />}
      {overlay.kind === 'reads' && <ReadsDialog msg={overlay.msg} onClose={() => setOverlay({ kind: 'none' })} />}
      {overlay.kind === 'ding' && <DingDialog msg={overlay.msg} onClose={() => setOverlay({ kind: 'none' })} />}
      {overlay.kind === 'task' && (conv?.orgId ?? org?.id) && (
        <Dialog title="สร้างงานจากข้อความ" onClose={() => setOverlay({ kind: 'none' })}>
          <TaskForm
            orgId={(conv?.orgId ?? org?.id)!}
            messageId={overlay.msg.id}
            initial={{ title: preview(overlay.msg).slice(0, 80) }}
            onCancel={() => setOverlay({ kind: 'none' })}
            onDone={(t) => {
              setOverlay({ kind: 'none' });
              void run(() =>
                chat.send(id, { body: `📋 สร้างงาน "${t.title}" มอบให้ ${t.assigneeName}${t.dueAt ? ' กำหนด ' + formatDate(t.dueAt) + ' ' + formatTime(t.dueAt) : ''}`, clientMsgId: uuid() }).then((m) => merge([m])),
              );
            }}
          />
        </Dialog>
      )}
      {overlay.kind === 'info' && conv && (
        <InfoPanel
          conv={conv}
          onClose={() => setOverlay({ kind: 'none' })}
          onChanged={() => {
            void loadConv();
            onChanged();
          }}
          onLeft={() => {
            onChanged();
            navigate('/chats');
          }}
        />
      )}
    </div>
  );
}

interface RowProps {
  m: Message;
  first: boolean;
  last: boolean;
  mine: boolean;
  group: boolean;
  /** The sender's profile picture id, if they have one. */
  photo?: string;
  me: string;
  myName: string;
  quoted: Message | null;
  pinned: boolean;
  secret: boolean;
  stickers: StickerCatalog | null;
  nameOf: (userId: string) => string;
  onReact: (emoji: string | null) => void;
  onReply: () => void;
  onForward: () => void;
  onPin: () => void;
  onEdit: () => void;
  onRecall: () => void;
  onReads: () => void;
  onDing: () => void;
  onTask: () => void;
}

function MessageRow(p: RowProps) {
  const { m, mine } = p;
  const [menu, setMenu] = useState(false);
  const [reacting, setReacting] = useState(false);
  const rec = callRecord(m);
  if (rec) {
    const missed = rec.outcome !== 'completed';
    return (
      <div className="sys-msg">
        <span className={'call-record' + (missed ? ' missed' : '')}>
          {missed ? <PhoneMissed size={14} aria-hidden /> : rec.kind === 'video' ? <Video size={14} aria-hidden /> : <Phone size={14} aria-hidden />}
          {p.group && <strong>{m.senderName}</strong>}
          {rec.text}
          <span className="call-record-time">{formatTime(m.createdAt)}</span>
        </span>
      </div>
    );
  }
  if (m.type === 'system')
    return (
      <div className="sys-msg">
        <span>{m.body}</span>
      </div>
    );
  const encrypted = m.body.startsWith('enc:v1:');
  const recent = Date.now() - m.createdAt < RECALL_WINDOW;
  const mentionsMe = m.mentions?.includes(p.me) || m.mentions?.includes('all');
  const act = (fn: () => void) => () => {
    setMenu(false);
    setReacting(false);
    fn();
  };
  const sticker = m.type === 'sticker' && !m.recalled;
  const mineReaction = myReaction(m.reactions, p.me);
  const chips = m.recalled ? [] : reactionChips(m.reactions, p.me, p.nameOf);
  return (
    <div className={'msg' + (mine ? ' mine' : '') + (p.first ? ' first' : '') + (p.last ? ' last' : '') + (!mine && p.group ? ' with-avatar' : '')} data-seq={m.seq}>
      {!mine && p.group && p.first && (
        <div className="msg-sender" style={{ '--c': avatarColor(m.senderName) } as React.CSSProperties}>
          {m.senderName}
        </div>
      )}
      <div className="msg-line">
        {!mine && p.group && (p.last ? <Avatar name={m.senderName} size="sm" userId={m.senderId ?? undefined} fileId={p.photo} /> : <span className="avatar-gap" aria-hidden />)}
        <div className={'bubble' + (m.ding ? ' ding' : '') + (mentionsMe && !mine ? ' mention' : '') + (m.type === 'image' && !m.recalled ? ' media' : '') + (sticker ? ' sticker-bubble' : '')}>
          {p.pinned && (
            <span className="pin-mark" title="ปักหมุดแล้ว">
              <Pin size={12} aria-hidden />
            </span>
          )}
          {m.ding && (
            <span className="ding-tag">
              <BellRing size={12} aria-hidden /> DING
            </span>
          )}
          {m.forwardedFrom && (
            <div className="forwarded">
              <Forward size={12} aria-hidden /> ส่งต่อจาก {m.forwardedFrom}
            </div>
          )}
          {m.replyTo && (
            <div className="quote">
              {p.quoted ? (
                <>
                  <strong>{p.quoted.senderName}</strong> {preview(p.quoted)}
                </>
              ) : (
                'ตอบกลับข้อความก่อนหน้า'
              )}
            </div>
          )}
          {m.recalled ? (
            <em className="muted">ข้อความถูกยกเลิก</em>
          ) : encrypted ? (
            <em className="muted">
              <Lock size={13} aria-hidden className="inline-icon" /> ข้อความเข้ารหัส เปิดอ่านในแอป
            </em>
          ) : m.type === 'image' && m.file ? (
            <ImageThumb id={m.file.id} name={m.file.name} />
          ) : m.type === 'file' && m.file ? (
            <FileLink id={m.file.id} name={m.file.name} size={m.file.size} />
          ) : sticker ? (
            <StickerView id={m.body} catalog={p.stickers} />
          ) : (
            <RichText text={m.body} myName={p.myName} />
          )}
          <span className="msg-time">
            {m.editedAt && 'แก้ไขแล้ว · '}
            {formatTime(m.createdAt)}
          </span>
        </div>
        {!m.recalled && (
          <div className="msg-menu">
            {!encrypted && (
              <button className="menu-btn quick" aria-label="ตอบด้วยอิโมจิ" title="ตอบด้วยอิโมจิ" aria-expanded={reacting} onClick={() => (setReacting((v) => !v), setMenu(false))}>
                <SmilePlus size={16} aria-hidden />
              </button>
            )}
            {!p.secret && (
              <button className="menu-btn quick" aria-label="ส่งต่อ" title="ส่งต่อ" onClick={act(p.onForward)}>
                <Forward size={16} aria-hidden />
              </button>
            )}
            <button className="menu-btn" aria-label="ตัวเลือกข้อความ" aria-expanded={menu} onClick={() => (setMenu((v) => !v), setReacting(false))}>
              <MoreHorizontal size={16} aria-hidden />
            </button>
            {reacting && (
              <div className="menu reaction-pop" onMouseLeave={() => setReacting(false)}>
                <ReactionBar current={mineReaction} onPick={(e) => act(() => p.onReact(e))()} />
              </div>
            )}
            {menu && (
              <div className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
                {!encrypted && <ReactionBar current={mineReaction} onPick={(e) => act(() => p.onReact(e))()} />}
                {!p.secret && (
                  <button role="menuitem" onClick={act(p.onReply)}>
                    ตอบกลับ
                  </button>
                )}
                {!p.secret && (
                  <button role="menuitem" onClick={act(p.onForward)}>
                    ส่งต่อ
                  </button>
                )}
                {!p.secret && (
                  <button role="menuitem" onClick={act(p.onTask)}>
                    สร้างงาน
                  </button>
                )}
                {!encrypted && m.type === 'text' && (
                  <button role="menuitem" onClick={act(() => void navigator.clipboard?.writeText(m.body))}>
                    คัดลอก
                  </button>
                )}
                <button role="menuitem" onClick={act(p.onPin)}>
                  {p.pinned ? 'เลิกปักหมุด' : 'ปักหมุด'}
                </button>
                {mine && m.type === 'text' && !encrypted && recent && (
                  <button role="menuitem" onClick={act(p.onEdit)}>
                    แก้ไข
                  </button>
                )}
                {mine && p.group && (
                  <button role="menuitem" onClick={act(p.onReads)}>
                    ใครอ่านแล้ว
                  </button>
                )}
                {mine && m.ding && (
                  <button role="menuitem" onClick={act(p.onDing)}>
                    สถานะ DING
                  </button>
                )}
                {mine && recent && (
                  <button role="menuitem" className="danger" onClick={act(p.onRecall)}>
                    ยกเลิกข้อความ
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
      <ReactionChips chips={chips} onToggle={(e, mine) => p.onReact(mine ? null : e)} />
    </div>
  );
}

/** Plain text with links and @mentions highlighted; never rendered as HTML. */
function RichText({ text, myName }: { text: string; myName: string }) {
  const parts = useMemo(() => text.split(/(https?:\/\/[^\s<>"']+|@\S+)/g), [text]);
  return (
    <span className="msg-text">
      {parts.map((part, i) =>
        /^https?:\/\//.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer">
            {part}
          </a>
        ) : part.startsWith('@') ? (
          <span key={i} className={'at' + (part === '@' + myName.split(' ')[0] || part === '@ทุกคน' ? ' me' : '')}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </span>
  );
}

interface ComposerProps {
  conv: Conversation;
  me: string;
  replyTo: Message | null;
  editing: Message | null;
  onCancel: () => void;
  onSent: (m: Message) => void;
  onError: (e: string) => void;
  stickers: StickerCatalog | null;
}

let gifSearchInfo: Promise<boolean> | null = null;
/** Whether the server has GIPHY search set up (asked once per page). */
function useGifSearch(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    gifSearchInfo ??= api.serverInfo().then((i) => !!i.gifSearch, () => ((gifSearchInfo = null), false));
    void gifSearchInfo.then((v) => live && setOn(v));
    return () => {
      live = false;
    };
  }, []);
  return on;
}

function Composer({ conv, me, replyTo, editing, onCancel, onSent, onError, stickers }: ComposerProps) {
  const [text, setText] = useState('');
  const [picker, setPicker] = useState<'none' | 'emoji' | 'sticker'>('none');
  const gifSearch = useGifSearch();
  const [ding, setDing] = useState(false);
  const [mentions, setMentions] = useState<Map<string, string>>(new Map()); // label -> userId
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const isGroup = conv.type === 'group';
  const canAll = isGroup && (conv.myRole === 'owner' || conv.myRole === 'admin');

  useEffect(() => {
    if (editing) setText(editing.body);
    if (editing || replyTo) box.current?.focus();
  }, [editing, replyTo]);

  // @mention suggestions for the word being typed.
  const at = /(^|\s)@([^\s@]*)$/.exec(text);
  const candidates: ConversationMember[] = useMemo(() => {
    if (!at || !isGroup) return [];
    const q = at[2].toLowerCase();
    const people = (conv.members ?? []).filter((m) => m.userId !== me && m.displayName.toLowerCase().includes(q));
    return canAll && 'ทุกคน'.includes(at[2]) ? [{ userId: 'all', displayName: 'ทุกคน', role: '' }, ...people] : people;
  }, [at, isGroup, conv.members, me, canAll]);

  function pick(m: ConversationMember) {
    const label = '@' + m.displayName.split(' ')[0];
    setText((t) => t.replace(/@([^\s@]*)$/, label + ' '));
    setMentions((cur) => new Map(cur).set(label, m.userId));
    box.current?.focus();
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      let m: Message;
      if (editing) {
        m = await chat.edit(editing.id, body);
      } else {
        const ids = [...mentions].filter(([label]) => body.includes(label)).map(([, uid]) => uid);
        m = await chat.sendFull(conv.id, { body, clientMsgId: uuid(), replyTo: replyTo?.id, ding: ding || undefined, mentions: ids.length ? ids : undefined });
      }
      onSent(m);
      setText('');
      setDing(false);
      setMentions(new Map());
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (candidates.length > 0) pick(candidates[0]);
      else void send();
    } else if (e.key === 'Escape') {
      onCancel();
      if (editing) setText('');
    }
  }

  function addEmoji(emoji: string) {
    const el = box.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = insertEmoji(text, start, end, emoji);
    setText(next.text);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function sendGif(id: string) {
    setPicker('none');
    setSending(true);
    try {
      onSent(await fun.sendGif(conv.id, id, uuid()));
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  async function sendSticker(id: string) {
    setPicker('none');
    setSending(true);
    try {
      onSent(await chat.send(conv.id, { type: 'sticker', body: id, clientMsgId: uuid() }));
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setSending(false);
    }
  }

  async function attach(files: FileList | File[] | null) {
    const f = files?.[0];
    if (!f) return;
    setSending(true);
    try {
      const info = await chat.upload(conv.id, f);
      onSent(await chat.send(conv.id, { type: info.mime.startsWith('image/') ? 'image' : 'file', fileId: info.id, clientMsgId: uuid() }));
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setSending(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  return (
    <div className="composer-wrap">
      {(replyTo || editing) && (
        <div className="composer-context">
          <span>
            {editing ? (
              <>
                <Pencil size={15} aria-hidden /> <strong>แก้ไขข้อความ</strong>
              </>
            ) : (
              <>
                <Reply size={15} aria-hidden /> ตอบกลับ <strong>{replyTo!.senderName}</strong>
                <span className="ellipsis composer-quote">{preview(replyTo)}</span>
              </>
            )}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label="ยกเลิก"
            onClick={() => {
              onCancel();
              if (editing) setText('');
            }}
          >
            <X size={16} aria-hidden />
          </button>
        </div>
      )}
      {candidates.length > 0 && (
        <ul className="mention-list" role="listbox" aria-label="เลือกคนที่จะกล่าวถึง">
          {candidates.slice(0, 8).map((c) => (
            <li key={c.userId}>
              <button type="button" onClick={() => pick(c)}>
                @{c.displayName}
              </button>
            </li>
          ))}
        </ul>
      )}
      {picker === 'emoji' && <EmojiPicker onPick={addEmoji} onClose={() => setPicker('none')} />}
      {picker === 'sticker' && (
        <StickerPicker
          catalog={stickers}
          gifSearch={gifSearch}
          onPick={(id) => void sendSticker(id)}
          onGif={(g) => void sendGif(g.id)}
          onDeviceGif={(f) => {
            setPicker('none');
            void attach([f]);
          }}
          onClose={() => setPicker('none')}
        />
      )}
      <form className="composer" onSubmit={send}>
        <input ref={fileInput} type="file" hidden onChange={(e) => attach(e.target.files)} aria-label="แนบไฟล์" />
        {!editing && (
          <button type="button" className="icon-btn" onClick={() => fileInput.current?.click()} disabled={sending} title="แนบไฟล์หรือรูป" aria-label="แนบไฟล์หรือรูป">
            <Paperclip size={20} aria-hidden />
          </button>
        )}
        {!editing && (
          <button type="button" data-picker-toggle className={'icon-btn' + (picker === 'sticker' ? ' on' : '')} onClick={() => setPicker((v) => (v === 'sticker' ? 'none' : 'sticker'))} disabled={sending} title="สติกเกอร์" aria-label="สติกเกอร์" aria-expanded={picker === 'sticker'}>
            <Sticker size={20} aria-hidden />
          </button>
        )}
        <textarea
          ref={box}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
          placeholder={isGroup ? 'พิมพ์ข้อความ… พิมพ์ @ เพื่อกล่าวถึง' : 'พิมพ์ข้อความ…'}
          aria-label="พิมพ์ข้อความ"
          maxLength={5000}
        />
        <button type="button" data-picker-toggle className={'icon-btn' + (picker === 'emoji' ? ' on' : '')} onClick={() => setPicker((v) => (v === 'emoji' ? 'none' : 'emoji'))} title="อิโมจิ" aria-label="อิโมจิ" aria-expanded={picker === 'emoji'}>
          <Smile size={20} aria-hidden />
        </button>
        {!editing && conv.retentionSeconds === 0 && (
          <label className={'ding-toggle' + (ding ? ' on' : '')} title="DING: ผู้รับต้องกดรับทราบ">
            <input type="checkbox" checked={ding} onChange={(e) => setDing(e.target.checked)} />
            <BellRing size={16} aria-hidden />
            <span>DING</span>
          </label>
        )}
        <button className="send-btn" disabled={sending || !text.trim()} aria-label={editing ? 'บันทึก' : 'ส่ง'} title={editing ? 'บันทึก' : 'ส่ง (Enter)'}>
          {editing ? <Check size={20} aria-hidden /> : <SendHorizontal size={20} aria-hidden />}
        </button>
      </form>
    </div>
  );
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="ปิด">
            ✕
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

function ForwardDialog({ msg, conversations, orgId, me, onClose, onError, onDone }: { msg: Message; conversations: Conversation[]; orgId: string | null; me: string; onClose: () => void; onError: (e: string) => void; onDone: () => void }) {
  return (
    <SendToDialog
      title="ส่งต่อข้อความ"
      action="ส่งต่อ"
      what={preview(msg)}
      conversations={conversations}
      orgId={orgId}
      me={me}
      onSend={(ids) => chat.forward(msg.id, ids).then(onDone)}
      onClose={onClose}
      onError={onError}
    />
  );
}

function ReadsDialog({ msg, onClose }: { msg: Message; onClose: () => void }) {
  const [rows, setRows] = useState<{ userId: string; displayName: string; read: boolean }[] | null>(null);
  useEffect(() => {
    chat.reads(msg.id).then(setRows).catch(() => setRows([]));
  }, [msg.id]);
  const read = rows?.filter((r) => r.read) ?? [];
  const unread = rows?.filter((r) => !r.read) ?? [];
  return (
    <Dialog title="ใครอ่านแล้ว" onClose={onClose}>
      {rows === null ? (
        <p className="muted">กำลังโหลด…</p>
      ) : (
        <div className="reads">
          <section>
            <h3>อ่านแล้ว ({read.length})</h3>
            <ul>{read.map((r) => <li key={r.userId}>{r.displayName}</li>)}</ul>
          </section>
          <section>
            <h3>ยังไม่อ่าน ({unread.length})</h3>
            <ul>{unread.map((r) => <li key={r.userId}>{r.displayName}</li>)}</ul>
          </section>
        </div>
      )}
    </Dialog>
  );
}

function DingDialog({ msg, onClose }: { msg: Message; onClose: () => void }) {
  const [rows, setRows] = useState<{ userId: string; displayName: string; ackedAt: number | null }[] | null>(null);
  useEffect(() => {
    chat.dingState(msg.id).then(setRows).catch(() => setRows([]));
  }, [msg.id]);
  return (
    <Dialog title="สถานะ DING" onClose={onClose}>
      {rows === null ? (
        <p className="muted">กำลังโหลด…</p>
      ) : (
        <ul className="people">
          {rows.map((r) => (
            <li key={r.userId}>
              {r.displayName} <span className={'chip small ' + (r.ackedAt ? 'accepted' : 'pending')}>{r.ackedAt ? 'รับทราบ ' + formatTime(r.ackedAt) : 'ยังไม่รับทราบ'}</span>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function InfoPanel({ conv, onClose, onChanged, onLeft }: { conv: Conversation; onClose: () => void; onChanged: () => void; onLeft: () => void }) {
  const { user } = useSession();
  const { org } = useOrg();
  const [name, setName] = useState(conv.name);
  const [orgMembers, setOrgMembers] = useState<Member[]>([]);
  const [adding, setAdding] = useState('');
  const [error, setError] = useState('');
  const isGroup = conv.type === 'group';
  const admin = conv.myRole === 'owner' || conv.myRole === 'admin';
  const inGroup = new Set((conv.members ?? []).map((m) => m.userId));

  useEffect(() => {
    if (isGroup && admin && (conv.orgId ?? org?.id)) api.members((conv.orgId ?? org?.id)!).then(setOrgMembers).catch(() => undefined);
  }, [isGroup, admin, conv.orgId, org]);

  async function run(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  const roleLabel: Record<string, string> = { owner: 'เจ้าของกลุ่ม', admin: 'ผู้ดูแล', member: '' };

  return (
    <Dialog title={isGroup ? 'ข้อมูลกลุ่ม' : 'ข้อมูลแชต'} onClose={onClose}>
      {isGroup && admin && (
        <form
          className="row-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => chat.rename(conv.id, name.trim()));
          }}
        >
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-label="ชื่อกลุ่ม" />
          <button className="btn small" disabled={!name.trim() || name === conv.name}>
            เปลี่ยนชื่อ
          </button>
        </form>
      )}
      <label className="check">
        <input type="checkbox" checked={conv.muted} onChange={(e) => run(() => chat.mute(conv.id, e.target.checked))} /> ปิดเสียงแจ้งเตือนแชตนี้
      </label>
      {isGroup && (
        <>
          <h3 className="section-title">สมาชิก ({conv.memberCount})</h3>
          <ul className="people">
            {(conv.members ?? []).map((m) => (
              <li key={m.userId}>
                <span className="grow">
                  {m.displayName}
                  {m.userId === user?.id && ' (คุณ)'} {roleLabel[m.role] && <span className="chip small">{roleLabel[m.role]}</span>}
                </span>
                {admin && m.userId !== user?.id && m.role !== 'owner' && (
                  <button className="btn ghost small" onClick={() => window.confirm(`นำ ${m.displayName} ออกจากกลุ่ม?`) && run(() => chat.removeMember(conv.id, m.userId))}>
                    นำออก
                  </button>
                )}
              </li>
            ))}
          </ul>
          {admin && (
            <div className="row-form">
              <select value={adding} onChange={(e) => setAdding(e.target.value)} aria-label="เพิ่มสมาชิก">
                <option value="">เพิ่มสมาชิก…</option>
                {orgMembers
                  .filter((m) => !inGroup.has(m.userId))
                  .map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName}
                    </option>
                  ))}
              </select>
              <button className="btn small" disabled={!adding} onClick={() => run(() => chat.addMembers(conv.id, [adding]).then(() => setAdding('')))}>
                เพิ่ม
              </button>
            </div>
          )}
          <button
            className="btn danger"
            onClick={async () => {
              if (!window.confirm('ออกจากกลุ่มนี้?')) return;
              try {
                await chat.removeMember(conv.id, user!.id);
                onLeft();
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            ออกจากกลุ่ม
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </Dialog>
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

const fileSize = (b: number) => (b >= 1024 * 1024 ? (b / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

function FileLink({ id, name, size }: { id: string; name: string; size: number }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      await saveBlob(await chat.fileBlob(id), name);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className="file-link" onClick={download} disabled={busy}>
      <span className="file-icon" aria-hidden>
        <FileText size={20} />
      </span>
      <span className="file-text">
        <span className="file-name">{name}</span>
        <span className="small file-size">{busy ? 'กำลังดาวน์โหลด…' : fileSize(size)}</span>
      </span>
    </button>
  );
}
