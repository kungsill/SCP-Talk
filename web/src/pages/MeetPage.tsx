import '@livekit/components-styles';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { LiveKitRoom, PreJoin, type LocalUserChoices } from '@livekit/components-react';
import { DisconnectReason, type RoomOptions, VideoPresets } from 'livekit-client';
import { api, errorMessage, isMeetingHost, type JoinGrant, type Meeting } from '../lib/api';
import { useSession } from '../lib/session';
import { Room } from './Room';
import { LineBrowserHelp, MediaPermissionHelp } from './MediaPermissionHelp';
import { isLineBrowser } from '../lib/inapp';
import { canJoin, formatRange, meetingPhase } from '../lib/time';
import { askMediaPermission, availableInputs, deviceFailureMessage, loadSavedDevices, saveDevices } from '../lib/devices';
import { ADAPTIVE, SCREEN_PUBLISH } from '../lib/screenshare';

type Stage = 'prejoin' | 'waiting' | 'connecting' | 'room' | 'left' | 'dropped' | 'removed' | 'ended';

/** Pre-join device check, then the LiveKit room. The browser asks for
 * microphone and camera permission when this page opens (once), but both
 * still start off until the user turns them on. */
export function MeetPage() {
  const { id = '' } = useParams();
  const { user } = useSession();
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [stage, setStage] = useState<Stage>('prejoin');
  const [grant, setGrant] = useState<JoinGrant | null>(null);
  const [choices, setChoices] = useState<LocalUserChoices | null>(null);
  const [error, setError] = useState('');
  const [inputs, setInputs] = useState({ mic: true, camera: true });
  const [saved] = useState(loadSavedDevices);

  const [refused, setRefused] = useState(false);
  const [permHelp, setPermHelp] = useState(false);
  // Opened inside LINE: its browser cannot use mic or camera, so show how to move to Chrome / Safari.
  const [inLine] = useState(() => isLineBrowser(navigator.userAgent));
  const [lineHelp, setLineHelp] = useState(inLine);
  useEffect(() => {
    void availableInputs().then(async (found) => {
      setInputs(found);
      // Allow mic and camera now, so turning them on in the meeting needs no prompt.
      if (isLineBrowser(navigator.userAgent)) return; // asking would only fail there
      const no = (await askMediaPermission(found)) === 'denied';
      setRefused(no);
      setPermHelp(no);
      setInputs(await availableInputs());
    });
  }, []);

  useEffect(() => {
    api
      .meeting(id)
      .then(setMeeting)
      .catch((e) => setError(errorMessage(e)));
  }, [id]);

  const join = useCallback(
    async (c: LocalUserChoices) => {
      setError('');
      saveDevices({ audioDeviceId: c.audioDeviceId, videoDeviceId: c.videoDeviceId });
      // Never try to open a device the computer does not have.
      setChoices({ ...c, videoEnabled: c.videoEnabled && inputs.camera, audioEnabled: c.audioEnabled && inputs.mic });
      setStage('connecting');
      try {
        const res = await api.join(id); // fresh short-lived token on every (re)join
        if ('token' in res) setGrant(res);
        else setStage('waiting'); // waiting room: poll until the host decides
      } catch (e) {
        setError(errorMessage(e));
        setStage('prejoin');
      }
    },
    [id, inputs],
  );

  // While in the waiting room, ask again every 3 s; the server answers with a
  // grant once admitted, or an error if denied or the room was locked.
  useEffect(() => {
    if (stage !== 'waiting') return;
    const t = setInterval(async () => {
      try {
        const res = await api.join(id);
        if ('token' in res) {
          setGrant(res);
          setStage('connecting');
        }
      } catch (e) {
        setError(errorMessage(e));
        setStage('prejoin');
      }
    }, 3000);
    return () => clearInterval(t);
  }, [stage, id]);

  // Keep roles and room settings fresh while in the room.
  useEffect(() => {
    if (stage !== 'room') return;
    const t = setInterval(() => api.meeting(id).then(setMeeting).catch(() => undefined), 8000);
    return () => clearInterval(t);
  }, [stage, id]);

  const options = useMemo<RoomOptions>(
    () => ({
      adaptiveStream: ADAPTIVE,
      dynacast: true,
      videoCaptureDefaults: { deviceId: choices?.videoDeviceId || undefined, resolution: VideoPresets.h720.resolution },
      audioCaptureDefaults: { deviceId: choices?.audioDeviceId || undefined, echoCancellation: true, noiseSuppression: true },
      publishDefaults: SCREEN_PUBLISH,
    }),
    [choices],
  );

  const onDisconnected = useCallback(
    (reason?: DisconnectReason) => {
      setGrant(null);
      setStage(
        reason === DisconnectReason.PARTICIPANT_REMOVED
          ? 'removed'
          : reason === DisconnectReason.ROOM_DELETED
            ? 'ended'
            : reason === DisconnectReason.CLIENT_INITIATED
              ? 'left'
              : 'dropped',
      );
      // The host may have ended or cancelled the meeting; refresh its state.
      api.meeting(id).then(setMeeting).catch(() => undefined);
    },
    [id],
  );

  const phase = meeting ? meetingPhase(meeting, Date.now()) : null;

  if (grant && choices && (stage === 'connecting' || stage === 'room')) {
    return (
      <div className="meet" data-lk-theme="default">
        <LiveKitRoom
          serverUrl={grant.serverUrl}
          token={grant.token}
          connect
          audio={choices.audioEnabled}
          video={choices.videoEnabled}
          options={options}
          onConnected={() => setStage('room')}
          onDisconnected={onDisconnected}
          onError={(e) => setError(e.message)}
          onMediaDeviceFailure={(failure, kind) => setError(deviceFailureMessage(failure, kind))}
        >
          <div className="meet-bar">
            <Link to={`/meetings/${id}`} className="meet-title">
              {meeting?.title ?? 'ห้องประชุม'}
            </Link>
            {stage === 'connecting' && <span className="muted small">กำลังเชื่อมต่อ…</span>}
            {error && (
              <span className="error small" role="alert">
                {error}
              </span>
            )}
          </div>
          {meeting && (
            <Room
              meeting={meeting}
              me={user?.id ?? ''}
              isHost={isMeetingHost(meeting, user?.id)}
              onMeeting={setMeeting}
              onError={setError}
            />
          )}
        </LiveKitRoom>
      </div>
    );
  }

  return (
    <div className="meet prejoin-page" data-lk-theme="default">
      <div className="prejoin-head">
        <Link to={`/meetings/${id}`} className="btn ghost small">
          ← กลับ
        </Link>
        {meeting && (
          <div>
            <h1>{meeting.title}</h1>
            <p className="muted small">{formatRange(meeting.startAt, meeting.endAt)}</p>
          </div>
        )}
      </div>
      {stage === 'left' && <p className="notice">คุณออกจากห้องแล้ว เข้าร่วมใหม่ได้ด้านล่าง</p>}
      {stage === 'dropped' && <p className="notice warn">การเชื่อมต่อหลุด ตรวจสอบเครือข่ายแล้วกดเข้าร่วมอีกครั้ง</p>}
      {stage === 'removed' && <p className="notice warn">ผู้จัดเชิญคุณออกจากห้อง หรือคุณไม่มีสิทธิ์เข้าห้องนี้แล้ว</p>}
      {stage === 'ended' && <p className="notice">ผู้จัดจบการประชุมแล้ว</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {stage === 'waiting' ? (
        <div className="prejoin-box waiting">
          <p className="notice">กำลังรอผู้จัดอนุญาตให้เข้าห้อง… หน้านี้จะเข้าห้องให้อัตโนมัติเมื่อได้รับอนุญาต</p>
          <button className="btn ghost" onClick={() => setStage('prejoin')}>
            ยกเลิก
          </button>
        </div>
      ) : meeting && phase && !canJoin(phase) ? (
        <p className="notice">{phase === 'cancelled' ? 'การประชุมนี้ถูกยกเลิกแล้ว' : phase === 'ended' ? (meeting.roomClosed ? 'ผู้จัดจบการประชุมนี้แล้ว' : 'การประชุมนี้สิ้นสุดแล้ว') : 'ห้องประชุมจะเปิดก่อนเวลาเริ่ม 15 นาที'}</p>
      ) : (
        <div className="prejoin-box">
          <PreJoin
            defaults={{ username: user?.displayName ?? '', audioEnabled: false, videoEnabled: false, ...saved }}
            persistUserChoices={false}
            onSubmit={join}
            onError={(e) => {
              if (e.name === 'NotAllowedError' && inLine) setLineHelp(true);
              else if (e.name === 'NotAllowedError') {
                setRefused(true);
                setPermHelp(true);
              } else setError(deviceFailureMessage(e.name, undefined));
            }}
            joinLabel={stage === 'connecting' ? 'กำลังเข้าร่วม…' : 'เข้าร่วมประชุม'}
            micLabel="ไมโครโฟน"
            camLabel="กล้อง"
            userLabel="ชื่อ"
          />
          {(!inputs.camera || !inputs.mic) && (
            <p className="notice">
              {!inputs.camera && !inputs.mic
                ? 'ไม่พบไมโครโฟนและกล้องในเครื่องนี้ เข้าร่วมเพื่อดูและฟังได้'
                : !inputs.camera
                  ? 'ไม่พบกล้องในเครื่องนี้ เข้าร่วมด้วยเสียงได้ตามปกติ'
                  : 'ไม่พบไมโครโฟนในเครื่องนี้ ต่อไมค์หรือหูฟังแล้วโหลดหน้าใหม่'}
            </p>
          )}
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
          <p className="muted small">ไมค์และกล้องเริ่มปิดเสมอ (อนุญาตไว้ล่วงหน้าแล้ว) กดเปิดเพื่อทดสอบก่อนเข้าห้องหรือเปิดในห้องได้ทันที</p>
        </div>
      )}
    </div>
  );
}
