import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CarouselLayout,
  ConnectionStateToast,
  DisconnectButton,
  FocusLayout,
  FocusLayoutContainer,
  GridLayout,
  MediaDeviceMenu,
  ParticipantTile,
  RoomAudioRenderer,
  StartAudio,
  TrackToggle,
  useChat,
  useParticipants,
  useRoomContext,
  useTracks,
} from '@livekit/components-react';
import { Track, type Participant } from 'livekit-client';
import { api, errorMessage, type Meeting } from '../lib/api';
import { formatTime } from '../lib/time';

type Panel = 'none' | 'chat' | 'people';

/** Meeting room UI in Thai: video layout, controls, chat and (for the
 * organizer) host actions. Host actions go through the SCP server, which
 * checks the organizer and calls the media server; clients hold no admin rights. */
export function Room({ meeting, isHost, onError }: { meeting: Meeting; isHost: boolean; onError: (m: string) => void }) {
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
  // Chat stays subscribed for the whole session so messages sent while the
  // panel is closed are not lost; unread ones are counted on the button.
  const chat = useChat();
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (panel === 'chat') setSeen(chat.chatMessages.length);
  }, [panel, chat.chatMessages.length]);
  const unread = panel === 'chat' ? 0 : chat.chatMessages.length - seen;
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? 'none' : p));

  return (
    <div className="room">
      <div className="room-main">
        <div className="room-stage">
          {screen ? (
            <FocusLayoutContainer>
              <CarouselLayout tracks={tracks.filter((t) => t !== screen)}>
                <ParticipantTile />
              </CarouselLayout>
              <FocusLayout trackRef={screen} />
            </FocusLayoutContainer>
          ) : (
            <GridLayout tracks={tracks}>
              <ParticipantTile />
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
          <ScreenShareToggle />
          <button className={'lk-button' + (panel === 'people' ? ' active' : '')} aria-pressed={panel === 'people'} onClick={() => toggle('people')}>
            ผู้เข้าร่วม ({participants.length})
          </button>
          <button className={'lk-button' + (panel === 'chat' ? ' active' : '')} aria-pressed={panel === 'chat'} onClick={() => toggle('chat')}>
            แชต
            {unread > 0 && <span className="badge" aria-label={`ยังไม่อ่าน ${unread} ข้อความ`}>{unread}</span>}
          </button>
          <DisconnectButton className="lk-disconnect-button">ออกจากห้อง</DisconnectButton>
        </div>
      </div>
      {panel === 'chat' && <ChatPanel chat={chat} onClose={() => setPanel('none')} />}
      {panel === 'people' && <PeoplePanel meeting={meeting} isHost={isHost} participants={participants} onError={onError} onClose={() => setPanel('none')} />}
      <RoomAudioRenderer />
      <StartAudio label="กดเพื่อเปิดเสียงการประชุม" />
      <ConnectionStateToast />
    </div>
  );
}

function ScreenShareToggle() {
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

function ChatPanel({ chat, onClose }: { chat: ReturnType<typeof useChat>; onClose: () => void }) {
  const { chatMessages, send, isSending } = chat;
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
        {chatMessages.map((m) => (
          <li key={m.id ?? m.timestamp}>
            <div className="chat-meta">
              <strong>{m.from?.name || m.from?.identity || 'ไม่ทราบชื่อ'}</strong>
              <span>{formatTime(m.timestamp)}</span>
            </div>
            <div className="chat-text">{m.message}</div>
          </li>
        ))}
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

function PeoplePanel({
  meeting,
  isHost,
  participants,
  onError,
  onClose,
}: {
  meeting: Meeting;
  isHost: boolean;
  participants: Participant[];
  onError: (m: string) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState('');
  const room = useRoomContext();

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <aside className="room-panel" aria-label="ผู้เข้าร่วม">
      <header>
        <h2>ผู้เข้าร่วม ({participants.length})</h2>
        <button className="lk-button" onClick={onClose} aria-label="ปิดรายชื่อ">
          ✕
        </button>
      </header>
      <ul className="people-list">
        {participants.map((p) => (
          <li key={p.identity} data-identity={p.identity}>
            <span className="person-name">
              {p.name || p.identity}
              {p.isLocal && ' (คุณ)'}
              {p.identity === meeting.organizerId && <span className="tag">ผู้จัด</span>}
            </span>
            <span className="person-state">
              {p.isMicrophoneEnabled ? '🎙️' : '🔇'} {p.isCameraEnabled ? '📷' : ''}
            </span>
            {isHost && !p.isLocal && (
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
              </span>
            )}
          </li>
        ))}
      </ul>
      {isHost && (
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
