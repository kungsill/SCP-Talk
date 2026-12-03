import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRoomContext } from '@livekit/components-react';
import { ConnectionState, RoomEvent, type RemoteParticipant } from 'livekit-client';
import { Hand, SmilePlus } from 'lucide-react';
import { pack, TOPIC, unpack } from '../lib/meetroom';

/**
 * Messages on one topic of the meeting's data channel: `onMsg` gets what others
 * send (always the latest callback); the returned function sends to everyone,
 * or only to `to`. Reliable, like chat.
 */
export function useTopic<T>(topic: string, onMsg: (v: T, from: RemoteParticipant) => void) {
  const room = useRoomContext();
  const ref = useRef(onMsg);
  ref.current = onMsg;
  useEffect(() => {
    const h = (payload: Uint8Array, p?: RemoteParticipant, _kind?: unknown, t?: string) => {
      if (t !== topic || !p) return;
      const v = unpack<T>(payload);
      if (v) ref.current(v, p);
    };
    room.on(RoomEvent.DataReceived, h);
    return () => {
      room.off(RoomEvent.DataReceived, h);
    };
  }, [room, topic]);
  return useCallback(
    (v: unknown, to?: string[]) => {
      if (room.state !== ConnectionState.Connected) return;
      void room.localParticipant.publishData(pack(v), { reliable: true, topic, destinationIdentities: to }).catch(() => undefined);
    },
    [room, topic],
  );
}

/** Runs `fn` once connected (to ask the others to catch us up) and for each newcomer. */
export function useOnJoin(onConnected: () => void, onNewcomer: (p: RemoteParticipant) => void) {
  const room = useRoomContext();
  const a = useRef(onConnected);
  const b = useRef(onNewcomer);
  a.current = onConnected;
  b.current = onNewcomer;
  useEffect(() => {
    const connected = () => a.current();
    const joined = (p: RemoteParticipant) => b.current(p);
    if (room.state === ConnectionState.Connected) connected();
    room.on(RoomEvent.Connected, connected);
    room.on(RoomEvent.ParticipantConnected, joined);
    return () => {
      room.off(RoomEvent.Connected, connected);
      room.off(RoomEvent.ParticipantConnected, joined);
    };
  }, [room]);
}

export const EMOJIS = ['👍', '👏', '😄', '❤️', '🎉', '😮'];
const SHOW_MS = 4500;

export interface Reaction {
  key: string;
  identity: string;
  name: string;
  emoji: string;
}

interface Fx {
  reactions: Reaction[];
  hands: Map<string, number>; // identity -> when raised
  myHand: boolean;
  react: (emoji: string) => void;
  setHand: (up: boolean) => void;
  lower: (identity: string) => void;
}

const FxContext = createContext<Fx | null>(null);
/** Reactions and raised hands of the meeting (null outside a meeting room). */
export const useMeetFx = () => useContext(FxContext);

type HandMsg = { up?: boolean; at?: number; lower?: string; sync?: boolean };

