import { useCallback, useEffect, useRef, useState } from 'react';
import { useDataChannel, useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { Captions as CaptionsIcon, CaptionsOff } from 'lucide-react';
import { ApiError } from '../lib/api';

// Live speech-to-text for the meeting record. Each person's browser turns only
// its own microphone into text (Web Speech API, Thai), and only while that mic
// is on; finished sentences go to the server (for the meeting page and the
// person's AI app) and to everyone in the room as captions. The organizer can
// switch it off for the room; each person can stop their own.
// Nothing happens, and nothing shows, until someone invited has connected their
// own AI app (aiLinked): the text is for that app.

export const CAPTION_TOPIC = 'scp-caption';

type CaptionMsg = { kind: 'line'; name: string; text: string; at: number } | { kind: 'room'; transcribe: boolean };

interface Line {
  id: number;
  name: string;
  text: string;
  shownAt: number;
}

interface SpeechAlternative {
  transcript: string;
}
interface SpeechResult {
  isFinal: boolean;
  0: SpeechAlternative;
}
interface SpeechEvent {
  resultIndex: number;
  results: ArrayLike<SpeechResult>;
}
interface Recognizer {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: SpeechEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognizerCtor = new () => Recognizer;

function recognizerCtor(): RecognizerCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognizerCtor; webkitSpeechRecognition?: RecognizerCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Phones and tablets: their speech recognition takes the microphone away from the call. */
function onPhone(): boolean {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
}

export function speechSupport(): 'ok' | 'phone' | 'browser' {
  if (onPhone()) return 'phone';
  return recognizerCtor() ? 'ok' : 'browser';
}

const MINE_KEY = 'scp-caption-mine';
const SHOW_MS = 9000;
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Tell everyone in the room that the organizer switched transcription on or off. */
export function useAnnounceTranscribe() {
  const { send } = useDataChannel(CAPTION_TOPIC);
  return useCallback(
    (on: boolean) => send(enc.encode(JSON.stringify({ kind: 'room', transcribe: on } satisfies CaptionMsg)), { reliable: true, topic: CAPTION_TOPIC }).catch(() => undefined),
    [send],
  );
}

export function Captions({ transcribe, aiLinked, say }: { transcribe: boolean; aiLinked: boolean; say: (text: string, at: number) => Promise<unknown> }) {
  const room = useRoomContext();
  const { isMicrophoneEnabled } = useLocalParticipant();
  const support = speechSupport();
  const [roomOn, setRoomOn] = useState(transcribe);
  useEffect(() => setRoomOn(transcribe), [transcribe]);
  const [mine, setMine] = useState(() => sessionStorage.getItem(MINE_KEY) !== 'off');
  const [show, setShow] = useState(true);
  const [lines, setLines] = useState<Line[]>([]);
  const [interim, setInterim] = useState('');
  const [problem, setProblem] = useState('');
  const nextId = useRef(1);
  const [, tick] = useState(0);

  const add = useCallback((name: string, text: string) => {
    const id = nextId.current++;
    setLines((l) => [...l.slice(-5), { id, name, text, shownAt: Date.now() }]);
  }, []);
  // Old captions fade out.
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const { send } = useDataChannel(CAPTION_TOPIC, (msg) => {
    try {
      const m = JSON.parse(dec.decode(msg.payload)) as CaptionMsg;
      if (m.kind === 'line' && typeof m.text === 'string') add(m.name || msg.from?.name || 'ผู้เข้าร่วม', m.text.slice(0, 500));
      if (m.kind === 'room') setRoomOn(!!m.transcribe);
    } catch {
      /* not ours */
    }
  });

  const active = roomOn && aiLinked && mine && isMicrophoneEnabled && support === 'ok' && !problem;
  const sayRef = useRef(say);
  sayRef.current = say;

  useEffect(() => {
    if (!active) {
      setInterim('');
      return;
    }
    const Ctor = recognizerCtor();
    if (!Ctor) return;
    let stopped = false;
    let rec: Recognizer | null = null;
    let startedAt = 0;
    let fails = 0;
    const myName = room.localParticipant.name || 'ฉัน';
    const start = () => {
      if (stopped) return;
      rec = new Ctor();
      rec.lang = 'th-TH';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (e) => {
        fails = 0;
        let partial = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          const text = r[0].transcript.trim();
          if (!text) continue;
          if (!startedAt) startedAt = Date.now();
          if (r.isFinal) {
            const at = startedAt;
            startedAt = 0;
            add(myName, text);
            void send(enc.encode(JSON.stringify({ kind: 'line', name: myName, text, at } satisfies CaptionMsg)), { reliable: true, topic: CAPTION_TOPIC }).catch(() => undefined);
            void sayRef.current(text, at).catch((err) => {
              if (err instanceof ApiError && err.status === 409) setRoomOn(false);
            });
          } else partial += text + ' ';
        }
        setInterim(partial.trim());
      };
      rec.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          stopped = true;
          setProblem('เบราว์เซอร์ไม่อนุญาตให้ถอดเสียง');
        } else if (e.error === 'language-not-supported') {
          stopped = true;
          setProblem('เบราว์เซอร์นี้ถอดเสียงภาษาไทยไม่ได้');
        } else fails++;
      };
      // Recognition stops by itself after silence or a network hiccup: start again.
      rec.onend = () => {
        if (stopped) return;
        if (fails > 8) {
          setProblem('ถอดเสียงไม่ได้ (ต่อบริการแปลงเสียงไม่ได้)');
          return;
        }
        setTimeout(start, fails ? Math.min(5000, 400 * fails) : 250);
      };
      try {
        rec.start();
      } catch {
        fails++;
      }
    };
    start();
    return () => {
      stopped = true;
      setInterim('');
      try {
        rec?.abort();
      } catch {
        /* already stopped */
      }
    };
  }, [active, add, room, send]);

  if (!roomOn || !aiLinked) return null;
  const now = Date.now();
  const recent = lines.filter((l) => now - l.shownAt < SHOW_MS).slice(-3);
  const status =
    support === 'phone'
      ? 'มือถือถอดเสียงของคุณไม่ได้ (ใช้คอมพิวเตอร์)'
      : support === 'browser'
        ? 'เบราว์เซอร์นี้ถอดเสียงไม่ได้ (ใช้ Chrome หรือ Edge)'
        : problem
          ? problem
          : !mine
            ? 'คุณหยุดถอดเสียงของตัวเองไว้'
            : isMicrophoneEnabled
              ? 'กำลังถอดเสียงของคุณ'
              : 'ปิดไมค์อยู่ ไม่ถอดเสียง';

  return (
    <>
      <div className="caption-status" role="status">
        <span className={'caption-dot' + (active ? ' on' : '')} aria-hidden />
        <span className="caption-text">
          <span className="cap-long">ถอดเสียงเป็นข้อความเพื่อสรุปการประชุม · </span>
          {status}
        </span>
        {support === 'ok' && !problem && (
          <button
            type="button"
            className="lk-button small"
            onClick={() => {
              sessionStorage.setItem(MINE_KEY, mine ? 'off' : 'on');
              setMine(!mine);
            }}
          >
            {mine ? 'หยุดถอดเสียงของฉัน' : 'ถอดเสียงของฉัน'}
          </button>
        )}
        <button type="button" className="lk-button small" aria-pressed={show} onClick={() => setShow(!show)} aria-label={show ? 'ซ่อนคำบรรยาย' : 'คำบรรยาย'} title={show ? 'ซ่อนคำบรรยาย' : 'แสดงคำบรรยาย'}>
          {show ? <CaptionsOff size={15} aria-hidden /> : <CaptionsIcon size={15} aria-hidden />} <span className="cap-long">{show ? 'ซ่อนคำบรรยาย' : 'คำบรรยาย'}</span>
        </button>
      </div>
      {show && (recent.length > 0 || interim) && (
        <div className="captions" aria-live="polite">
          {recent.map((l) => (
            <p key={l.id}>
              <strong>{l.name}:</strong> {l.text}
            </p>
          ))}
          {interim && (
            <p className="interim">
              <strong>{room.localParticipant.name || 'ฉัน'}:</strong> {interim}
            </p>
          )}
        </div>
      )}
    </>
  );
}
