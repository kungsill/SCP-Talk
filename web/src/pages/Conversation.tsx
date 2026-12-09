import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { BarChart3, BellRing, Camera, Check, ChevronDown, ChevronLeft, Forward, Image as ImageIcon, Info, Lock, Megaphone, MessageCircle, MoreVertical, NotebookText, Search, MoreHorizontal, Paperclip, Pencil, Phone, PhoneIncoming, PhoneMissed, Plus, Presentation, Reply, SendHorizontal, Smile, SmilePlus, Sticker, Video, X } from 'lucide-react';
import { api, calls, chat, errorMessage, fun, uploadWithProgress, type Call, type Conversation, type ConversationMember, type Member, type Message } from '../lib/api';
import { callRecord } from '../lib/calls';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';
import { FileCard } from './FileCard';
import { FileReaderView } from './FileReaderView';
import { readKind } from '../lib/fileread';
import { firstLink, LinkPreview } from './LinkPreview';
import { isMedia, photoSets, PhotoGrid, PhotoViewer, usePhoto } from './PhotoViewer';
import { avatarColor, dayLabel, messageRuns } from '../lib/chatview';
import { Avatar } from './Avatar';
import { useOrg } from './Layout';
import { assistant, modeNames, roomModes, type AssistantInfo, type AssistantMode } from '../lib/assistant';
import { AssistantTools } from './AssistantTools';
import { TaskForm } from './TasksPage';
import { saveBlob } from '../lib/download';
import { insertEmoji, myReaction, reactionChips, type StickerCatalog } from '../lib/chatfun';
import { SendToDialog } from './SendToDialog';
import { ChatBoard, type BoardTab } from './ChatBoard';
import { AudioMessage, isVoice, PollCard, PollCreate, TypingLine, VideoMessage, VoiceRecorder, useTyping, useTypingSender } from './ChatExtras';
import { ChatLookDialog } from './ChatLook';
import { useChatLook, usePresence } from '../lib/chatlook';
import { presenceParts, quietLabel } from '../lib/quiet';
import type { Presence, ServerInfo } from '../lib/api';
import { PhotoEditor } from './PhotoEditor';
import { MAX_STAGED, releaseStaged, stageFiles, UploadPreview, videoThumbnail, type Staged } from './UploadPreview';
import { EmojiPicker, ReactionBar, ReactionChips, StickerPicker, StickerView, useStickers } from './ChatPickers';
import { BotChatFooter, BotFlexCard, BotMessageActions } from './BotChat';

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
  const [board, setBoard] = useState<BoardTab | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [makingPoll, setMakingPoll] = useState(false);
  const [announcing, setAnnouncing] = useState(false);
  const [lookOpen, setLookOpen] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<File[] | null>(null);
  const typingNames = useTyping(id);
  const look = useChatLook(id);
  const [profile, setProfile] = useState<{ userId: string; name: string; fileId?: string | null } | null>(null);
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

  // Where I had read up to when this chat opened: the "unread" line goes there.
  // Taken from the chat itself before anything is marked read.
  const [readFrom, setReadFrom] = useState<{ id: string; seq: number } | null>(null);
  const [captured, setCaptured] = useState('');
  useEffect(() => {
    if (!conv || conv.id !== id || captured === id) return;
    setReadFrom(conv.unread > 0 ? { id, seq: conv.lastReadSeq } : null);
    setCaptured(id);
  }, [conv, id, captured]);
  const scrolled = useRef('');

  const lastSeq = msgs.length ? msgs[msgs.length - 1].seq : 0;
  useEffect(() => {
    if (!lastSeq || captured !== id) return;
    chat.read(id, lastSeq).then(onChanged).catch(() => undefined);
    const target = location.hash.startsWith('#m-') ? document.getElementById(location.hash.slice(1)) : null;
    // First time in: jump to the first unread message; afterwards follow new ones.
    const unread = scrolled.current !== id ? document.getElementById('unread-line') : null;
    scrolled.current = id;
    if (target) target.scrollIntoView({ block: 'center' });
    else if (unread) unread.scrollIntoView({ block: 'start' });
    else bottom.current?.scrollIntoView({ block: 'end' });
  }, [id, lastSeq, onChanged, captured]);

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
          case 'conversation.read': {
            const r = ev.data as { userId: string; seq: number };
            setConv((c) =>
              c?.members ? { ...c, members: c.members.map((m) => (m.userId === r.userId ? { ...m, lastReadSeq: Math.max(m.lastReadSeq ?? 0, r.seq) } : m)) } : c,
            );
            break;
          }
          case 'hello':
            if (lastSeqRef.current) chat.messages(id, { after: lastSeqRef.current, limit: 200 }).then(merge).catch(() => undefined);
            void loadDings();
            break;
        }
      }),
    [id, merge, loadPins, loadDings, loadConv],
  );

  function jumpTo(seq: number) {
    const el = document.getElementById('m-' + seq);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('flash');
      window.setTimeout(() => el.classList.remove('flash'), 1600);
    } else setError('ข้อความนี้อยู่ไกลขึ้นไป เลื่อนขึ้นเพื่อโหลดข้อความก่อนหน้า แล้วลองอีกครั้ง');
  }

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
  const presence = usePresence(conv ? (isGroup ? (conv.members ?? []).map((m) => m.userId) : conv.peerId ? [conv.peerId] : []) : []);
  const onDuty = Object.values(presence).filter((p) => p.status === 'on_duty').length;
  const peer = conv?.peerId ? presence[conv.peerId] : undefined;
  const runs = useMemo(() => messageRuns(msgs), [msgs]);
  // Pictures sent together show as one grid; the viewer swipes through all pictures and videos.
  const { sets: photoSetsById, inSet } = useMemo(() => photoSets(msgs), [msgs]);
  const pictures = useMemo(() => msgs.filter(isMedia), [msgs]);
  // How far everyone else has read, for "อ่านแล้ว" beside my messages.
  const othersRead = useMemo(() => (conv?.members ?? []).filter((m) => m.userId !== user?.id).map((m) => m.lastReadSeq ?? 0), [conv?.members, user?.id]);
  const unreadAt = readFrom?.id === id ? msgs.find((m) => m.seq > readFrom.seq && m.senderId !== user?.id && m.type !== 'system')?.id : undefined;
  let lastDay = '';

  return (
    <div className={'conversation card' + (look.dark ? ' chat-dark' : ' chat-light')}>
      <header className="conv-head">
        <Link to="/chats" className="icon-btn back" aria-label="กลับไปรายการแชต">
          <ChevronLeft size={22} aria-hidden />
        </Link>
        {conv &&
          (!isGroup && conv.peerId && !conv.bot ? (
            <button type="button" className="avatar-btn" aria-label={`โปรไฟล์ของ ${conv.name}`} onClick={() => setProfile({ userId: conv.peerId!, name: conv.name, fileId: conv.peerAvatarFileId })}>
              <Avatar name={conv.name} userId={conv.peerId} fileId={conv.peerAvatarFileId} />
            </button>
          ) : (
            <Avatar name={conv.name} group={isGroup} userId={conv.peerId} fileId={conv.peerAvatarFileId} />
          ))}
        <div className="grow conv-title">
          <h2>
            {conv?.secret && <Lock size={14} aria-label="เข้ารหัส" className="inline-icon" />}
            {conv?.name ?? '…'}
            {conv?.bot && <span className="bot-badge">BOT</span>}
            {conv?.assistant && <span className="bot-badge ai">AI</span>}
          </h2>
          {conv && (
            <span className="muted small">
              {conv.assistant ? (
                'ผู้ช่วย AI · ตอบจากคลังความรู้ตามสิทธิ์ของคุณ พร้อมแหล่งข้อมูล'
              ) : conv.bot ? (conv.bot.enabled ? 'บอตขององค์กร · ตอบด้วยเมนูและคำสั่ง' : 'บอตหยุดให้บริการ') : isGroup ? (
                <>
                  สมาชิก {conv.memberCount} คน{onDuty > 0 && <span className="duty-count"> · 🟢 ปฏิบัติงาน {onDuty} คน</span>}
                </>
              ) : peer ? (
                <PresenceText p={peer} />
              ) : (
                'แชตส่วนตัว'
              )}
            </span>
          )}
        </div>
        {conv?.assistant && org && <AssistantModeSelect orgId={org.id} />}
        {conv?.assistant && org && <AssistantTools orgId={org.id} />}
        {conv && !conv.secret && !conv.bot && !conv.assistant && (
          <>
            <button className="icon-btn" onClick={() => startCall('audio')} aria-label="โทรเสียง" title="โทรเสียง">
              <Phone size={20} aria-hidden />
            </button>
            <button className="icon-btn hide-phone" onClick={() => startCall('video')} aria-label="วิดีโอคอล" title="วิดีโอคอล">
              <Video size={21} aria-hidden />
            </button>
            <button className="btn small conv-meet hide-phone" onClick={startMeeting} title="สร้างห้องประชุมกับทุกคนในแชตนี้" aria-label="ประชุม">
              <Presentation size={17} aria-hidden />
              <span className="conv-meet-label">ประชุม</span>
            </button>
          </>
        )}
        {conv && !conv.bot && (
          <>
            <button className="icon-btn hide-phone" onClick={() => setBoard('search')} aria-label="ค้นหาในแชต" title="ค้นหาในแชต">
              <Search size={20} aria-hidden />
            </button>
            <button className="icon-btn hide-phone" onClick={() => setBoard('notes')} aria-label="โน้ตและอัลบั้ม" title="โน้ตและอัลบั้ม">
              <NotebookText size={20} aria-hidden />
            </button>
            <span className="conv-menu-wrap">
              <button className="icon-btn" onClick={() => setMenuOpen(!menuOpen)} aria-label="เมนูแชต" title="เมนูแชต" aria-expanded={menuOpen}>
                <MoreVertical size={20} aria-hidden />
              </button>
              {menuOpen && (
                <div className="conv-menu" role="menu" onClick={() => setMenuOpen(false)}>
                  {/* On phones the header keeps only call and this menu. */}
                  <button role="menuitem" className="phone-only" onClick={() => setBoard('search')}>
                    ค้นหาในแชต
                  </button>
                  {!conv.secret && (
                    <>
                      <button role="menuitem" className="phone-only" onClick={() => void startCall('video')}>
                        วิดีโอคอล
                      </button>
                      <button role="menuitem" className="phone-only" onClick={() => void startMeeting()}>
                        ประชุม
                      </button>
                    </>
                  )}
                  <hr className="phone-only" />
                  <button role="menuitem" onClick={() => void run(async () => (await chat.mute(id, !conv.muted), await loadConv()))}>
                    {conv.muted ? 'เปิดแจ้งเตือน' : 'ปิดแจ้งเตือน'}
                  </button>
                  {isGroup && (
                    <button role="menuitem" onClick={() => setOverlay({ kind: 'info' })}>
                      เชิญ / สมาชิก
                    </button>
                  )}
                  <hr />
                  {(
                    [
                      ['albums', 'อัลบั้ม'],
                      ['image', 'รูป & วิดีโอ'],
                      ['file', 'ไฟล์'],
                      ['link', 'ลิงก์'],
                      ['notes', 'โน้ต'],
                    ] as const
                  ).map(([t, label]) => (
                    <button key={t} role="menuitem" onClick={() => setBoard(t)}>
                      {label}
                    </button>
                  ))}
                  <button role="menuitem" onClick={() => setMakingPoll(true)}>
                    โหวต
                  </button>
                  <button role="menuitem" onClick={() => setLookOpen(true)}>
                    ตั้งค่าพื้นหลังแชต
                  </button>
                  <hr />
                  {!conv.secret && (
                    <button role="menuitem" onClick={() => void run(async () => saveBlob(await chat.exportChat(id), `แชต-${conv.name}.txt`))}>
                      บันทึกแชต
                    </button>
                  )}
                  <button role="menuitem" onClick={() => setOverlay({ kind: 'info' })}>
                    <Info size={14} aria-hidden /> {isGroup ? 'ข้อมูลกลุ่ม / ออกจากกลุ่ม' : 'ข้อมูลแชต'}
                  </button>
                </div>
              )}
            </span>
          </>
        )}
      </header>
      {board && conv && (
        <ChatBoard
          conv={conv}
          tab={board}
          onTab={setBoard}
          onClose={() => setBoard(null)}
          onJump={jumpTo}
        />
      )}
      {viewing && (
        <PhotoViewer
          items={pictures}
          start={viewing}
          onClose={() => setViewing(null)}
          onForward={conv?.secret ? undefined : (msg) => (setViewing(null), setOverlay({ kind: 'forward', msg }))}
          onSendEdited={conv && !conv.secret && !conv.bot ? (f) => (setViewing(null), setIncoming([f])) : undefined}
        />
      )}
      {announcing && conv && (
        <AnnounceDialog
          onClose={() => setAnnouncing(false)}
          onSend={async (body) => {
            const m = await chat.send(id, { body, clientMsgId: uuid() });
            merge([m]);
            await chat.pin(id, m.id, true);
            await loadPins();
            setAnnouncing(false);
          }}
        />
      )}
      {makingPoll && conv && <PollCreate convId={conv.id} onClose={() => setMakingPoll(false)} onError={setError} />}
      {lookOpen && conv && <ChatLookDialog convId={conv.id} prefs={look.prefs} onClose={() => setLookOpen(false)} />}
      {profile && (
        <ProfileCard
          person={profile}
          presence={presence[profile.userId]}
          me={user?.id ?? ''}
          onClose={() => setProfile(null)}
          onCall={async (kind) => {
            const target = !isGroup && conv?.peerId === profile.userId ? id : (await chat.openDirect(profile.userId)).id;
            const r = await calls.start(target, kind);
            navigate(`/call/${r.call.id}`, { state: r });
          }}
          onChat={async () => {
            const c = await chat.openDirect(profile.userId);
            setProfile(null);
            navigate('/chats/' + c.id);
          }}
        />
      )}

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
        <div className={'chat-ann' + (showPins ? ' open' : '')}>
          <button className="chat-ann-head" onClick={() => setShowPins((v) => !v)} aria-expanded={showPins} aria-label="ประกาศในแชต">
            <Megaphone size={18} aria-hidden className="chat-ann-icon" />
            <span className="chat-ann-text">{preview(pins[0])}</span>
            {pins.length > 1 && <span className="chat-ann-count">{pins.length}</span>}
            <ChevronDown size={18} aria-hidden className="chat-ann-chevron" />
          </button>
          {showPins && (
            <ul className="chat-ann-list">
              {pins.map((p) => (
                <li key={p.id}>
                  <div className="chat-ann-meta">
                    <strong>{p.senderName}</strong> · {formatDate(p.createdAt)} {formatTime(p.createdAt)}
                  </div>
                  <p className="chat-ann-body">{preview(p)}</p>
                  <div className="chat-ann-actions">
                    <button
                      className="btn ghost small"
                      onClick={() => {
                        setShowPins(false);
                        jumpTo(p.seq);
                      }}
                    >
                      ไปที่ข้อความ
                    </button>
                    <button className="btn ghost small danger-text" onClick={() => run(() => chat.pin(id, p.id, false).then(loadPins))}>
                      ยกเลิกประกาศ
                    </button>
                  </div>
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
                <span className="small">ข้อความด่วนจาก {d.senderName}</span>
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

      <div className="messages" aria-live="polite" style={{ background: look.background }}>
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
          if (inSet.has(m.id)) return <div key={m.id} id={`m-${m.seq}`} className="photo-anchor" />;
          const album = photoSetsById.get(m.id);
          const tailSeq = album ? album[album.length - 1].seq : m.seq;
          return (
            <div key={m.id} id={`m-${m.seq}`} className={runs[i]?.first ? 'run-start' : undefined}>
              {sep && (
                <div className="day-sep">
                  <span>{day}</span>
                </div>
              )}
              {m.id === unreadAt && (
                <div className="unread-line" id="unread-line">
                  <span>ข้อความที่ยังไม่อ่าน</span>
                </div>
              )}
              {conv?.bot && !mine && !m.recalled && m.type === 'text' ? (
                <BotFlexCard m={m} bot={conv.bot} />
              ) : (
                <>
                  <MessageRow
                    m={m}
                    first={runs[i]?.first ?? true}
                    last={runs[i]?.last ?? true}
                    mine={mine}
                    group={isGroup}
                    readCount={mine ? othersRead.filter((s) => s >= tailSeq).length : 0}
                    album={album}
                    onOpenPhoto={setViewing}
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
                      const all = album ?? [m];
                      if (window.confirm(all.length > 1 ? `ยกเลิกรูปทั้ง ${all.length} รูปสำหรับทุกคน?` : 'ยกเลิกข้อความนี้สำหรับทุกคน?'))
                        void run(() => Promise.all(all.map((x) => chat.recall(x.id))).then(() => chat.messages(id).then(merge)));
                    }}
                    onReads={() => setOverlay({ kind: 'reads', msg: m })}
                    onDing={() => setOverlay({ kind: 'ding', msg: m })}
                    onTask={() => setOverlay({ kind: 'task', msg: m })}
                    onProfile={() => m.senderId && setProfile({ userId: m.senderId, name: m.senderName, fileId: photos.get(m.senderId) })}
                  />
                  {!m.recalled && !!m.botActions?.length && <BotMessageActions actions={m.botActions} />}
                </>
              )}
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

      <TypingLine names={typingNames} />
      {conv?.secret ? (
        <p className="notice secret-notice">
          <Lock size={16} aria-hidden /> แชตเข้ารหัส: กุญแจอยู่ในอุปกรณ์ของสมาชิก อ่านและส่งข้อความได้ในแอป SCP Talk เท่านั้น
        </p>
      ) : conv?.bot ? (
        <BotChatFooter bot={conv.bot} conversationId={id} onMessages={merge} onChanged={onChanged} />
      ) : conv ? (
        <>
          {peer?.quiet && (
            <p className="notice quiet-notice" role="status">
              {peer.quiet === 'dnd' ? '⛔' : '📅'} {conv.name} {quietLabel[peer.quiet]}
              {peer.quietUntil ? ` ถึง ${formatTime(peer.quietUntil)}` : ''} · ข้อความจะส่งถึง แต่ผู้รับจะไม่ได้รับการแจ้งเตือน (รวมถึงข้อความด่วนและสายโทร)
            </p>
          )}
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
            onPoll={() => setMakingPoll(true)}
            onAnnounce={() => setAnnouncing(true)}
            incoming={incoming}
            onIncomingTaken={() => setIncoming(null)}
          />
        </>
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
  /** How many others have read this (my messages only). */
  readCount: number;
  /** Pictures sent together, shown as one grid (this row is the first). */
  album?: Message[];
  onOpenPhoto: (msgId: string) => void;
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
  onProfile: () => void;
}

function MessageRow(p: RowProps) {
  const { m, mine } = p;
  const [menu, setMenu] = useState(false);
  const [reacting, setReacting] = useState(false);
  const press = useLongPress(() => (setMenu(true), setReacting(false)));
  const swipe = useSwipeReply(p.secret || m.recalled || m.type === 'system' ? null : p.onReply);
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
    <div className={'msg' + (mine ? ' mine' : '') + (p.first ? ' first' : '') + (p.last ? ' last' : '') + (!mine && p.group ? ' with-avatar' : '')} data-seq={m.seq} {...swipe.handlers}>
      {swipe.dx > 0 && (
        <span className={'swipe-reply' + (swipe.dx >= SWIPE_REPLY ? ' ready' : '')} aria-hidden>
          <Reply size={18} />
        </span>
      )}
      <div className="msg-line" style={swipe.dx ? { transform: `translateX(${-swipe.dx}px)`, transition: "none" } : undefined}>
        {!mine &&
          p.group &&
          (p.first ? (
            <button type="button" className="avatar-btn" aria-label={`โปรไฟล์ของ ${m.senderName}`} onClick={p.onProfile}>
              <Avatar name={m.senderName} size="sm" userId={m.senderId ?? undefined} fileId={p.photo} />
            </button>
          ) : (
            <span className="avatar-gap" aria-hidden />
          ))}
        <div className="msg-col">
        {!mine && p.group && p.first && (
          <div className="msg-sender" style={{ '--c': avatarColor(m.senderName) } as React.CSSProperties}>
            {m.senderName}
          </div>
        )}
        <div className="msg-body">
        <div
          className={'bubble' + (m.ding ? ' ding' : '') + (mentionsMe && !mine ? ' mention' : '') + ((m.type === 'image' || (m.type === 'file' && m.file?.mime.startsWith('video/') && !isVoice(m.file))) && !m.recalled ? ' media' : '') + (sticker ? ' sticker-bubble' : '')}
          {...(m.recalled ? {} : press)}
        >
          {p.pinned && (
            <span className="pin-mark" title="เป็นประกาศของแชตนี้">
              <Megaphone size={12} aria-hidden />
            </span>
          )}
          {m.ding && (
            <span className="ding-tag">
              <BellRing size={12} aria-hidden /> ด่วน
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
          ) : p.album ? (
            <PhotoGrid items={p.album} onOpen={p.onOpenPhoto} />
          ) : m.type === 'image' && m.file ? (
            <ImageThumb id={m.file.id} name={m.file.name} onOpen={() => p.onOpenPhoto(m.id)} />
          ) : m.type === 'file' && m.file && isVoice(m.file) ? (
            <AudioMessage id={m.file.id} name={m.file.name} mime={m.file.mime} />
          ) : m.type === 'file' && m.file && m.file.mime.startsWith('video/') ? (
            <VideoMessage id={m.file.id} name={m.file.name} size={m.file.size} mime={m.file.mime} thumbId={m.file.thumbId} onOpen={() => p.onOpenPhoto(m.id)} />
          ) : m.type === 'file' && m.file ? (
            <FileLink id={m.file.id} name={m.file.name} size={m.file.size} mime={m.file.mime} />
          ) : m.pollId ? (
            <PollCard pollId={m.pollId} />
          ) : sticker ? (
            <StickerView id={m.body} catalog={p.stickers} />
          ) : (
            <>
              <RichText text={m.body} myName={p.myName} />
              {!p.secret && firstLink(m.body) && <LinkPreview url={firstLink(m.body)!} />}
            </>
          )}
        </div>
        <span className="msg-side">
          {mine && p.readCount > 0 && !m.recalled &&
            (p.group ? (
              <button type="button" className="read-mark" onClick={p.onReads} title="ดูว่าใครอ่านแล้ว">
                อ่านแล้ว {p.readCount}
              </button>
            ) : (
              <span className="read-mark">อ่านแล้ว</span>
            ))}
          {m.editedAt && <span>แก้ไขแล้ว</span>}
          <span className="msg-time">{formatTime((p.album ? p.album[p.album.length - 1] : m).createdAt)}</span>
        </span>
        {(menu || reacting) && <div className="menu-backdrop" onClick={() => (setMenu(false), setReacting(false))} aria-hidden />}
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
                  {p.pinned ? 'ยกเลิกประกาศ' : 'ตั้งเป็นประกาศ'}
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
                    สถานะข้อความด่วน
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
      </div>
    </div>
  );
}

const SWIPE_REPLY = 64;

/** Swipe a message to the left (touch) to reply to it, like LINE. */
function useSwipeReply(onReply: (() => void) | null) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number; on: boolean; dx: number } | null>(null);
  const reset = () => {
    start.current = null;
    setDx(0);
  };
  if (!onReply) return { dx: 0, handlers: {} };
  return {
    dx,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        if (e.pointerType === 'touch') start.current = { x: e.clientX, y: e.clientY, on: false, dx: 0 };
      },
      onPointerMove: (e: React.PointerEvent) => {
        const s = start.current;
        if (!s) return;
        const left = s.x - e.clientX;
        if (!s.on) {
          if (Math.abs(e.clientY - s.y) > 12) return reset(); // scrolling up or down
          if (left < 12) return;
          s.on = true;
        }
        // Kept in the ref too: a quick flick ends before the screen catches up.
        s.dx = Math.max(0, Math.min(left, SWIPE_REPLY + 16));
        setDx(s.dx);
      },
      onPointerUp: () => {
        if (start.current?.on && start.current.dx >= SWIPE_REPLY) {
          navigator.vibrate?.(10);
          onReply();
        }
        reset();
      },
      onPointerCancel: reset,
    },
  };
}

/** Long press on a bubble (phones) opens the message menu, like LINE. */
function useLongPress(onLong: () => void) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      start.current = { x: e.clientX, y: e.clientY };
      clear();
      timer.current = window.setTimeout(() => {
        timer.current = null;
        navigator.vibrate?.(15);
        onLong();
      }, 450);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onContextMenu: (e: React.MouseEvent) => {
      // Phones fire this on long press too; keep the browser's own menu off.
      if (matchMedia('(hover: none)').matches) e.preventDefault();
    },
  };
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
  onPoll?: () => void;
  onAnnounce?: () => void;
  /** Files from elsewhere in the chat (an edited picture from the viewer) to check and send. */
  incoming?: File[] | null;
  onIncomingTaken?: () => void;
}

