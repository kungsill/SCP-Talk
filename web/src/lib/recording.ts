// Meeting recording in the browser of the host who presses "บันทึก": the
// meeting tab (picture + everyone's sound) plus the host's own microphone,
// saved as a file on that computer (Downloads). Nothing goes to the server.

import { safeFileName } from './download';

/** Data-channel topic that tells everyone in the room a recording is on. */
export const RECORDING_TOPIC = 'scp-recording';
/** The recorder repeats its notice this often, so people who join later see it. */
export const RECORDING_BEAT_MS = 10_000;
/** A notice older than this (the recorder vanished) no longer shows. */
export const RECORDING_STALE_MS = 25_000;

export interface RecordingNotice {
  on: boolean;
  by: string;
}

/** "ประชุมกรรมการบริหาร 2569-11-27.mp4": meeting title and its date (Buddhist year, Bangkok). */
export function recordingFileName(title: string, at: number, ext: string): string {
  const d = new Date(at + 7 * 3600_000);
  const date = `${d.getUTCFullYear() + 543}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  return safeFileName(`${title.trim() || 'การประชุม'} ${date}`) + '.' + ext;
}

/** The best format this browser can record: MP4 where it can (opens anywhere), else WebM. */
export function pickRecordingFormat(supported: (mime: string) => boolean): { mime: string; ext: string } | null {
  const options: [string, string][] = [
    ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9,opus', 'webm'],
    ['video/webm;codecs=vp8,opus', 'webm'],
    ['video/webm', 'webm'],
  ];
  for (const [mime, ext] of options) if (supported(mime)) return { mime, ext };
  return null;
}

/** Whether this device can record a meeting (desktop Chrome/Edge/Firefox; not phones). */
export function canRecord(): boolean {
  return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function';
}

export interface Recorder {
  /** Stops and hands back the file (also called when the tab sharing is stopped from the browser bar). */
  stop: () => Promise<{ blob: Blob; ext: string }>;
  /** The browser's "stop sharing" bar ended it: fires once with the file. */
  onEnded: (fn: () => void) => void;
}

/**
 * Starts recording the meeting tab. The browser asks which tab to share (this
 * one is offered first) and to share its sound. `mic` is the host's own
 * microphone track in the meeting, mixed in because a tab does not hear itself.
 */
export async function startRecording(mic: () => MediaStreamTrack | undefined): Promise<Recorder> {
  const format = pickRecordingFormat((m) => MediaRecorder.isTypeSupported(m));
  if (!format) throw new Error('เบราว์เซอร์นี้บันทึกวิดีโอไม่ได้ ลองใช้ Chrome หรือ Edge บนคอมพิวเตอร์');
  const screen = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: 15 },
    audio: true,
    // Chrome: offer this tab first, keep the choice on this tab.
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
    surfaceSwitching: 'exclude',
  } as DisplayMediaStreamOptions);

  // Mix the tab's sound (everyone else) with my microphone.
  const audio = new AudioContext();
  const mixed = audio.createMediaStreamDestination();
  if (screen.getAudioTracks().length) audio.createMediaStreamSource(new MediaStream(screen.getAudioTracks())).connect(mixed);
  let micSource: MediaStreamAudioSourceNode | null = null;
  let micTrack: MediaStreamTrack | undefined;
  const followMic = () => {
    const t = mic();
    if (t === micTrack) return;
    micSource?.disconnect();
    micSource = null;
    micTrack = t;
    if (t) {
      micSource = audio.createMediaStreamSource(new MediaStream([t]));
      micSource.connect(mixed);
    }
  };
  followMic();
  const micTimer = window.setInterval(followMic, 2000); // a new microphone or one turned on later

  const stream = new MediaStream([...screen.getVideoTracks(), ...mixed.stream.getAudioTracks()]);
  const rec = new MediaRecorder(stream, { mimeType: format.mime, videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 128_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.start(1000);

  let done: Promise<{ blob: Blob; ext: string }> | null = null;
  let ended: (() => void) | null = null;
  const stop = () =>
    (done ??= new Promise((resolve) => {
      rec.onstop = () => {
        window.clearInterval(micTimer);
        screen.getTracks().forEach((t) => t.stop());
        void audio.close();
        resolve({ blob: new Blob(chunks, { type: format.mime.split(';')[0] }), ext: format.ext });
      };
      if (rec.state !== 'inactive') rec.stop();
      else rec.onstop?.(new Event('stop'));
    }));
  screen.getVideoTracks()[0]?.addEventListener('ended', () => ended?.());
  return { stop, onEnded: (fn) => (ended = fn) };
}
