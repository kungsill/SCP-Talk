import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ConnectionStateToast,
  RoomAudioRenderer,
  StartAudio,
  useChat,
  useParticipants,
  useRoomContext,
  useTracks,
} from '@livekit/components-react';
import { Track, type Participant } from 'livekit-client';
import { api, errorMessage, type LobbyEntry, type Meeting, type RoomSettings } from '../lib/api';
import { formatTime } from '../lib/time';
import { HandButton, MeetFxProvider, ReactButton, useMeetFx } from './MeetFx';
import { RoomStage, useRoomView, ViewControls } from './RoomStage';
import { PollPanel, useMeetPolls } from './MeetPoll';
import { useBoard, Whiteboard } from './Whiteboard';
import { Ellipsis, MessageSquare, Mic, MicOff, MonitorUp, PenLine, Search, Users, Video, VideoOff, Vote } from 'lucide-react';
import { BarButton, canShareScreen, DeviceToggle, LeaveButton, MoreSheet, SheetItem, ShareToggle, useNarrow } from './RoomBar';
import { canRecord } from '../lib/recording';
import { GuestLinkCard } from './GuestLink';
import { RecordButton, RecordingBanner } from './Recording';
import { Captions, useAnnounceTranscribe } from './Captions';

type Panel = 'none' | 'chat' | 'people' | 'poll';

interface RoomProps {
  meeting: Meeting;
  me: string;
  isHost: boolean; // organizer or co-host
  onMeeting: (m: Meeting) => void;
  onError: (m: string) => void;
}

