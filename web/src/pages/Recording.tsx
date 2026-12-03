import { useCallback, useEffect, useRef, useState } from 'react';
import { useDataChannel, useRoomContext } from '@livekit/components-react';
import { RoomEvent, Track } from 'livekit-client';
import { saveBlob } from '../lib/download';
import { BarButton } from './RoomBar';
import { canRecord, RECORDING_BEAT_MS, RECORDING_STALE_MS, RECORDING_TOPIC, recordingFileName, startRecording, type Recorder, type RecordingNotice } from '../lib/recording';

const enc = new TextEncoder();
const dec = new TextDecoder();
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * "🔴 กำลังบันทึก" for everyone in the room (members and guests), from the
 * recorder's notices on the data channel. The recorder sees its own banner
 * through `self`.
 */
export function RecordingBanner({ self }: { self?: string }) {
  const room = useRoomContext();
  const [notice, setNotice] = useState<{ by: string; from: string; at: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  useDataChannel(RECORDING_TOPIC, (msg) => {
    try {
      const n = JSON.parse(dec.decode(msg.payload)) as RecordingNotice;
      const from = msg.from?.identity ?? '';
      if (n.on) setNotice({ by: n.by, from, at: Date.now() });
      else setNotice((cur) => (cur && cur.from === from ? null : cur));
    } catch {
      /* not ours */
    }
  });
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 5000);
    const gone = (p: { identity: string }) => setNotice((cur) => (cur && cur.from === p.identity ? null : cur));
    room.on(RoomEvent.ParticipantDisconnected, gone);
    return () => {
      window.clearInterval(t);
      room.off(RoomEvent.ParticipantDisconnected, gone);
    };
  }, [room]);
  const by = self ?? (notice && now - notice.at < RECORDING_STALE_MS ? notice.by : null);
  if (!by) return null;
  return (
    <div className="recording-banner" role="status" data-testid="recording-banner">
      <span className="rec-dot" aria-hidden /> กำลังบันทึกการประชุม{self ? ' (คุณเป็นผู้บันทึก)' : ` โดย ${by}`}
    </div>
  );
}

/**
 * Hosts: record the meeting on this computer. The file (meeting title and date)
 * goes to Downloads when recording stops, when the browser's "stop sharing" is
 * pressed, or when the host leaves the room.
 */
export function RecordButton({ title, date, myName, onRecording, onError }: { title: string; date: number; myName: string; onRecording: (on: boolean) => void; onError: (m: string) => void }) {
  const room = useRoomContext();
  const { send } = useDataChannel(RECORDING_TOPIC);
  const rec = useRef<Recorder | null>(null);
  const [since, setSince] = useState(0);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  const announce = useCallback((on: boolean) => send(enc.encode(JSON.stringify({ on, by: myName } satisfies RecordingNotice)), { reliable: true, topic: RECORDING_TOPIC }).catch(() => undefined), [send, myName]);

  const finish = useCallback(async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    setSince(0);
    onRecording(false);
    void announce(false);
    const { blob, ext } = await r.stop();
    if (blob.size) await saveBlob(blob, recordingFileName(title, date, ext));
  }, [announce, date, onRecording, title]);

  // While recording: repeat the notice for people who join later, tick the clock, ask before closing the tab.
  useEffect(() => {
    if (!since) return;
    void announce(true);
    const beat = window.setInterval(() => void announce(true), RECORDING_BEAT_MS);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);
    return () => {
      window.clearInterval(beat);
      window.clearInterval(tick);
      window.removeEventListener('beforeunload', guard);
    };
  }, [since, announce]);
  // Leaving the room (or the page) saves what was recorded.
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => () => void finishRef.current(), []);

  async function start() {
    if (!window.confirm('เริ่มบันทึกการประชุม?\n\n• ทุกคนในห้องจะเห็นป้าย "กำลังบันทึก"\n• เบราว์เซอร์จะถามให้เลือกแท็บนี้ และติ๊ก "แชร์เสียงของแท็บ" เพื่อให้ได้เสียงทุกคน\n• ต้องเปิดหน้าประชุมนี้ไว้จนจบ ไฟล์จะลงโฟลเดอร์ Downloads ของเครื่องนี้เมื่อกดหยุด')) return;
    setBusy(true);
    try {
      const r = await startRecording(() => room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack);
      rec.current = r;
      r.onEnded(() => void finish());
      setSince(Date.now());
      setNow(Date.now());
      onRecording(true);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotAllowedError') return; // the person cancelled the browser's prompt
      onError(e instanceof Error ? e.message : 'เริ่มบันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  }

  const icon = <span className="rec-icon" aria-hidden />;
  if (!canRecord()) {
    return <BarButton icon={icon} label="บันทึก" disabled title="บันทึกได้บนคอมพิวเตอร์ (Chrome / Edge)" />;
  }
  return since ? (
    <button className="lk-button bar-btn rec-on" onClick={() => void finish()} aria-label="หยุดบันทึกและบันทึกไฟล์" title="หยุดบันทึกและบันทึกไฟล์">
      <span className="rec-dot" aria-hidden /> <span className="bar-label md">หยุดบันทึก</span> {clock(Math.floor((now - since) / 1000))}
    </button>
  ) : (
    <BarButton icon={icon} label="บันทึก" title="บันทึกการประชุม" disabled={busy} onClick={() => void start()} />
  );
}