let serverInfoOnce: Promise<ServerInfo | null> | null = null;
function serverInfo(): Promise<ServerInfo | null> {
  serverInfoOnce ??= api.serverInfo().catch(() => ((serverInfoOnce = null), null));
  return serverInfoOnce;
}

/** The server's upload limit in bytes (0 while unknown). */
function useMaxUpload(): number {
  const [max, setMax] = useState(0);
  useEffect(() => {
    let live = true;
    void serverInfo().then((i) => live && setMax(i?.maxUploadBytes ?? 0));
    return () => {
      live = false;
    };
  }, []);
  return max;
}

let gifSearchInfo: Promise<boolean> | null = null;
/** Whether the server has GIPHY search set up (asked once per page). */
function useGifSearch(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    gifSearchInfo ??= serverInfo().then((i) => !!i?.gifSearch);
    void gifSearchInfo.then((v) => live && setOn(v));
    return () => {
      live = false;
    };
  }, []);
  return on;
}

function Composer({ conv, me, replyTo, editing, onCancel, onSent, onError, stickers, onPoll, onAnnounce, incoming, onIncomingTaken }: ComposerProps) {
  const [text, setText] = useState('');
  const [picker, setPicker] = useState<'none' | 'emoji' | 'sticker'>('none');
  const gifSearch = useGifSearch();
  const [ding, setDing] = useState(false);
  const [mentions, setMentions] = useState<Map<string, string>>(new Map()); // label -> userId
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const [plus, setPlus] = useState(false);
  const [recording, setRecording] = useState(false);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ index: number; part: number } | null>(null);
  const maxBytes = useMaxUpload();
  const stagedRef = useRef<Staged[]>([]);
  stagedRef.current = staged;
  useEffect(() => () => releaseStaged(stagedRef.current), []);
  useEffect(() => {
    if (!plus) return;
    const close = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest('.plus-panel, .plus-btn')) setPlus(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [plus]);
  const sendTyping = useTypingSender(conv.id);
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

  /** Pictures, videos and files wait in "check before sending". */
  function stage(files: FileList | File[] | null) {
    if (files?.length) {
      const room = MAX_STAGED - staged.length;
      const list = Array.from(files);
      if (list.length > room) onError(`ส่งได้ครั้งละไม่เกิน ${MAX_STAGED} รายการ ใส่ให้ ${Math.max(room, 0)} รายการแรก ที่เหลือส่งรอบถัดไป หรือใช้อัลบั้ม (ครั้งละ 100 รูป)`);
      const add = stageFiles(list.slice(0, Math.max(room, 0)));
      setStaged((cur) => [...cur, ...add]);
      setPlus(false);
      setPicker('none');
    }
    for (const el of [fileInput.current, imageInput.current, cameraInput.current]) if (el) el.value = '';
  }

  useEffect(() => {
    if (!incoming?.length) return;
    stage(incoming);
    onIncomingTaken?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- stage reads the latest staged list
  }, [incoming]);

  /** The edited picture takes the place of the one picked. */
  function restage(key: string, file: File) {
    setStaged((cur) =>
      cur.map((x) => {
        if (x.key !== key) return x;
        releaseStaged([x]);
        return { ...x, file, url: URL.createObjectURL(file) };
      }),
    );
    setEditKey(null);
  }

  function unstage(key: string) {
    setStaged((cur) => {
      releaseStaged(cur.filter((x) => x.key === key));
      return cur.filter((x) => x.key !== key);
    });
  }

  async function sendStaged() {
    const items = staged;
    let sent = 0;
    setSending(true);
    try {
      for (const [i, item] of items.entries()) {
        setProgress({ index: i, part: 0 });
        const info = await uploadWithProgress(conv.id, item.file, (part) => setProgress({ index: i, part }));
        if (item.kind === 'video') {
          // A still of the clip, so everyone sees what it is before playing it.
          const still = await videoThumbnail(item.file);
          if (still) await chat.upload(conv.id, still).then((t) => chat.setThumb(info.id, t.id)).catch(() => undefined);
        }
        onSent(await chat.send(conv.id, { type: info.mime.startsWith('image/') ? 'image' : 'file', fileId: info.id, clientMsgId: uuid() }));
        sent++;
      }
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      releaseStaged(items.slice(0, sent));
      setStaged((cur) => cur.filter((x) => !items.slice(0, sent).includes(x)));
      setProgress(null);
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
      for (const el of [fileInput.current, imageInput.current, cameraInput.current]) if (el) el.value = '';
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
      {staged.length > 0 && (
        <UploadPreview
          items={staged}
          maxBytes={maxBytes}
          progress={progress}
          onRemove={unstage}
          onEdit={setEditKey}
          onCancel={() => (releaseStaged(staged), setStaged([]))}
          onSend={() => void sendStaged()}
        />
      )}
      {editKey && staged.find((x) => x.key === editKey) && (
        <PhotoEditor
          source={staged.find((x) => x.key === editKey)!.file}
          name={staged.find((x) => x.key === editKey)!.file.name}
          actions={[{ label: 'เสร็จ', icon: <Check size={18} aria-hidden />, primary: true, run: (f) => restage(editKey, f) }]}
          onCancel={() => setEditKey(null)}
        />
      )}
      {plus && !editing && staged.length === 0 && (
        <div className="plus-panel" role="menu" aria-label="ส่งอย่างอื่น">
          <button type="button" role="menuitem" onClick={() => (setPlus(false), fileInput.current?.click())}>
            <span className="plus-icon c-file"><Paperclip size={22} aria-hidden /></span>
            ไฟล์
          </button>
          <button type="button" role="menuitem" onClick={() => (setPlus(false), imageInput.current?.click())}>
            <span className="plus-icon c-photo"><ImageIcon size={22} aria-hidden /></span>
            รูป/วิดีโอ
          </button>
          <button type="button" role="menuitem" onClick={() => (setPlus(false), cameraInput.current?.click())}>
            <span className="plus-icon c-camera"><Camera size={22} aria-hidden /></span>
            กล้อง
          </button>
          <button type="button" role="menuitem" onClick={() => (setPlus(false), setPicker('emoji'))}>
            <span className="plus-icon c-emoji"><Smile size={22} aria-hidden /></span>
            อิโมจิ
          </button>
          {conv.retentionSeconds === 0 && (
            <button type="button" role="menuitemcheckbox" aria-checked={ding} onClick={() => (setPlus(false), setDing((v) => !v))}>
              <span className={'plus-icon c-ding' + (ding ? ' on' : '')}><BellRing size={22} aria-hidden /></span>
              {ding ? 'ยกเลิกข้อความด่วน' : 'ข้อความด่วน'}
            </button>
          )}
          {onAnnounce && (
            <button type="button" role="menuitem" onClick={() => (setPlus(false), onAnnounce())}>
              <span className="plus-icon c-ann"><Megaphone size={22} aria-hidden /></span>
              ประกาศ
            </button>
          )}
          {onPoll && (
            <button type="button" role="menuitem" onClick={() => (setPlus(false), onPoll())}>
              <span className="plus-icon c-poll"><BarChart3 size={22} aria-hidden /></span>
              โหวต
            </button>
          )}
        </div>
      )}
      {ding && !editing && (
        <div className="composer-context ding-on phone-only">
          <span>
            <BellRing size={15} aria-hidden /> <strong>ข้อความด่วน</strong> ผู้รับต้องกดรับทราบ
          </span>
          <button type="button" className="icon-btn" aria-label="ยกเลิกข้อความด่วน" onClick={() => setDing(false)}>
            <X size={16} aria-hidden />
          </button>
        </div>
      )}
      <form className={'composer' + (text.trim() ? ' typing' : '') + (recording ? ' recording' : '')} onSubmit={send}>
        <input ref={fileInput} type="file" multiple hidden onChange={(e) => stage(e.target.files)} aria-label="แนบไฟล์" />
        <input ref={imageInput} type="file" accept="image/*,video/*" multiple hidden onChange={(e) => stage(e.target.files)} aria-label="แนบรูป" />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => stage(e.target.files)} aria-label="ถ่ายรูป" />
        {!editing && (
          <button type="button" data-picker-toggle className={'icon-btn plus-btn' + (plus ? ' on' : '')} onClick={() => (setPlus((v) => !v), setPicker('none'))} disabled={sending} title="ส่งไฟล์ รูป ข้อความด่วน โหวต" aria-label="เพิ่มเติม" aria-expanded={plus}>
            <Plus size={24} aria-hidden />
          </button>
        )}
        {!editing && (
          <button type="button" className="icon-btn phone-only extra" onClick={() => cameraInput.current?.click()} disabled={sending} aria-label="กล้อง" title="ถ่ายรูป">
            <Camera size={22} aria-hidden />
          </button>
        )}
        {!editing && (
          <button type="button" className="icon-btn extra" onClick={() => imageInput.current?.click()} disabled={sending} aria-label="รูปภาพ" title="ส่งรูปหรือวิดีโอ">
            <ImageIcon size={22} aria-hidden />
          </button>
        )}
        {!editing && (
          <button type="button" className="icon-btn hide-phone" onClick={() => fileInput.current?.click()} disabled={sending} title="แนบไฟล์หรือรูป" aria-label="แนบไฟล์หรือรูป">
            <Paperclip size={20} aria-hidden />
          </button>
        )}
        <div className="composer-field">
          <textarea
            ref={box}
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (e.target.value.trim() && !editing) sendTyping();
            }}
            onFocus={() => setPlus(false)}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length && !editing) {
                e.preventDefault();
                stage(files);
              }
            }}
            onKeyDown={onKey}
            placeholder="ข้อความ"
            aria-label="พิมพ์ข้อความ"
            maxLength={5000}
          />
          {!editing && (
            <button type="button" data-picker-toggle className={'field-btn' + (picker === 'sticker' ? ' on' : '')} onClick={() => (setPicker((v) => (v === 'sticker' ? 'none' : 'sticker')), setPlus(false))} disabled={sending} title="สติกเกอร์" aria-label="สติกเกอร์" aria-expanded={picker === 'sticker'}>
              <Sticker size={21} aria-hidden />
            </button>
          )}
          <button type="button" data-picker-toggle className={'field-btn hide-phone' + (picker === 'emoji' ? ' on' : '')} onClick={() => (setPicker((v) => (v === 'emoji' ? 'none' : 'emoji')), setPlus(false))} title="อิโมจิ" aria-label="อิโมจิ" aria-expanded={picker === 'emoji'}>
            <Smile size={21} aria-hidden />
          </button>
        </div>
        {!editing && conv.retentionSeconds === 0 && (
          <label className={'ding-toggle hide-phone' + (ding ? ' on' : '')} title="ข้อความด่วน: ผู้รับต้องกดรับทราบ">
            <input type="checkbox" checked={ding} onChange={(e) => setDing(e.target.checked)} />
            <BellRing size={16} aria-hidden />
            <span>ด่วน</span>
          </label>
        )}
        {!editing && !text.trim() ? (
          <VoiceRecorder disabled={sending} onRecorded={(f) => void attach([f])} onError={onError} onRecording={setRecording} />
        ) : (
          <button className="send-btn" disabled={sending || !text.trim()} aria-label={editing ? 'บันทึก' : 'ส่ง'} title={editing ? 'บันทึก' : 'ส่ง (Enter)'}>
            {editing ? <Check size={20} aria-hidden /> : <SendHorizontal size={20} aria-hidden />}
          </button>
        )}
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
    <Dialog title="สถานะข้อความด่วน" onClose={onClose}>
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