/** Waiting-room requests, polled for hosts (guests from the guest link always wait). */
function useLobby(meeting: Meeting, isHost: boolean) {
  const [lobby, setLobby] = useState<LobbyEntry[]>([]);
  const active = isHost;
  useEffect(() => {
    if (!active) {
      setLobby([]);
      return;
    }
    let stop = false;
    const load = () =>
      api
        .lobby(meeting.id)
        .then((l) => !stop && setLobby(l))
        .catch(() => undefined);
    load();
    const t = setInterval(load, 3000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [active, meeting.id]);
  return [lobby, setLobby] as const;
}

/** Meeting room UI in Thai: video layout, controls, chat and host tools.
 * Host actions go through the SCP server, which checks roles and calls the
 * media server; clients hold no admin rights. */
export function Room(props: RoomProps) {
  return (
    <MeetFxProvider>
      <RoomInner {...props} />
    </MeetFxProvider>
  );
}

function RoomInner({ meeting, me, isHost, onMeeting, onError }: RoomProps) {
  const [panel, setPanel] = useState<Panel>('none');
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  const screen = tracks.find((t) => t.source === Track.Source.ScreenShare && t.publication);
  const participants = useParticipants();
  const [lobby, setLobby] = useLobby(meeting, isHost);
  // Chat stays subscribed for the whole session so messages sent while the
  // panel is closed are not lost; unread ones are counted on the button.
  const chat = useChat();
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (panel === 'chat') setSeen(chat.chatMessages.length);
  }, [panel, chat.chatMessages.length]);
  const unread = panel === 'chat' ? 0 : chat.chatMessages.length - seen;
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? 'none' : p));
  const canShare = meeting.screenShare !== 'hosts' || isHost;
  const room = useRoomContext();
  const [recording, setRecording] = useState(false);
  const view = useRoomView();
  const polls = useMeetPolls();
  const wb = useBoard();
  const boardMine = wb.board.by === room.localParticipant.identity;
  const boardLocked = wb.board.open && !isHost && !boardMine; // only its opener or a host closes it
  const toggleBoard = () => wb.act({ t: wb.board.open ? 'close' : 'open' });
  const narrow = useNarrow();
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!narrow) setMore(false);
  }, [narrow]);
  const moreBadge = (panel !== 'poll' ? polls.waiting : 0) + lobby.length + unread;
  const pick = (p: Panel) => {
    setMore(false);
    toggle(p);
  };
  const boardButton = (
    <BarButton
      icon={<PenLine size={20} aria-hidden />}
      label="ไวท์บอร์ด"
      active={wb.board.open}
      disabled={boardLocked}
      title={boardLocked ? 'ไวท์บอร์ดเปิดอยู่ (ผู้เปิดหรือโฮสต์ปิดได้)' : 'ไวท์บอร์ด'}
      onClick={toggleBoard}
    />
  );

  return (
    <div className="room">
      <div className="room-main">
        <RecordingBanner self={recording ? 'คุณ' : undefined} />
        <Captions transcribe={meeting.transcribe} aiLinked={!!meeting.aiLinked} say={(text, at) => api.say(meeting.id, text, at)} />
        {isHost && lobby.length > 0 && panel !== 'people' && (
          <button className="lobby-alert" onClick={() => setPanel('people')}>
            มีคนรอเข้าห้อง {lobby.length} คน — กดเพื่ออนุญาต
          </button>
        )}
        <div className="room-stage">
          <ViewControls
            {...view}
            sizeable={!screen && !wb.board.open && view.layout === 'grid'}
            foldable={(!!screen || wb.board.open || view.layout !== 'grid') && tracks.length > (wb.board.open ? 0 : 1)}
          />
          <RoomStage tracks={tracks} layout={view.layout} step={view.step} strip={view.strip} onStrip={view.setStrip} board={wb.board.open ? <Whiteboard state={wb} canManage={isHost || boardMine} /> : undefined} />
        </div>
        <div className={'room-bar lk-control-bar' + (narrow ? ' narrow' : '')} role="toolbar" aria-label="ควบคุมการประชุม">
          <div className="bar-side" aria-hidden />
          <div className="bar-main">
            <DeviceToggle kind="mic" />
            <DeviceToggle kind="cam" />
            {!narrow &&
              (canShare ? (
                <ShareToggle />
              ) : (
                <BarButton icon={<MonitorUp size={20} aria-hidden />} label="แชร์จอ (เฉพาะโฮสต์)" disabled title="ผู้จัดอนุญาตให้เฉพาะโฮสต์แชร์จอ" />
              ))}
            {isHost && (!narrow || canRecord()) && <RecordButton title={meeting.title} date={meeting.startAt} myName={room.localParticipant.name || 'โฮสต์'} onRecording={setRecording} onError={onError} />}
            <ReactButton />
            <HandButton />
            {!narrow && boardButton}
            {narrow && (
              <BarButton icon={<Ellipsis size={20} aria-hidden />} label="เพิ่มเติม" active={more} aria-expanded={more} aria-pressed={undefined} badge={moreBadge} onClick={() => setMore((m) => !m)} />
            )}
            <LeaveButton />
          </div>
          <div className="bar-side bar-panels">
            {!narrow && (
              <>
                <BarButton icon={<Vote size={20} aria-hidden />} label="โพล" wide="lg" active={panel === 'poll'} badge={panel !== 'poll' ? polls.waiting : 0} badgeLabel={`โพลรอตอบ ${polls.waiting}`} onClick={() => toggle('poll')} />
                <BarButton
                  icon={<Users size={20} aria-hidden />}
                  label={`ผู้เข้าร่วม (${participants.length})`}
                  count={participants.length}
                  active={panel === 'people'}
                  badge={lobby.length}
                  badgeLabel={`รอเข้าห้อง ${lobby.length}`}
                  onClick={() => toggle('people')}
                />
                <BarButton icon={<MessageSquare size={20} aria-hidden />} label="แชต" wide="lg" active={panel === 'chat'} badge={unread} badgeLabel={`ยังไม่อ่าน ${unread} ข้อความ`} onClick={() => toggle('chat')} />
              </>
            )}
          </div>
        </div>
        {narrow && more && (
          <MoreSheet onClose={() => setMore(false)}>
            {canShare && canShareScreen() && <ShareToggle sheet />}
            <SheetItem icon={<PenLine size={22} aria-hidden />} label="ไวท์บอร์ด" active={wb.board.open} disabled={boardLocked} onClick={() => { toggleBoard(); setMore(false); }} />
            <SheetItem icon={<Vote size={22} aria-hidden />} label="โพล" active={panel === 'poll'} badge={polls.waiting} onClick={() => pick('poll')} />
            <SheetItem icon={<Users size={22} aria-hidden />} label={`ผู้เข้าร่วม (${participants.length})`} active={panel === 'people'} badge={lobby.length} onClick={() => pick('people')} />
            <SheetItem icon={<MessageSquare size={22} aria-hidden />} label="แชต" active={panel === 'chat'} badge={unread} onClick={() => pick('chat')} />
          </MoreSheet>
        )}
      </div>
      {panel !== 'none' && narrow && <div className="room-scrim" onClick={() => setPanel('none')} aria-hidden />}
      {panel === 'chat' && <ChatPanel chat={chat} onClose={() => setPanel('none')} />}
      {panel === 'poll' && <PollPanel state={polls} isHost={isHost} people={participants.length} onClose={() => setPanel('none')} />}
      {panel === 'people' && (
        <PeoplePanel
          meeting={meeting}
          me={me}
          isHost={isHost}
          participants={participants}
          lobby={lobby}
          onLobby={setLobby}
          onMeeting={onMeeting}
          onError={onError}
          onClose={() => setPanel('none')}
        />
      )}
      <RoomAudioRenderer />
      <StartAudio label="กดเพื่อเปิดเสียงการประชุม" />
      <ConnectionStateToast />
    </div>
  );
}

