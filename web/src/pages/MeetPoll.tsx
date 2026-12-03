import { useRef, useState, type FormEvent } from 'react';
import { useRoomContext } from '@livekit/components-react';
import { Check, Plus, X } from 'lucide-react';
import { MAX_OPTIONS, newPoll, reducePolls, tally, type Poll, type PollMsg } from '../lib/meetpoll';
import { TOPIC } from '../lib/meetroom';
import { useOnJoin, useTopic } from './MeetFx';

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/** Polls of this meeting, kept for the whole session (a host makes them, everyone answers). */
export function useMeetPolls() {
  const room = useRoomContext();
  const me = room.localParticipant;
  const [polls, setPolls] = useState<Poll[]>([]);
  const ref = useRef(polls);
  ref.current = polls;
  const mine = () => ref.current.filter((p) => p.by === me.identity);

  const send = useTopic<PollMsg>(TOPIC.poll, (m, p) => {
    if (m.t === 'sync') for (const x of mine()) send({ t: 'state', poll: x }, [p.identity]);
    else setPolls((cur) => reducePolls(cur, m, p.identity));
  });
  // Catch up when joining late, and catch up whoever joins after us.
  useOnJoin(
    () => send({ t: 'sync' }),
    (p) => mine().forEach((x) => send({ t: 'state', poll: x }, [p.identity])),
  );
  const local = (m: PollMsg) => {
    setPolls((cur) => reducePolls(cur, m, me.identity));
    send(m);
  };
  return {
    polls,
    me: me.identity,
    create: (q: string, opts: string[]) => {
      const p = newPoll(q, opts, me.identity, me.name || 'โฮสต์', newId());
      if (p) local({ t: 'state', poll: p });
      return !!p;
    },
    vote: (id: string, option: number) => local({ t: 'vote', id, option }),
    close: (id: string) => {
      const p = ref.current.find((x) => x.id === id);
      if (p) local({ t: 'state', poll: { ...p, open: false } });
    },
    /** Open polls I have not answered: the count on the button. */
    waiting: polls.filter((p) => p.open && p.by !== me.identity && p.votes[me.identity] === undefined).length,
  };
}

export function PollPanel({ state, isHost, people, onClose }: { state: ReturnType<typeof useMeetPolls>; isHost: boolean; people: number; onClose: () => void }) {
  const [making, setMaking] = useState(false);
  const list = [...state.polls].reverse();
  return (
    <aside className="room-panel" aria-label="โพล">
      <header>
        <h2>โพล</h2>
        <button className="lk-button" onClick={onClose} aria-label="ปิดโพล">
          ✕
        </button>
      </header>
      <div className="panel-scroll">
        {isHost &&
          (making ? (
            <PollForm onDone={(q, o) => state.create(q, o) && setMaking(false)} onCancel={() => setMaking(false)} />
          ) : (
            <button type="button" className="lk-button poll-new" onClick={() => setMaking(true)}>
              <Plus size={16} aria-hidden /> สร้างโพลใหม่
            </button>
          ))}
        {list.length === 0 && !making && <p className="muted small poll-empty">{isHost ? 'ยังไม่มีโพล กดสร้างโพลเพื่อถามทุกคนในห้อง' : 'ยังไม่มีโพล เมื่อโฮสต์ถาม คำถามจะขึ้นที่นี่'}</p>}
        {list.map((p) => (
          <PollCard key={p.id} poll={p} me={state.me} people={people} onVote={(i) => state.vote(p.id, i)} onClose={() => state.close(p.id)} />
        ))}
      </div>
    </aside>
  );
}

function PollForm({ onDone, onCancel }: { onDone: (q: string, opts: string[]) => void; onCancel: () => void }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState(['', '']);
  const ok = q.trim() && opts.filter((o) => o.trim()).length >= 2;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ok) onDone(q, opts);
  };
  return (
    <form className="poll-form" onSubmit={submit} aria-label="สร้างโพล">
      <label>
        คำถาม
        <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={200} placeholder="เช่น ประชุมครั้งหน้าวันไหนดี" autoFocus />
      </label>
      {opts.map((o, i) => (
        <div key={i} className="poll-opt-row">
          <input value={o} aria-label={'ตัวเลือก ' + (i + 1)} placeholder={'ตัวเลือก ' + (i + 1)} maxLength={100} onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} />
          {opts.length > 2 && (
            <button type="button" className="lk-button small" aria-label={'ลบตัวเลือก ' + (i + 1)} onClick={() => setOpts(opts.filter((_, j) => j !== i))}>
              <X size={14} aria-hidden />
            </button>
          )}
        </div>
      ))}
      {opts.length < MAX_OPTIONS && (
        <button type="button" className="lk-button small" onClick={() => setOpts([...opts, ''])}>
          <Plus size={14} aria-hidden /> เพิ่มตัวเลือก
        </button>
      )}
      <div className="poll-form-actions">
        <button type="button" className="lk-button" onClick={onCancel}>
          ยกเลิก
        </button>
        <button type="submit" className="lk-button primary" disabled={!ok}>
          ถามทุกคน
        </button>
      </div>
    </form>
  );
}

function PollCard({ poll, me, people, onVote, onClose }: { poll: Poll; me: string; people: number; onVote: (i: number) => void; onClose: () => void }) {
  const t = tally(poll);
  const mine = poll.votes[me];
  const maker = poll.by === me;
  // Results show once you have answered, to the maker, and after the poll closes.
  const results = maker || mine !== undefined || !poll.open;
  return (
    <section className={'poll-card' + (poll.open ? '' : ' closed')} aria-label={'โพล ' + poll.question}>
      <p className="poll-q">{poll.question}</p>
      <p className="muted small">
        {poll.byName} · {poll.open ? 'เปิดอยู่' : 'ปิดแล้ว'} · ตอบแล้ว {t.total}/{Math.max(people, t.total)} คน
      </p>
      <ul className="poll-opts">
        {poll.options.map((o, i) => (
          <li key={i}>
            <button type="button" className={'poll-opt' + (mine === i ? ' mine' : '')} disabled={!poll.open} aria-pressed={mine === i} onClick={() => onVote(i)}>
              {results && <span className="poll-bar" style={{ width: t.pct[i] + '%' }} aria-hidden />}
              <span className="poll-opt-text">
                {mine === i && <Check size={14} aria-hidden />} {o}
              </span>
              {results && (
                <span className="poll-count">
                  {t.counts[i]} ({t.pct[i]}%)
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {maker && poll.open && (
        <button type="button" className="lk-button small danger" onClick={onClose}>
          ปิดโพล
        </button>
      )}
    </section>
  );
}
