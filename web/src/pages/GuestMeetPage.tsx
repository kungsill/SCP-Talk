import '@livekit/components-styles';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import {
  CarouselLayout,
  ConnectionStateToast,
  FocusLayoutContainer,
  GridLayout,
  LiveKitRoom,
  PreJoin,
  RoomAudioRenderer,
  StartAudio,
  useChat,
  useTracks,
  type LocalUserChoices,
} from '@livekit/components-react';
import { DisconnectReason, Track, VideoPresets, type RoomOptions } from 'livekit-client';
import { errorMessage, guestApi, type GuestMeetingInfo, type JoinGrant } from '../lib/api';
import { formatRange } from '../lib/time';
import { askMediaPermission, availableInputs, deviceFailureMessage } from '../lib/devices';
import { ChatPanel } from './Room';
import { BarButton, canShareScreen, DeviceToggle, LeaveButton, ShareToggle, useNarrow } from './RoomBar';
import { MessageSquare } from 'lucide-react';
import { Captions } from './Captions';
import { RecordingBanner } from './Recording';
import { LineBrowserHelp, MediaPermissionHelp } from './MediaPermissionHelp';
import { isLineBrowser } from '../lib/inapp';
import { Tile } from './Tile';

// /g/<token>: someone from outside the hospital joins one meeting. No account:
// a name, then the waiting room until a host lets them in, then the room.

type Stage = 'form' | 'waiting' | 'connecting' | 'room' | 'left' | 'dropped' | 'removed' | 'ended' | 'denied';

interface Place {
  guestId: string;
  secret: string;
  name: string;
}

const placeKey = (token: string) => 'scp-guest-' + token;
function loadPlace(token: string): Place | null {
  try {
    return JSON.parse(sessionStorage.getItem(placeKey(token)) ?? 'null') as Place | null;
  } catch {
    return null;
  }
}
function savePlace(token: string, p: Place | null) {
  try {
    if (p) sessionStorage.setItem(placeKey(token), JSON.stringify(p));
    else sessionStorage.removeItem(placeKey(token));
  } catch {
    /* private mode: the place is kept in memory only */
  }
}