export function ChatPanel({ chat, onClose }: { chat: ReturnType<typeof useChat>; onClose: () => void }) {
  const { chatMessages, send, isSending } = chat;
  const room = useRoomContext();
  const myIdentity = room.localParticipant.identity;
  const [text, setText] = useState('');
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [chatMessages.length]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const msg = text.trim();
    if (!msg) return;
    await send(msg);
    setText('');
  }

  return (
    <aside className="room-panel" aria-label="แชตในห้อง">
      <header>
        <h2>แชตในห้อง</h2>
        <button className="lk-button" onClick={onClose} aria-label="ปิดแชต">
          ✕
        </button>
      </header>
      <p className="panel-note">ข้อความเห็นเฉพาะคนที่อยู่ในห้องตอนนี้ และไม่ถูกเก็บหลังจบประชุม</p>
      <ul className="chat-messages" ref={list}>
        {chatMessages.map((m) => {
          const mine = Boolean(m.from?.isLocal || (myIdentity && m.from?.identity === myIdentity));
          const sender = m.from?.name || m.from?.identity || 'ไม่ทราบชื่อ';
          return (
            <li key={m.id ?? m.timestamp} className={mine ? 'mine' : 'theirs'}>
              <div className="chat-meta">
                <strong>{mine ? 'คุณ' : sender}</strong>
                <span>{formatTime(m.timestamp)}</span>
              </div>
              <div className="chat-text">{m.message}</div>
            </li>
          );
        })}
      </ul>
      <form className="chat-form" onSubmit={submit}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="พิมพ์ข้อความ…" aria-label="พิมพ์ข้อความ" maxLength={2000} />
        <button className="lk-button" disabled={isSending || !text.trim()}>
          ส่ง
        </button>
      </form>
    </aside>
  );
}

interface PeopleProps {
  meeting: Meeting;
  me: string;
  isHost: boolean;
  participants: Participant[];
  lobby: LobbyEntry[];
  onLobby: (l: LobbyEntry[]) => void;
  onMeeting: (m: Meeting) => void;
  onError: (m: string) => void;
  onClose: () => void;
}

