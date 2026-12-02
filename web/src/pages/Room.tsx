import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CarouselLayout,
  ConnectionStateToast,
  DisconnectButton,
  FocusLayoutContainer,
  GridLayout,
  MediaDeviceMenu,
  RoomAudioRenderer,
  StartAudio,
  TrackToggle,
  useChat,
  useParticipants,
  useRoomContext,
  useTracks,
} from '@livekit/components-react';
import { Track, type Participant } from 'livekit-client';
import { api, errorMessage, type LobbyEntry, type Meeting, type RoomSettings } from '../lib/api';
import { formatTime } from '../lib/time';
import { Tile } from './Tile';
import { GuestLinkCard } from './GuestLink';
import { RecordButton, RecordingBanner } from './Recording';
import { Captions, useAnnounceTranscribe } from './Captions';

type Panel = 'none' | 'chat' | 'people';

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
export function Room({ meeting, me, isHost, onMeeting, onError }: RoomProps) {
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

  return (
    <div className="room">
      <div className="room-main">
        <RecordingBanner self={recording ? 'คุณ' : undefined} />
        <Captions transcribe={meeting.transcribe} say={(text, at) => api.say(meeting.id, text, at)} />
        {isHost && lobby.length > 0 && panel !== 'people' && (
          <button className="lobby-alert" onClick={() => setPanel('people')}>
            มีคนรอเข้าห้อง {lobby.length} คน — กดเพื่ออนุญาต
          </button>
        )}
        <div className="room-stage">
          {screen ? (
            <FocusLayoutContainer>
              <CarouselLayout tracks={tracks.filter((t) => t !== screen)}>
                <Tile />
              </CarouselLayout>
              <Tile trackRef={screen} />
            </FocusLayoutContainer>
          ) : (
            <GridLayout tracks={tracks}>
              <Tile />
            </GridLayout>
          )}
        </div>
        <div className="room-bar lk-control-bar" role="toolbar" aria-label="ควบคุมการประชุม">
          <div className="lk-button-group">
            <TrackToggle source={Track.Source.Microphone} onDeviceError={() => undefined}>
              ไมโครโฟน
            </TrackToggle>
            <div className="lk-button-group-menu">
              <MediaDeviceMenu kind="audioinput" title="เลือกไมโครโฟน" />
            </div>
          </div>
          <div className="lk-button-group">
            <TrackToggle source={Track.Source.Camera} onDeviceError={() => undefined}>
              กล้อง
            </TrackToggle>
            <div className="lk-button-group-menu">
              <MediaDeviceMenu kind="videoinput" title="เลือกกล้อง" />
            </div>
          </div>
          {canShare ? (
            <ScreenShareToggle />
          ) : (
            <button className="lk-button" disabled title="ผู้จัดอนุญาตให้เฉพาะโฮสต์แชร์จอ">
              แชร์จอ (เฉพาะโฮสต์)
            </button>
          )}
          {isHost && <RecordButton title={meeting.title} date={meeting.startAt} myName={room.localParticipant.name || 'โฮสต์'} onRecording={setRecording} onError={onError} />}
          <button className={'lk-button' + (panel === 'people' ? ' active' : '')} aria-pressed={panel === 'people'} onClick={() => toggle('people')}>
            ผู้เข้าร่วม ({participants.length})
            {lobby.length > 0 && <span className="badge">{lobby.length}</span>}
          </button>
          <button className={'lk-button' + (panel === 'chat' ? ' active' : '')} aria-pressed={panel === 'chat'} onClick={() => toggle('chat')}>
            แชต
            {unread > 0 && (
              <span className="badge" aria-label={`ยังไม่อ่าน ${unread} ข้อความ`}>
                {unread}
              </span>
            )}
          </button>
          <DisconnectButton className="lk-disconnect-button">ออกจากห้อง</DisconnectButton>
        </div>
      </div>
      {panel === 'chat' && <ChatPanel chat={chat} onClose={() => setPanel('none')} />}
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

export function ScreenShareToggle() {
  const [on, setOn] = useState(false);
  return (
    <TrackToggle
      source={Track.Source.ScreenShare}
      captureOptions={{ audio: true, selfBrowserSurface: 'include' }}
      onChange={(enabled) => setOn(enabled)}
      onDeviceError={() => undefined}
    >
      {on ? 'หยุดแชร์จอ' : 'แชร์จอ'}
    </TrackToggle>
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
        <h3 className="panel-sub">ในห้อง</h3>
        <ul className="people-list">
          {participants.map((p) => {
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
                  {p.isMicrophoneEnabled ? '🎙️' : '🔇'} {p.isCameraEnabled ? '📷' : ''}
                </span>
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
      </div>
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