export function GuestMeetPage() {
  const { token = '' } = useParams();
  const [info, setInfo] = useState<GuestMeetingInfo | null>(null);
  const [stage, setStage] = useState<Stage>('form');
  const [place, setPlace] = useState<Place | null>(() => loadPlace(token));
  const [grant, setGrant] = useState<JoinGrant | null>(null);
  const [choices, setChoices] = useState<LocalUserChoices | null>(null);
  const [inputs, setInputs] = useState({ mic: true, camera: true });
  const [error, setError] = useState('');
  const [refused, setRefused] = useState(false);
  const [permHelp, setPermHelp] = useState(false);
  // Opened inside LINE: its browser cannot use mic or camera, so show how to move to Chrome / Safari.
  const [inLine] = useState(() => isLineBrowser(navigator.userAgent));
  const [lineHelp, setLineHelp] = useState(inLine);

  useEffect(() => {
    document.title = 'เข้าร่วมประชุม · SCP Talk';
    void availableInputs().then(async (found) => {
      setInputs(found);
      // Allow mic and camera now (both stay off), so turning them on in the room needs no prompt.
      if (isLineBrowser(navigator.userAgent)) return; // asking would only fail there
      const no = (await askMediaPermission(found)) === 'denied';
      setRefused(no);
      setPermHelp(no);
      setInputs(await availableInputs());
    });
    guestApi
      .info(token)
      .then(setInfo)
      .catch((e) => setError(errorMessage(e)));
  }, [token]);

  // In the room: notice when someone connects their AI app (captions start then).
  useEffect(() => {
    if (stage !== 'room') return;
    const t = window.setInterval(() => {
      guestApi
        .info(token)
        .then(setInfo)
        .catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(t);
  }, [stage, token]);

  // Back on the page (refresh) while still in the queue: keep waiting.
  useEffect(() => {
    if (place && stage === 'form' && choices === null) setStage('waiting');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const ask = useCallback(
    async (p: Place | null, name: string) => {
      const res = await guestApi.join(token, p ? { guestId: p.guestId, secret: p.secret } : { name });
      if ('token' in res) {
        // Let in at once (auto admit): keep the place so a reload rejoins.
        if (!p && res.guestId && res.secret) {
          const np = { guestId: res.guestId, secret: res.secret, name };
          setPlace(np);
          savePlace(token, np);
        }
        setGrant(res);
        setStage('connecting');
      } else {
        const np = { guestId: res.guestId, secret: res.secret, name: p?.name ?? name };
        setPlace(np);
        savePlace(token, np);
        setStage('waiting');
      }
    },
    [token],
  );

  async function submit(c: LocalUserChoices) {
    setError('');
    setChoices({ ...c, videoEnabled: c.videoEnabled && inputs.camera, audioEnabled: c.audioEnabled && inputs.mic });
    try {
      await ask(place, c.username);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // Waiting room: ask again every 3 s until a host decides.
  useEffect(() => {
    if (stage !== 'waiting' || !place) return;
    const t = window.setInterval(() => {
      ask(place, place.name).catch((e) => {
        setError(errorMessage(e));
        if ((e as { status?: number }).status === 403) {
          setStage('denied');
          savePlace(token, null);
          setPlace(null);
        } else if ((e as { status?: number }).status === 404) {
          setStage('form');
          savePlace(token, null);
          setPlace(null);
        }
      });
    }, 3000);
    return () => window.clearInterval(t);
  }, [stage, place, ask, token]);

  const options = useMemo<RoomOptions>(
    () => ({
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: { deviceId: choices?.videoDeviceId || undefined, resolution: VideoPresets.h720.resolution },
      audioCaptureDefaults: { deviceId: choices?.audioDeviceId || undefined, echoCancellation: true, noiseSuppression: true },
    }),
    [choices],
  );

  const onDisconnected = useCallback(
    (reason?: DisconnectReason) => {
      setGrant(null);
      if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
        setStage('removed');
        savePlace(token, null);
        setPlace(null);
      } else setStage(reason === DisconnectReason.ROOM_DELETED ? 'ended' : reason === DisconnectReason.CLIENT_INITIATED ? 'left' : 'dropped');
    },
    [token],
  );

  if (grant && (stage === 'connecting' || stage === 'room')) {
    return (
      <div className="meet" data-lk-theme="default">
        <LiveKitRoom
          serverUrl={grant.serverUrl}
          token={grant.token}
          connect
          audio={choices?.audioEnabled ?? false}
          video={choices?.videoEnabled ?? false}
          options={options}
          onConnected={() => setStage('room')}
          onDisconnected={onDisconnected}
          onError={(e) => setError(e.message)}
          onMediaDeviceFailure={(failure, kind) => setError(deviceFailureMessage(failure, kind))}
        >
          <div className="meet-bar">
            <span className="meet-title">{info?.title ?? 'ห้องประชุม'}</span>
            <span className="sbadge mute">แขก</span>
            {stage === 'connecting' && <span className="muted small">กำลังเชื่อมต่อ…</span>}
            {error && (
              <span className="error small" role="alert">
                {error}
              </span>
            )}
          </div>
          <GuestRoom
            transcribe={!!info?.transcribe}
            aiLinked={!!info?.aiLinked}
            say={(text, at) => (place ? guestApi.say(token, { guestId: place.guestId, secret: place.secret, text, at }) : Promise.resolve())}
          />
        </LiveKitRoom>
      </div>
    );
  }

  const closed = info && info.state !== 'open';
  return (
    <div className="meet prejoin-page guest-page" data-lk-theme="default">
      <div className="prejoin-head">
        <img className="brand-logo" src="/icon-192.png" alt="" />
        <div>
          <h1>{info?.title ?? 'เข้าร่วมประชุม'}</h1>
          {info && (
            <p className="muted small">
              {formatRange(info.startAt, info.endAt)} · {info.orgName}
              {info.organizer && ` · ผู้จัด ${info.organizer}`}
            </p>
          )}
        </div>
      </div>
      {stage === 'left' && <p className="notice">คุณออกจากห้องแล้ว เข้าร่วมใหม่ได้ด้านล่าง</p>}
      {stage === 'dropped' && <p className="notice warn">การเชื่อมต่อหลุด ตรวจสอบอินเทอร์เน็ตแล้วกดเข้าร่วมอีกครั้ง</p>}
      {stage === 'removed' && <p className="notice warn">ผู้จัดเชิญคุณออกจากห้องแล้ว</p>}
      {stage === 'ended' && <p className="notice">ผู้จัดจบการประชุมแล้ว ขอบคุณที่เข้าร่วม</p>}
      {stage === 'denied' && <p className="notice warn">ผู้จัดไม่อนุญาตให้เข้าห้องประชุมนี้</p>}
      {error && stage !== 'denied' && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {stage === 'waiting' ? (
        <div className="prejoin-box waiting">
          <div className="guest-wait">
            <span className="spinner" aria-hidden />
            <div>
              <strong>รอผู้จัดอนุญาตให้เข้าห้อง</strong>
              <p className="muted small">สวัสดี {place?.name} · ผู้จัดเห็นชื่อของคุณแล้ว หน้านี้จะพาเข้าห้องให้อัตโนมัติเมื่อได้รับอนุญาต อย่าปิดหน้านี้</p>
            </div>
          </div>
        </div>
      ) : closed ? (
        <p className="notice">{info.state === 'cancelled' ? 'การประชุมนี้ถูกยกเลิกแล้ว' : info.state === 'ended' ? 'การประชุมนี้สิ้นสุดแล้ว' : 'ห้องประชุมจะเปิดก่อนเวลาเริ่ม 15 นาที กลับมาที่ลิงก์นี้อีกครั้งเมื่อใกล้เวลา'}</p>
      ) : info ? (
        <div className="prejoin-box">
          <PreJoin
            defaults={{ username: place?.name ?? '', audioEnabled: false, videoEnabled: false }}
            persistUserChoices={false}
            onSubmit={(c) => void submit(c)}
            onValidate={(c) => c.username.trim().length >= 2}
            onError={(e) => {
              if (e.name === 'NotAllowedError' && inLine) setLineHelp(true);
              else if (e.name === 'NotAllowedError') {
                setRefused(true);
                setPermHelp(true);
              } else setError(deviceFailureMessage(e.name, undefined));
            }}
            joinLabel="ขอเข้าร่วม"
            micLabel="ไมโครโฟน"
            camLabel="กล้อง"
            userLabel="ชื่อ-นามสกุล และหน่วยงานของคุณ"
          />
          <p className="muted small">ไม่ต้องสมัครสมาชิก · ใส่ชื่อให้ผู้จัดรู้ว่าเป็นใคร (เช่น "นพ.สมชาย รพ.เพื่อนบ้าน") · ไมค์และกล้องเริ่มปิดเสมอ (กดอนุญาตไว้ก่อนได้เลย)</p>
          {refused && (
            <p className="notice warn">
              ยังไม่ได้อนุญาตไมค์หรือกล้อง (ยังเข้าประชุมเพื่อดูและฟังได้){' '}
              <button className="btn small" onClick={() => setPermHelp(true)}>
                วิธีเปิด
              </button>
            </p>
          )}
          {inLine && (
            <p className="notice warn">
              เปิดอยู่ในแอป LINE ใช้ไมค์และกล้องไม่ได้{' '}
              <button className="btn small" onClick={() => setLineHelp(true)}>
                เปิดใน Chrome / Safari
              </button>
            </p>
          )}
          {lineHelp && <LineBrowserHelp onClose={() => setLineHelp(false)} />}
          {permHelp && (
            <MediaPermissionHelp
              want={inputs}
              onAllowed={() => {
                setRefused(false);
                setPermHelp(false);
                void availableInputs().then(setInputs);
              }}
              onClose={() => setPermHelp(false)}
            />
          )}
        </div>
      ) : null}
      <p className="muted small guest-foot">SCP Talk · โรงพยาบาลสีชมพู · แขกเห็นได้เฉพาะห้องประชุมนี้</p>
    </div>
  );
}

/** The room for a guest: video, microphone/camera/screen, chat, leave. */
function GuestRoom({ transcribe, aiLinked, say }: { transcribe: boolean; aiLinked: boolean; say: (text: string, at: number) => Promise<unknown> }) {
  const [chatOpen, setChatOpen] = useState(false);
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  const screen = tracks.find((t) => t.source === Track.Source.ScreenShare && t.publication);
  const chat = useChat();
  const [seen, setSeen] = useState(0);
  useEffect(() => {
    if (chatOpen) setSeen(chat.chatMessages.length);
  }, [chatOpen, chat.chatMessages.length]);
  const unread = chatOpen ? 0 : chat.chatMessages.length - seen;
  const narrow = useNarrow();
  return (
    <div className="room">
      <div className="room-main">
        <RecordingBanner />
        <Captions transcribe={transcribe} aiLinked={aiLinked} say={say} />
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
          <div className="bar-side" aria-hidden />
          <div className="bar-main">
            <DeviceToggle kind="mic" />
            <DeviceToggle kind="cam" />
            {canShareScreen() && <ShareToggle />}
            <LeaveButton />
          </div>
          <div className="bar-side bar-panels">
            <BarButton icon={<MessageSquare size={20} aria-hidden />} label="แชต" wide="lg" active={chatOpen} badge={unread} badgeLabel={`ยังไม่อ่าน ${unread} ข้อความ`} onClick={() => setChatOpen((v) => !v)} />
          </div>
        </div>
      </div>
      {chatOpen && narrow && <div className="room-scrim" onClick={() => setChatOpen(false)} aria-hidden />}
      {chatOpen && <ChatPanel chat={chat} onClose={() => setChatOpen(false)} />}
      <RoomAudioRenderer />
      <StartAudio label="กดเพื่อเปิดเสียงการประชุม" />
      <ConnectionStateToast />
    </div>
  );
}