function ImageThumb({ id, name, onOpen }: { id: string; name: string; onOpen: () => void }) {
  const url = usePhoto(id);
  return url ? (
    <button type="button" className="img-open" onClick={onOpen} aria-label={'ดูรูป ' + name}>
      <img src={url} alt={name} className="msg-img" />
    </button>
  ) : (
    <span className="muted small">กำลังโหลดรูป…</span>
  );
}


/** A file in the chat: Word, Excel, PowerPoint, PDF and text open to read in the app; others download. */
function FileLink({ id, name, size, mime }: { id: string; name: string; size: number; mime?: string }) {
  const [reading, setReading] = useState(false);
  const load = useCallback(() => chat.fileBlob(id), [id]);
  return (
    <>
      <FileCard name={name} size={size} mime={mime} load={load} onOpen={readKind(name, mime) ? () => setReading(true) : undefined} />
      {reading && <FileReaderView name={name} mime={mime} load={load} onClose={() => setReading(false)} />}
    </>
  );
}

/** A person's card: big picture, name, chat / call / video call. */
function PresenceText({ p }: { p: Presence }) {
  const { online, text, quiet } = presenceParts(p);
  return (
    <span className={'presence ' + p.status + (online ? ' is-online' : '')}>
      <i aria-hidden />
      {text}
      {quiet && <span className={'quiet-tag ' + p.quiet}>{quiet}</span>}
    </span>
  );
}

