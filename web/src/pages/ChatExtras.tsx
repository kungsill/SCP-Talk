import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Mic, Plus, SendHorizontal, Trash2, X } from 'lucide-react';
import { chat, errorMessage, type Poll } from '../lib/api';
import { subscribe } from '../lib/realtime';

// Voice messages, polls and "typing…" for chats.

const MAX_VOICE_MS = 5 * 60_000;

function voiceMime(): string {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return types.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ?? '';
}

const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/** Records a voice message: tap the mic, talk, tap ■ to send (or 🗑 to drop). */
export function VoiceRecorder({ disabled, onRecorded, onError, onRecording }: { disabled?: boolean; onRecorded: (f: File) => void; onError: (m: string) => void; onRecording?: (on: boolean) => void }) {
  const [rec, setRec] = useState<{ r: MediaRecorder; started: number } | null>(null);
  const [now, setNow] = useState(Date.now());
  const chunks = useRef<Blob[]>([]);
  const drop = useRef(false);

  useEffect(() => {
    onRecording?.(!!rec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rec]);

  useEffect(() => {
    if (!rec) return;
    const id = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() - rec.started > MAX_VOICE_MS) rec.r.stop();
    }, 250);
    return () => window.clearInterval(id);
  }, [rec]);

  async function start() {
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      onError('เบราว์เซอร์นี้อัดเสียงไม่ได้ ลองใช้ Chrome หรือ Safari รุ่นใหม่');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = voiceMime();
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      chunks.current = [];
      drop.current = false;
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setRec(null);
        if (drop.current || !chunks.current.length) return;
        const mime = (r.mimeType || type || 'audio/webm').split(';')[0];
        const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
        const stamp = new Date().toLocaleString('sv-SE').replace(/[: ]/g, '-');
        onRecorded(new File(chunks.current, `ข้อความเสียง-${stamp}.${ext}`, { type: mime }));
      };
      r.start(250);
      setRec({ r, started: Date.now() });
      setNow(Date.now());
    } catch (e) {
      const name = (e as DOMException)?.name;
      onError(name === 'NotAllowedError' ? 'ไม่ได้รับอนุญาตให้ใช้ไมโครโฟน กดไอคอนที่ช่องที่อยู่เว็บเพื่ออนุญาต' : 'เปิดไมโครโฟนไม่ได้');
    }
  }

  if (!rec)
    return (
      <button type="button" className="icon-btn" onClick={() => void start()} disabled={disabled} title="ข้อความเสียง" aria-label="อัดข้อความเสียง">
        <Mic size={20} aria-hidden />
      </button>
    );
  return (
    <span className="voice-rec" role="status" aria-label="กำลังอัดเสียง">
      <button
        type="button"
        className="icon-btn voice-cancel"
        aria-label="ยกเลิกข้อความเสียง"
        title="ยกเลิก (ไม่ส่ง)"
        onClick={() => {
          drop.current = true;
          rec.r.stop();
        }}
      >
        <Trash2 size={19} aria-hidden />
      </button>
      <span className="voice-live">
        <span className="voice-dot" aria-hidden />
        <span className="voice-time">{mmss(now - rec.started)}</span>
        <span className="voice-hint">กำลังอัดเสียง…</span>
      </span>
      <button type="button" className="send-btn voice-send" aria-label="ส่งข้อความเสียง" title="ส่งข้อความเสียง" onClick={() => rec.r.stop()}>
        <SendHorizontal size={20} aria-hidden />
      </button>
    </span>
  );
}

/** A voice (or any audio) message: plays in place. */
function audioType(mime: string, name: string): string {
  if (mime.startsWith('audio/')) return mime;
  if (mime.startsWith('video/')) return mime.replace('video/', 'audio/');
  return name.endsWith('.m4a') ? 'audio/mp4' : name.endsWith('.ogg') ? 'audio/ogg' : 'audio/webm';
}

export function AudioMessage({ id, name, mime = '' }: { id: string; name: string; mime?: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let u = '';
    chat
      .fileBlob(id)
      // Older voice notes were stored as video/webm; play them as audio.
      .then((b) => setUrl((u = URL.createObjectURL(new Blob([b], { type: audioType(mime, name) })))))
      .catch(() => setUrl(''));
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [id, mime, name]);
  return url ? <audio className="voice-msg" controls preload="metadata" src={url} aria-label={name} /> : <span className="muted small">กำลังโหลดเสียง…</span>;
}

/** A recorded voice note (also older ones saved as video/webm). */
export function isVoice(f: { name: string; mime: string }): boolean {
  return f.mime.startsWith('audio/') || f.name.startsWith('ข้อความเสียง-');
}