function PeoplePanel({ meeting, me, isHost, participants, lobby, onLobby, onMeeting, onError, onClose }: PeopleProps) {
  const [busy, setBusy] = useState('');
  const room = useRoomContext();
  const isOrganizer = meeting.organizerId === me;
  const roleOf = (uid: string) => (uid === meeting.organizerId ? 'organizer' : meeting.participants.find((p) => p.userId === uid)?.role ?? 'member');
  const fx = useMeetFx();
  const hands = fx?.hands ?? new Map<string, number>();
  const handOrder = [...hands.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  const [find, setFind] = useState('');
  const q = find.trim().toLowerCase();
  // Raised hands first (in the order they went up), then by name.
  const shown = participants
    .filter((p) => !q || (p.name || p.identity).toLowerCase().includes(q))
    .sort((a, b) => (hands.get(a.identity) || Infinity) - (hands.get(b.identity) || Infinity) || (a.name || '').localeCompare(b.name || '', 'th'));
  const hostLike = (p: Participant) => ['organizer', 'cohost'].includes(roleOf(p.identity));
  const groups: [string, Participant[]][] = [
    ['โฮสต์', shown.filter(hostLike)],
    ['ผู้เข้าร่วม', shown.filter((p) => !hostLike(p))],
  ];
  // "Mute everyone" leaves the hosts and me alone.
  const others = participants.filter((p) => !p.isLocal && !hostLike(p));

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      const res = await fn();
      if (res && typeof res === 'object' && 'organizerId' in res) onMeeting(res as Meeting);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }

  // Settings switch immediately and fall back if the server refuses.
  const [pending, setPending] = useState<RoomSettings>({});
  const view = { ...meeting, ...pending };
  const announceTranscribe = useAnnounceTranscribe();
  const setting = (s: RoomSettings) => {
    setPending((p) => ({ ...p, ...s }));
    act('settings', async () => {
      const m = await api.roomSettings(meeting.id, s);
      if (s.transcribe !== undefined) void announceTranscribe(m.transcribe);
      return m;
    }).finally(() => setPending({}));
  };
  const decide = (uid: string, d: 'admit' | 'deny') =>
    act(d + uid, async () => {
      await api.decide(meeting.id, uid, d);
      onLobby(lobby.filter((x) => x.userId !== uid));
    });

  return (
    <aside className="room-panel" aria-label="ผู้เข้าร่วม">
      <header>
        <h2>ผู้เข้าร่วม ({participants.length})</h2>
        <button className="lk-button" onClick={onClose} aria-label="ปิดรายชื่อ">
          ✕
        </button>
      </header>
      <div className="panel-scroll">
        {isHost && (
          <section className="host-settings" aria-label="ตั้งค่าห้อง">
            <label className="switch">
              <input type="checkbox" checked={view.lobbyEnabled} disabled={busy !== ''} onChange={(e) => setting({ lobbyEnabled: e.target.checked })} />
              ห้องรอ (ต้องอนุญาตก่อนเข้า)
            </label>
            <label className="switch">
              <input type="checkbox" checked={view.locked} disabled={busy !== ''} onChange={(e) => setting({ locked: e.target.checked })} />
              ล็อกห้อง (ไม่รับคนเข้าเพิ่ม)
            </label>
            <label className="switch">
              <input type="checkbox" checked={view.transcribe} disabled={busy !== ''} onChange={(e) => setting({ transcribe: e.target.checked })} />
              ถอดเสียงเป็นข้อความ (ใช้สรุปการประชุม)
            </label>
            {view.transcribe && !meeting.aiLinked && <p className="muted small switch-note">เริ่มเมื่อมีผู้เข้าร่วมเชื่อม AI ของตัวเอง ตอนนี้ยังไม่มีใครเชื่อม จึงยังไม่ถอดเสียง</p>}
            <label className="switch">
              แชร์จอได้
              <select
                value={view.screenShare}
                disabled={busy !== ''}
                onChange={(e) => setting({ screenShare: e.target.value as 'all' | 'hosts' })}
                aria-label="ใครแชร์จอได้"
              >
                <option value="all">ทุกคน</option>
                <option value="hosts">เฉพาะโฮสต์</option>
              </select>
            </label>
          </section>
        )}
        {isHost && (
          <section className="host-settings" aria-label="ลิงก์สำหรับแขก">
            <GuestLinkCard meetingId={meeting.id} title={meeting.title} compact />
          </section>
        )}
        {isHost && lobby.length > 0 && (
          <section aria-label="รอเข้าห้อง">
            <h3 className="panel-sub">รอเข้าห้อง ({lobby.length})</h3>
            <ul className="people-list">
              {lobby.map((l) => (
                <li key={l.userId} data-lobby={l.userId}>
                  <span className="person-name">
                    {l.displayName}
                    {l.guest && <span className="tag guest">แขก</span>}
                  </span>
                  <span className="person-actions">
                    <button className="lk-button small" disabled={busy !== ''} onClick={() => decide(l.userId, 'admit')}>
                      อนุญาต
                    </button>
                    <button className="lk-button small danger" disabled={busy !== ''} onClick={() => decide(l.userId, 'deny')}>
                      ปฏิเสธ
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <label className="people-search">
          <Search size={15} aria-hidden />
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="ค้นหาชื่อ" aria-label="ค้นหาผู้เข้าร่วม" />
        </label>
        {groups.map(([label, list]) =>
          list.length === 0 ? null : (
            <section key={label} aria-label={label}>
              <h3 className="panel-sub">
                {label} ({list.length})
              </h3>
              <ul className="people-list">
                {list.map((p) => {
                  const role = roleOf(p.identity);
                  return (
                    <li key={p.identity} data-identity={p.identity}>
                      <span className="person-name">
                        {p.name || p.identity}
                        {p.isLocal && ' (คุณ)'}
                        {role === 'organizer' && <span className="tag">ผู้จัด</span>}
                        {role === 'cohost' && <span className="tag">โฮสต์ร่วม</span>}
                        {p.identity.startsWith('guest-') && <span className="tag guest">แขก</span>}
                      </span>
                      <span className="person-state">
                        {hands.has(p.identity) && (
                          <span className="person-hand" title="ยกมือ">
                            ✋{handOrder.indexOf(p.identity) + 1}
                          </span>
                        )}
                        {p.isMicrophoneEnabled ? <Mic size={16} aria-label="ไมค์เปิด" /> : <MicOff size={16} className="off" aria-label="ไมค์ปิด" />}
                        {p.isCameraEnabled ? <Video size={16} aria-label="กล้องเปิด" /> : <VideoOff size={16} className="off" aria-label="กล้องปิด" />}
                      </span>
                      {isHost && hands.has(p.identity) && !p.isLocal && (
                        <span className="person-actions">
                          <button className="lk-button small" onClick={() => fx?.lower(p.identity)}>
                            เอามือลง
                          </button>
                        </span>
                      )}
                      {isHost && !p.isLocal && role !== 'organizer' && (
                        <span className="person-actions">
                          <button
                            className="lk-button small"
                            disabled={!p.isMicrophoneEnabled || busy !== ''}
                            onClick={() => act('mute' + p.identity, () => api.hostMute(meeting.id, p.identity))}
                          >
                            ปิดไมค์
                          </button>
                          <button
                            className="lk-button small danger"
                            disabled={busy !== ''}
                            onClick={() => {
                              if (window.confirm(`เชิญ ${p.name || 'ผู้เข้าร่วม'} ออกจากห้อง?`)) act('remove' + p.identity, () => api.hostRemove(meeting.id, p.identity));
                            }}
                          >
                            เชิญออก
                          </button>
                          {isOrganizer && !p.identity.startsWith('guest-') && (
                            <button
                              className="lk-button small"
                              disabled={busy !== ''}
                              onClick={() => act('role' + p.identity, () => api.setRole(meeting.id, p.identity, role === 'cohost' ? 'member' : 'cohost'))}
                            >
                              {role === 'cohost' ? 'ยกเลิกโฮสต์ร่วม' : 'ตั้งเป็นโฮสต์ร่วม'}
                            </button>
                          )}
                          {isOrganizer && !p.identity.startsWith('guest-') && (
                            <button
                              className="lk-button small"
                              disabled={busy !== ''}
                              onClick={() => {
                                if (window.confirm(`โอนการเป็นผู้จัดให้ ${p.name}? คุณจะเป็นโฮสต์ร่วมแทน`)) act('transfer' + p.identity, () => api.transfer(meeting.id, p.identity));
                              }}
                            >
                              โอนเป็นผู้จัด
                            </button>
                          )}
                        </span>
                      )}
                    </li>
                );
                })}
              </ul>
            </section>
          ),
        )}
        {find && groups.every(([, l]) => l.length === 0) && <p className="muted small">ไม่พบชื่อ "{find}"</p>}
      </div>
      {isHost && (
        <button
          className="lk-button end-all"
          title="ปิดไมค์ทุกคนยกเว้นโฮสต์ (เปิดเองได้อีกเมื่อจะพูด)"
          disabled={busy !== '' || !others.some((p) => p.isMicrophoneEnabled)}
          onClick={() =>
            act('muteall', async () => {
              for (const p of others) if (p.isMicrophoneEnabled) await api.hostMute(meeting.id, p.identity);
            })
          }
        >
          <MicOff size={16} aria-hidden /> ปิดไมค์ทุกคน
        </button>
      )}
      {isOrganizer && (
        <button
          className="lk-button danger end-all"
          disabled={busy !== ''}
          onClick={() => {
            if (window.confirm('จบการประชุมสำหรับทุกคน? ทุกคนจะออกจากห้องและเข้าห้องนี้ไม่ได้อีก'))
              act('end', async () => {
                await api.endMeeting(meeting.id);
                await room.disconnect();
              });
          }}
        >
          จบการประชุมสำหรับทุกคน
        </button>
      )}
    </aside>
  );
}