/** Emoji reactions that float over a picture for a few seconds, and raised hands that stay until lowered. */
export function MeetFxProvider({ children }: { children: ReactNode }) {
  const room = useRoomContext();
  const me = room.localParticipant;
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const [hands, setHands] = useState<Map<string, number>>(new Map());
  const myAt = useRef(0);
  const lastSent = useRef(0);

  const add = useCallback((r: Omit<Reaction, 'key'>) => {
    const key = r.identity + Date.now() + Math.random();
    setReactions((cur) => [...cur.slice(-20), { ...r, key }]);
    window.setTimeout(() => setReactions((cur) => cur.filter((x) => x.key !== key)), SHOW_MS);
  }, []);
  const putHand = (identity: string, at: number) =>
    setHands((cur) => {
      const n = new Map(cur);
      if (at) n.set(identity, at);
      else n.delete(identity);
      return n;
    });

  const sendReact = useTopic<{ emoji: string }>(TOPIC.react, (v, p) => {
    if (EMOJIS.includes(v.emoji)) add({ identity: p.identity, name: p.name || p.identity, emoji: v.emoji });
  });
  const sendHand = useTopic<HandMsg>(TOPIC.hand, (v, p) => {
    if (v.sync) {
      if (myAt.current) sendHand({ up: true, at: myAt.current }, [p.identity]);
    } else if (v.lower) {
      if (v.lower === me.identity) setHand(false); // a host put my hand down
    } else putHand(p.identity, v.up ? v.at || Date.now() : 0);
  });

  const setHand = useCallback(
    (up: boolean) => {
      myAt.current = up ? Date.now() : 0;
      putHand(me.identity, myAt.current);
      sendHand({ up, at: myAt.current });
    },
    [me, sendHand],
  );
  useOnJoin(
    () => sendHand({ sync: true }),
    (p) => myAt.current && sendHand({ up: true, at: myAt.current }, [p.identity]),
  );
  useEffect(() => {
    const left = (p: RemoteParticipant) => putHand(p.identity, 0);
    room.on(RoomEvent.ParticipantDisconnected, left);
    return () => {
      room.off(RoomEvent.ParticipantDisconnected, left);
    };
  }, [room]);

  const fx: Fx = {
    reactions,
    hands,
    myHand: hands.has(me.identity),
    react: (emoji) => {
      if (Date.now() - lastSent.current < 300) return; // a held-down tap is not a flood
      lastSent.current = Date.now();
      add({ identity: me.identity, name: me.name || 'คุณ', emoji });
      sendReact({ emoji });
    },
    setHand,
    lower: (identity) => {
      putHand(identity, 0);
      sendHand({ lower: identity });
    },
  };
  return <FxContext.Provider value={fx}>{children}</FxContext.Provider>;
}

/** On a picture: the newest reaction of that person floats up, a raised hand stays. */
export function TileFx({ identity }: { identity: string }) {
  const fx = useMeetFx();
  if (!fx) return null;
  const mine = fx.reactions.filter((r) => r.identity === identity);
  const last = mine[mine.length - 1];
  const hand = fx.hands.has(identity);
  return (
    <>
      {hand && (
        <span className="tile-hand" title="ยกมือ" aria-label="ยกมือ">
          ✋
        </span>
      )}
      {last && (
        <span key={last.key} className="tile-react" aria-hidden>
          {last.emoji}
        </span>
      )}
    </>
  );
}

/** Bottom left of the stage: who sent what, newest at the bottom. */
export function ReactionFeed() {
  const fx = useMeetFx();
  if (!fx?.reactions.length) return null;
  return (
    <ul className="react-feed" aria-live="polite" aria-label="รีแอคชัน">
      {fx.reactions.slice(-5).map((r) => (
        <li key={r.key}>
          <span className="react-feed-emoji">{r.emoji}</span> {r.name}
        </li>
      ))}
    </ul>
  );
}

/** Control bar: raise or lower my hand. */
export function HandButton() {
  const fx = useMeetFx();
  if (!fx) return null;
  return (
    <button type="button" className={'lk-button' + (fx.myHand ? ' active' : '')} aria-pressed={fx.myHand} onClick={() => fx.setHand(!fx.myHand)}>
      <Hand size={18} aria-hidden /> {fx.myHand ? 'เอามือลง' : 'ยกมือ'}
    </button>
  );
}

/** Control bar: a row of emoji that pops up above the button. */
export function ReactButton() {
  const fx = useMeetFx();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  if (!fx) return null;
  return (
    <div className="react-wrap" ref={box}>
      <button type="button" className={'lk-button' + (open ? ' active' : '')} aria-expanded={open} aria-label="รีแอค" onClick={() => setOpen((o) => !o)}>
        <SmilePlus size={18} aria-hidden /> <span className="hide-phone">รีแอค</span>
      </button>
      {open && (
        <div className="react-pop" role="menu" aria-label="เลือกรีแอคชัน">
          {EMOJIS.map((e) => (
            <button key={e} type="button" role="menuitem" aria-label={'รีแอค ' + e} onClick={() => fx.react(e)}>
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