/** A video in the chat: its thumbnail first; tapped, it opens in the viewer (onOpen) or plays right here. */
export function VideoMessage({ id, name, size, mime, thumbId, onOpen }: { id: string; name: string; size: number; mime: string; thumbId?: string; onOpen?: () => void }) {
  const [url, setUrl] = useState('');
  const [poster, setPoster] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  useEffect(() => {
    if (!thumbId) return;
    let live = true;
    let u = '';
    chat
      .fileBlob(thumbId)
      .then((b) => live && setPoster((u = URL.createObjectURL(new Blob([b], { type: 'image/jpeg' })))))
      .catch(() => undefined);
    return () => {
      live = false;
      if (u) URL.revokeObjectURL(u);
    };
  }, [thumbId]);
  if (url) return <video className="video-msg" controls autoPlay playsInline preload="metadata" poster={poster || undefined} src={url} aria-label={name} />;
  const play = () => {
    if (onOpen) return onOpen();
    setState('loading');
    chat
      .fileBlob(id)
      .then((b) => setUrl(URL.createObjectURL(new Blob([b], { type: mime }))))
      .catch(() => setState('error'));
  };
  const sizeText = `${(size / 1048576).toFixed(size < 1048576 ? 2 : 1)} MB`;
  const icon = <span className="video-play" aria-hidden>{state === 'loading' ? <span className="spinner" /> : '▶'}</span>;
  if (poster)
    return (
      <button type="button" className="video-thumb" disabled={state === 'loading'} onClick={play} aria-label={'เล่นวิดีโอ ' + name}>
        <img src={poster} alt="" />
        {icon}
        <span className="video-badge">{state === 'error' ? 'เปิดไม่ได้ แตะลองใหม่' : state === 'loading' ? 'กำลังโหลด…' : sizeText}</span>
      </button>
    );
  return (
    <button type="button" className="video-card" disabled={state === 'loading'} onClick={play} aria-label={'เล่นวิดีโอ ' + name}>
      {icon}
      <span className="video-info">
        <span className="ellipsis">{name}</span>
        <span className="small">{state === 'error' ? 'เปิดวิดีโอไม่ได้ แตะเพื่อลองใหม่' : state === 'loading' ? 'กำลังโหลด…' : `วิดีโอ · ${sizeText}`}</span>
      </span>
    </button>
  );
}

/** Throttled "I am typing" sender for the composer. */
export function useTypingSender(convId: string) {
  const last = useRef(0);
  return () => {
    const t = Date.now();
    if (t - last.current < 3000) return;
    last.current = t;
    void chat.typing(convId).catch(() => undefined);
  };
}

/** Names of people typing in this chat now (each shown for 5 seconds). */
export function useTyping(convId: string): string[] {
  const [who, setWho] = useState<Record<string, { name: string; until: number }>>({});
  useEffect(() => {
    setWho({});
    const off = subscribe((ev) => {
      const d = ev.data as { conversationId?: string; userId?: string; name?: string } | null;
      if (d?.conversationId !== convId) return;
      if (ev.type === 'typing' && d.userId) setWho((w) => ({ ...w, [d.userId!]: { name: d.name ?? '', until: Date.now() + 5000 } }));
      if (ev.type === 'message.new') {
        const sender = (ev.data as { senderId?: string }).senderId;
        if (sender) setWho((w) => Object.fromEntries(Object.entries(w).filter(([k]) => k !== sender)));
      }
    });
    const tick = window.setInterval(() => setWho((w) => Object.fromEntries(Object.entries(w).filter(([, v]) => v.until > Date.now()))), 1000);
    return () => {
      off();
      window.clearInterval(tick);
    };
  }, [convId]);
  return Object.values(who).map((v) => v.name);
}

export function TypingLine({ names }: { names: string[] }) {
  if (!names.length) return null;
  const text = names.length === 1 ? `${names[0]} กำลังพิมพ์…` : names.length === 2 ? `${names[0]} และ ${names[1]} กำลังพิมพ์…` : `${names.length} คนกำลังพิมพ์…`;
  return (
    <div className="typing-line" aria-live="polite">
      <span className="typing-dots" aria-hidden>
        <i />
        <i />
        <i />
      </span>
      {text}
    </div>
  );
}