function ProfileCard({
  person,
  presence,
  me,
  onClose,
  onCall,
  onChat,
}: {
  person: { userId: string; name: string; fileId?: string | null };
  presence?: Presence;
  me: string;
  onClose: () => void;
  onCall: (kind: 'audio' | 'video') => Promise<void>;
  onChat: () => Promise<void>;
}) {
  const [error, setError] = useState('');
  const go = (fn: () => Promise<void>) => () => void fn().catch((e) => setError(errorMessage(e)));
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card profile-card" role="dialog" aria-label={`โปรไฟล์ของ ${person.name}`} onClick={(e) => e.stopPropagation()}>
        <button className="icon-btn profile-close" aria-label="ปิด" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
        <div className="profile-top">
          <span className="profile-avatar">
            <Avatar name={person.name} userId={person.userId} fileId={person.fileId} />
          </span>
          <strong>{person.name}</strong>
          {presence && <PresenceText p={presence} />}
        </div>
        {person.userId !== me && (
          <div className="profile-actions">
            <button onClick={go(onChat)}>
              <MessageCircle size={22} aria-hidden />
              แชต
            </button>
            <button onClick={go(() => onCall('audio'))}>
              <Phone size={22} aria-hidden />
              โทร
            </button>
            <button onClick={go(() => onCall('video'))}>
              <Video size={22} aria-hidden />
              วิดีโอคอล
            </button>
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}

/** A new announcement for this chat: sent as a message and shown on top. */
function AnnounceDialog({ onSend, onClose }: { onSend: (body: string) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form
        className="dialog card form"
        role="dialog"
        aria-label="ประกาศในแชต"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          setBusy(true);
          setError('');
          onSend(text.trim())
            .catch((err) => setError(errorMessage(err)))
            .finally(() => setBusy(false));
        }}
      >
        <header>
          <h2>
            <Megaphone size={18} aria-hidden className="inline-icon" /> ประกาศในแชต
          </h2>
          <button type="button" className="icon-btn" aria-label="ปิด" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <label>
          ข้อความประกาศ
          <textarea rows={4} maxLength={2000} value={text} autoFocus onChange={(e) => setText(e.target.value)} placeholder="เช่น คลาสเวทเทรนนิ่งพรุ่งนี้ เลื่อนเป็นวันอังคาร 17.00 น. ที่ฟิตเนส" />
        </label>
        <p className="muted small">ประกาศจะอยู่บนสุดของแชตจนกว่าจะยกเลิก ทุกคนในแชตเห็น</p>
        {error && <p className="error small">{error}</p>}
        <div className="upload-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={busy || !text.trim()}>
            ประกาศ
          </button>
        </div>
      </form>
    </div>
  );
}

/** In the room with น้องชมพู: Auto / KKU Cloud / web search / Local only / Dual AI (if allowed). Data the policy keeps inside always stays local. */
function AssistantModeSelect({ orgId }: { orgId: string }) {
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  useEffect(() => {
    let live = true;
    void assistant.info(orgId).then((i) => live && setInfo(i)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [orgId]);
  if (!info) return null;
  const modes = roomModes.filter((m) => m !== 'dual' || info.canDual);
  return (
    <label className="ai-mode" title="วิธีที่น้องชมพูเลือกใช้ AI">
      <span className="sr-only">โหมด AI</span>
      <select aria-label="โหมด AI" value={info.mode} onChange={(e) => void assistant.setMode(orgId, e.target.value as AssistantMode).then(setInfo).catch(() => undefined)}>
        {modes.map((m) => (
          <option key={m} value={m}>
            {modeNames[m]}
          </option>
        ))}
      </select>
    </label>
  );
}
