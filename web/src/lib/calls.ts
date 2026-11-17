// Helpers for voice/video calls from chat.

export type CallKind = 'audio' | 'video';
export type CallOutcome = 'completed' | 'declined' | 'cancelled' | 'missed';

const LABEL: Record<string, CallKind> = { โทรเสียง: 'audio', วิดีโอคอล: 'video' };

/**
 * The chat record the server writes when a call ends: a system message sent
 * by the caller, e.g. "โทรเสียง · 5:32" or "วิดีโอคอล · ไม่มีผู้รับสาย".
 */
export function callRecord(m: { type: string; senderId: string | null; body: string }): { kind: CallKind; outcome: CallOutcome; text: string } | null {
  if (m.type !== 'system' || !m.senderId) return null;
  const match = /^(โทรเสียง|วิดีโอคอล) · (.+)$/.exec(m.body);
  if (!match) return null;
  const rest = match[2];
  const outcome: CallOutcome = /^\d+:\d\d(:\d\d)?$/.test(rest) ? 'completed' : rest === 'ปฏิเสธสาย' ? 'declined' : rest === 'ยกเลิกการโทร' ? 'cancelled' : 'missed';
  return { kind: LABEL[match[1]], outcome, text: m.body };
}

/** 0:05, 12:34, 1:02:03 */
export function callLength(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

/** What the call screen says when a call has ended. */
export function endedText(outcome: string): string {
  switch (outcome) {
    case 'declined':
      return 'ปลายสายปฏิเสธ';
    case 'missed':
      return 'ไม่มีผู้รับสาย';
    case 'cancelled':
      return 'ยกเลิกการโทรแล้ว';
    default:
      return 'วางสายแล้ว';
  }
}

/** A soft repeating tone made in the browser (no audio file): ringing or ring-back. */
export function startTone(kind: 'ring' | 'ringback'): () => void {
  let ctx: AudioContext | null = null;
  let timer: number | undefined;
  try {
    ctx = new AudioContext();
    const beep = () => {
      if (!ctx) return;
      const pattern = kind === 'ring' ? [0, 0.35] : [0];
      for (const at of pattern) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = kind === 'ring' ? 880 : 440;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
        g.gain.exponentialRampToValueAtTime(kind === 'ring' ? 0.25 : 0.12, ctx.currentTime + at + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + (kind === 'ring' ? 0.3 : 1.0));
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + at);
        o.stop(ctx.currentTime + at + 1.1);
      }
    };
    beep();
    timer = window.setInterval(beep, kind === 'ring' ? 2000 : 3000);
  } catch {
    // No audio (blocked autoplay or old browser): the screen still shows the call.
  }
  return () => {
    if (timer) window.clearInterval(timer);
    void ctx?.close().catch(() => undefined);
    ctx = null;
  };
}