/** The poll a message shows: vote, see counts (and who, unless anonymous), close. */
export function PollCard({ pollId }: { pollId: string }) {
  const [poll, setPoll] = useState<Poll | null>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [showVoters, setShowVoters] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const load = () =>
      chat
        .poll(pollId)
        .then((p) => {
          setPoll(p);
          setPick(p.options.filter((o) => o.mine).map((o) => o.id));
        })
        .catch((e) => setError(errorMessage(e)));
    load();
    return subscribe((ev) => {
      if (ev.type === 'poll.updated' && (ev.data as { pollId?: string })?.pollId === pollId) load();
    });
  }, [pollId]);
  if (error) return <p className="error small">{error}</p>;
  if (!poll) return <span className="muted small">กำลังโหลดโหวต…</span>;
  const total = Math.max(1, poll.options.reduce((n, o) => n + o.count, 0));
  const voted = poll.options.some((o) => o.mine);
  async function run(fn: () => Promise<Poll>) {
    setError('');
    try {
      const p = await fn();
      setPoll(p);
      setPick(p.options.filter((o) => o.mine).map((o) => o.id));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  const toggle = (id: string) => setPick((p) => (poll.multiple ? (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]) : [id]));
  return (
    <div className="poll-card">
      <strong className="poll-q">📊 {poll.question}</strong>
      <span className="muted small">
        {poll.multiple ? 'เลือกได้หลายข้อ' : 'เลือกได้ข้อเดียว'}
        {poll.anonymous && ' · ไม่เปิดเผยชื่อ'}
        {poll.closed && ' · ปิดแล้ว'} · ผู้โหวต {poll.voters} คน
      </span>
      {poll.options.map((o) => (
        <label key={o.id} className={'poll-opt' + (o.mine ? ' mine' : '')}>
          {!poll.closed && <input type={poll.multiple ? 'checkbox' : 'radio'} name={'poll-' + poll.id} checked={pick.includes(o.id)} onChange={() => toggle(o.id)} />}
          <span className="poll-bar" style={{ width: `${(o.count / total) * 100}%` }} aria-hidden />
          <span className="grow poll-text">{o.text}</span>
          <span className="poll-count">{o.count}</span>
          {showVoters && !!o.voters?.length && <span className="poll-voters small">{o.voters.map((v) => v.name).join(', ')}</span>}
        </label>
      ))}
      <div className="row-form wrap">
        {!poll.closed && (
          <button type="button" className="btn primary small" disabled={!pick.length} onClick={() => void run(() => chat.vote(poll.id, pick))}>
            {voted ? 'เปลี่ยนคำตอบ' : 'โหวต'}
          </button>
        )}
        {!poll.closed && voted && (
          <button type="button" className="btn ghost small" onClick={() => void run(() => chat.vote(poll.id, []))}>
            ยกเลิกโหวต
          </button>
        )}
        {!poll.anonymous && poll.voters > 0 && (
          <button type="button" className="btn ghost small" onClick={() => setShowVoters(!showVoters)}>
            {showVoters ? 'ซ่อนชื่อ' : 'ดูว่าใครโหวต'}
          </button>
        )}
        {poll.canClose && (
          <button type="button" className="btn ghost small" onClick={() => window.confirm('ปิดโหวตนี้? หลังปิดแล้วจะโหวตเพิ่มไม่ได้') && void run(() => chat.closePoll(poll.id))}>
            ปิดโหวต
          </button>
        )}
      </div>
    </div>
  );
}

/** Make a poll in this chat. */
export function PollCreate({ convId, onClose, onError }: { convId: string; onClose: () => void; onError: (m: string) => void }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [busy, setBusy] = useState(false);
  const filled = options.map((o) => o.trim()).filter(Boolean);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await chat.createPoll(convId, { question: question.trim(), options: filled, multiple, anonymous });
      onClose();
    } catch (err) {
      onError(errorMessage(err));
      setBusy(false);
    }
  }
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog card form" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label="สร้างโหวต">
        <header>
          <h2>สร้างโหวต</h2>
          <button type="button" className="icon-btn" aria-label="ปิด" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <label>
          คำถาม
          <input required maxLength={300} value={question} placeholder="เช่น ประชุมวันไหนดี" onChange={(e) => setQuestion(e.target.value)} autoFocus />
        </label>
        {options.map((o, i) => (
          <div key={i} className="row-form">
            <input
              maxLength={100}
              value={o}
              placeholder={`ตัวเลือก ${i + 1}`}
              onChange={(e) => setOptions(options.map((x, j) => (j === i ? e.target.value : x)))}
              aria-label={`ตัวเลือก ${i + 1}`}
            />
            {options.length > 2 && (
              <button type="button" className="icon-btn" aria-label="ลบตัวเลือก" onClick={() => setOptions(options.filter((_, j) => j !== i))}>
                <X size={16} aria-hidden />
              </button>
            )}
          </div>
        ))}
        {options.length < 10 && (
          <button type="button" className="btn ghost small" onClick={() => setOptions([...options, ''])}>
            <Plus size={16} aria-hidden /> เพิ่มตัวเลือก
          </button>
        )}
        <label className="check">
          <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} /> เลือกได้หลายข้อ
        </label>
        <label className="check">
          <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} /> ไม่เปิดเผยชื่อผู้โหวต
        </label>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={busy || !question.trim() || filled.length < 2}>
            สร้างโหวต
          </button>
        </div>
      </form>
    </div>
  );
}
