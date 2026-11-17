import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Video, VideoOff } from 'lucide-react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { LiveKitRoom, RoomAudioRenderer, VideoTrack, isTrackReference, useLocalParticipant, useRemoteParticipants, useTracks } from '@livekit/components-react';
import { Track, type RoomOptions } from 'livekit-client';
import { calls, errorMessage, type Call, type JoinGrant } from '../lib/api';
import { callLength, endedText, startTone } from '../lib/calls';
import { deviceFailureMessage } from '../lib/devices';
import { subscribe } from '../lib/realtime';
import { useSession } from '../lib/session';
import { Avatar } from './Avatar';

const roomOptions: RoomOptions = { adaptiveStream: true, dynacast: true };

/**
 * A voice or video call from chat, full screen. The caller arrives here with
 * the grant from starting the call; someone answering arrives with ?answer=1.
 */
export function CallPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useSession();
  const passed = location.state as { call: Call; grant: JoinGrant } | null;
  const [call, setCall] = useState<Call | null>(passed?.call ?? null);
  const [grant, setGrant] = useState<JoinGrant | null>(passed?.grant ?? null);
  const [ended, setEnded] = useState<string | null>(null);
  const [error, setError] = useState('');
  const left = useRef(false);
  const embed = params.get('embed') === '1' ? '?embed=1' : '';

  useEffect(() => {
    if (passed?.grant) return;
    calls
      .accept(id)
      .then((r) => {
        setCall(r.call);
        setGrant(r.grant);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [id, passed?.grant]);

  useEffect(
    () =>
      subscribe((ev) => {
        if (ev.type !== 'call.updated') return;
        const c = ev.data as Call;
        if (c.id !== id) return;
        setCall(c);
        if (c.status === 'ended') setEnded(c.outcome || 'completed');
      }),
    [id],
  );

  // Closing the tab or app counts as hanging up.
  useEffect(() => {
    const bye = () => {
      if (!left.current) calls.leaveOnUnload(id);
    };
    window.addEventListener('pagehide', bye);
    return () => window.removeEventListener('pagehide', bye);
  }, [id]);

  const finish = useCallback(() => {
    navigate(call ? `/chats/${call.conversationId}${embed}` : `/chats${embed}`, { replace: true });
  }, [navigate, call, embed]);

  const hangUp = useCallback(async () => {
    left.current = true;
    await calls.leave(id).catch(() => undefined);
    finish();
  }, [id, finish]);

  // After the other side hangs up, show how it ended for a moment.
  useEffect(() => {
    if (!ended) return;
    left.current = true;
    const t = window.setTimeout(finish, 1800);
    return () => window.clearTimeout(t);
  }, [ended, finish]);

  if (error) {
    return (
      <div className="call-page" data-lk-theme="default">
        <div className="call-center">
          <p className="call-status">{error}</p>
          <button className="btn" onClick={finish}>
            กลับไปแชต
          </button>
        </div>
      </div>
    );
  }
  if (!call || !grant) {
    return (
      <div className="call-page">
        <div className="call-center">
          <p className="call-status">กำลังเชื่อมต่อ…</p>
        </div>
      </div>
    );
  }
  return (
    <div className="call-page" data-lk-theme="default">
      <LiveKitRoom
        serverUrl={grant.serverUrl}
        token={grant.token}
        connect
        audio
        video={call.kind === 'video'}
        options={roomOptions}
        onError={(e) => setError(e.message)}
        onMediaDeviceFailure={(failure, kind) => setError(deviceFailureMessage(failure, kind))}
        className="call-room"
      >
        <RoomAudioRenderer />
        <CallStage call={call} me={user?.id ?? ''} ended={ended} onHangUp={hangUp} />
      </LiveKitRoom>
    </div>
  );
}

function useTicker(on: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

function CallStage({ call, me, ended, onHangUp }: { call: Call; me: string; ended: string | null; onHangUp: () => void }) {
  const remote = useRemoteParticipants();
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
  const cameras = useTracks([{ source: Track.Source.Camera, withPlaceholder: false }]).filter(isTrackReference);
  const remoteVideo = cameras.find((t) => !t.participant.isLocal && !t.publication.isMuted);
  const localVideo = cameras.find((t) => t.participant.isLocal && !t.publication.isMuted);
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  const talking = remote.length > 0;
  const now = useTicker(talking && !ended);

  useEffect(() => {
    if (talking && !connectedAt) setConnectedAt(call.answeredAt ?? Date.now());
  }, [talking, connectedAt, call.answeredAt]);

  const waiting = !talking && !call.answeredAt && !ended && call.callerId === me;
  useEffect(() => (waiting ? startTone('ringback') : undefined), [waiting]);

  const others = call.members.filter((m) => m.userId !== me);
  const title = call.isGroup ? call.conversationName : others[0]?.displayName ?? 'การโทร';
  const status = ended
    ? endedText(ended)
    : talking
      ? callLength(now - (connectedAt ?? now))
      : waiting
        ? call.kind === 'video'
          ? 'กำลังโทรวิดีโอ…'
          : 'กำลังโทร…'
        : 'กำลังเชื่อมต่อ…';

  return (
    <>
      {remoteVideo ? (
        <VideoTrack trackRef={remoteVideo} className="call-remote-video" />
      ) : (
        <div className="call-center">
          {call.isGroup && talking ? (
            <div className="call-people">
              {remote.map((p) => (
                <span key={p.identity} className="call-person">
                  <Avatar name={p.name || p.identity} />
                  {p.name || p.identity}
                </span>
              ))}
            </div>
          ) : (
            <div className={'call-avatar' + (waiting ? ' ringing' : '')}>
              <Avatar name={title} group={call.isGroup} />
            </div>
          )}
        </div>
      )}
      <div className="call-top">
        <h1>{title}</h1>
        <p className="call-status" aria-live="polite">
          {status}
        </p>
      </div>
      {localVideo && <VideoTrack trackRef={localVideo} className="call-self-video" />}
      <div className="call-controls">
        <span className="call-action">
          <button
            className={'call-btn' + (isMicrophoneEnabled ? '' : ' off')}
            aria-label={isMicrophoneEnabled ? 'ปิดไมค์' : 'เปิดไมค์'}
            aria-pressed={!isMicrophoneEnabled}
            onClick={() => void localParticipant.setMicrophoneEnabled(!isMicrophoneEnabled)}
            disabled={!!ended}
          >
            {isMicrophoneEnabled ? <Mic size={24} aria-hidden /> : <MicOff size={24} aria-hidden />}
          </button>
          {isMicrophoneEnabled ? 'ปิดเสียง' : 'เปิดเสียง'}
        </span>
        <span className="call-action">
          <button
            className={'call-btn' + (isCameraEnabled ? ' on' : '')}
            aria-label={isCameraEnabled ? 'ปิดกล้อง' : 'เปิดกล้อง'}
            onClick={() => void localParticipant.setCameraEnabled(!isCameraEnabled)}
            disabled={!!ended}
          >
            {isCameraEnabled ? <Video size={24} aria-hidden /> : <VideoOff size={24} aria-hidden />}
          </button>
          กล้อง
        </span>
        <span className="call-action">
          <button className="call-btn hangup" aria-label="วางสาย" onClick={onHangUp} disabled={!!ended}>
            <PhoneOff size={26} aria-hidden />
          </button>
          วางสาย
        </span>
      </div>
    </>
  );
}
