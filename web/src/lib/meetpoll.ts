// Polls in a meeting room. The host who made a poll holds it: their "state"
// message is the poll as it is. Everyone sends their vote to everyone, so the
// bars move at once; a vote counts once per person, while the poll is open.

export interface Poll {
  id: string;
  question: string;
  options: string[];
  by: string; // identity of the maker
  byName: string;
  open: boolean;
  votes: Record<string, number>; // identity -> answer index
}

export type PollMsg = { t: 'state'; poll: Poll } | { t: 'vote'; id: string; option: number } | { t: 'sync' };

export const MAX_OPTIONS = 6;

export function newPoll(question: string, options: string[], by: string, byName: string, id: string): Poll | null {
  const q = question.trim();
  const opts = options.map((o) => o.trim()).filter(Boolean).slice(0, MAX_OPTIONS);
  if (!q || opts.length < 2) return null;
  return { id, question: q, options: opts, by, byName, open: true, votes: {} };
}

export function reducePolls(polls: Poll[], msg: PollMsg, from: string): Poll[] {
  if (msg.t === 'state') {
    const p = msg.poll;
    if (!p || p.by !== from) return polls; // only its maker speaks for a poll
    const i = polls.findIndex((x) => x.id === p.id);
    return i < 0 ? [...polls, p] : polls.map((x, j) => (j === i ? p : x));
  }
  if (msg.t === 'vote') {
    return polls.map((p) =>
      p.id === msg.id && p.open && Number.isInteger(msg.option) && msg.option >= 0 && msg.option < p.options.length ? { ...p, votes: { ...p.votes, [from]: msg.option } } : p,
    );
  }
  return polls;
}

export function tally(p: Poll): { counts: number[]; total: number; pct: number[] } {
  const counts = p.options.map(() => 0);
  for (const v of Object.values(p.votes)) if (v >= 0 && v < counts.length) counts[v]++;
  const total = counts.reduce((a, b) => a + b, 0);
  return { counts, total, pct: counts.map((c) => (total ? Math.round((c * 100) / total) : 0)) };
}
