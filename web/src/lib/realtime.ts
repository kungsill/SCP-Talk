// Realtime events from the SCP server WebSocket (/ws), shared by the whole page.
// Reconnects with backoff and a fresh access token; listeners resync on reconnect.
import { freshAccessToken } from './api';

export interface RealtimeEvent {
  type: string;
  data: unknown;
}

type Listener = (ev: RealtimeEvent) => void;

const listeners = new Set<Listener>();
let socket: WebSocket | null = null;
let attempts = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let ping: ReturnType<typeof setInterval> | null = null;
let wanted = 0;

async function connect() {
  if (socket || wanted === 0) return;
  const token = await freshAccessToken();
  if (!token || wanted === 0) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws?token=${encodeURIComponent(token)}`);
  socket = ws;
  ws.onopen = () => {
    attempts = 0;
    ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'ping' })), 25_000);
  };
  ws.onmessage = (m) => {
    try {
      const ev = JSON.parse(m.data) as RealtimeEvent;
      listeners.forEach((l) => l(ev));
    } catch {
      /* ignore malformed frames */
    }
  };
  ws.onclose = () => {
    if (ping) clearInterval(ping);
    socket = null;
    if (wanted === 0) return;
    const delay = Math.min(30_000, 1000 * 2 ** attempts++);
    timer = setTimeout(connect, delay);
  };
}

/** Subscribe to events; the socket stays open while anyone listens. */
export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  wanted++;
  void connect();
  return () => {
    listeners.delete(fn);
    wanted--;
    if (wanted === 0) {
      if (timer) clearTimeout(timer);
      socket?.close();
      socket = null;
    }
  };
}
