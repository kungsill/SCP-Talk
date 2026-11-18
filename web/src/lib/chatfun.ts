// Reactions, stickers, the emoji picker and forward targets for chat.
import type { Conversation, Member } from './api';

export interface Reaction {
  emoji: string;
  userIds: string[];
}

/** The quick reactions under a message (the server accepts only these). */
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '✅'];

export interface ReactionChip {
  emoji: string;
  count: number;
  mine: boolean;
  title: string;
}

export function reactionChips(reactions: Reaction[] | undefined, me: string, nameOf: (userId: string) => string): ReactionChip[] {
  return (reactions ?? []).map((r) => ({
    emoji: r.emoji,
    count: r.userIds.length,
    mine: r.userIds.includes(me),
    title: r.userIds.map((u) => (u === me ? 'คุณ' : nameOf(u))).join(', '),
  }));
}

export function myReaction(reactions: Reaction[] | undefined, me: string): string | null {
  return reactions?.find((r) => r.userIds.includes(me))?.emoji ?? null;
}

// ---------- stickers ----------

export interface StickerCatalog {
  version: number;
  packs: { id: string; name: string; animated: boolean; credit: string; stickers: { id: string; label: string; caption?: string }[] }[];
}

const STICKER_ID = /^([a-z0-9]{1,20})\/([a-z0-9_-]{1,40})$/;

/** The picture for a built-in sticker id ("pack/sticker"); thumb is the small still for the picker. */
export function stickerSrc(id: string, thumb = false): string | null {
  const m = STICKER_ID.exec(id);
  return m && m[1] !== 'org' ? `/stickers/${m[1]}/${m[2]}${thumb ? '-t' : ''}.webp` : null;
}

/** An organization's own sticker ("org/<id>") loads through the API, signed in. */
export function orgStickerPath(id: string): string | null {
  const m = STICKER_ID.exec(id);
  return m && m[1] === 'org' ? `/api/v1/stickers/${m[2]}` : null;
}

export function findSticker(id: string, catalog: StickerCatalog | null) {
  const [pack, sid] = id.split('/');
  for (const p of catalog?.packs ?? []) {
    if (p.id !== pack) continue;
    const s = p.stickers.find((x) => x.id === sid);
    if (s) return s;
  }
  return null;
}

/** The organization's own packs (one tab per pack name) ahead of the built-in ones. */
export function withOrgPacks(catalog: StickerCatalog | null, mine: { id: string; pack: string; label: string }[]): StickerCatalog {
  const byPack = new Map<string, { id: string; label: string }[]>();
  for (const s of mine) byPack.set(s.pack, [...(byPack.get(s.pack) ?? []), { id: s.id, label: s.label }]);
  const own = [...byPack].map(([name, stickers]) => ({ id: 'org', name, animated: true, credit: 'สติกเกอร์ของโรงพยาบาล', stickers }));
  return { version: catalog?.version ?? 1, packs: [...own, ...(catalog?.packs ?? [])] };
}

export function stickerLabel(id: string, catalog: StickerCatalog | null): string {
  return findSticker(id, catalog)?.label || 'สติกเกอร์';
}

let catalogPromise: Promise<StickerCatalog | null> | null = null;
/** The sticker catalog, fetched once per page load. */
export function loadStickers(): Promise<StickerCatalog | null> {
  catalogPromise ??= fetch('/stickers/catalog.json')
    .then((r) => (r.ok ? (r.json() as Promise<StickerCatalog>) : null))
    .catch(() => {
      catalogPromise = null;
      return null;
    });
  return catalogPromise;
}

// ---------- emoji picker ----------

const split = (s: string) => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s.replace(/\s+/g, ''))].map((x) => x.segment);

export const EMOJI_GROUPS: { name: string; icon: string; emoji: string[] }[] = [
  { name: 'หน้ายิ้ม', icon: '😀', emoji: split('😀😃😄😁😆😅🤣😂🙂🙃🫠😉😊😇🥰😍🤩😘😗😚😙🥲😋😛😜🤪😝🤑🤗🤭🫢🫣🤫🤔🫡🤐🤨😐😑😶😏😒🙄😬😮‍💨🤥😌😔😪🤤😴😷🤒🤕🤢🤮🥵🥶🥴😵🤯🤠🥳🥸😎🤓🧐😕🫤😟🙁😮😯😲😳🥺🥹😦😧😨😰😥😢😭😱😖😣😞😓😩😫🥱😤😡😠🤬😈💀💩🤡👻👽🤖') },
  { name: 'มือ', icon: '👍', emoji: split('👍👎👌🤌🤏✌️🤞🫰🤟🤘🤙👈👉👆👇☝️🫵👋🤚🖐️✋🖖🫱🫲🫳🫴👏🙌🫶👐🤲🤝🙏✍️💪🦾🫂👀👁️🧠🫀🫁🦷') },
  { name: 'หัวใจ', icon: '❤️', emoji: split('❤️🧡💛💚💙💜🤎🖤🤍🩷🩵🩶❤️‍🔥❤️‍🩹💔❣️💕💞💓💗💖💘💝💟💯💢💥💫💦💨🕳️💬💭💤✨⭐🌟🔥🎉🎊') },
  { name: 'งานและการแพทย์', icon: '🏥', emoji: split('🏥🚑🩺💊💉🩹🩼🩻🧪🧫🧬🦠🌡️😷🧑‍⚕️👩‍⚕️👨‍⚕️🧑‍🔬📋📝📄📑📊📈📉🗂️📁📌📍📎🖇️✂️🗓️📅⏰⏳⌛🕐📞☎️📱💻🖨️📧✅☑️✔️❌❎⚠️🚨🔔📢💡🔒🔑') },
  { name: 'อาหาร', icon: '🍜', emoji: split('☕🍵🧋🥤🧃🥛🍚🍛🍜🍲🍝🍣🍱🥟🍤🍗🍖🥩🍔🍟🍕🌭🥪🌮🥗🥚🍳🍞🥐🍰🎂🧁🍩🍪🍫🍬🍭🍦🍨🍉🍎🍌🍇🍓🥭🍍🥥') },
  { name: 'ธรรมชาติ', icon: '🌸', emoji: split('🌸🌺🌻🌹🌷💐🌼🍀🌿🌱🌳🌴🌵🍁🍂☀️🌤️⛅🌧️⛈️🌈❄️🌙⭐🌊🐶🐱🐭🐹🐰🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🐔🐧🐦🐤🦆🦉🐝🦋🐢🐍🐘🦒') },
  { name: 'กิจกรรม', icon: '🎉', emoji: split('🎉🎊🎈🎁🎀🏆🥇🥈🥉🏅🎖️⚽🏀🏐🏸🏓🎾🏃🚴🧘🎮🎲🎯🎵🎶🎤🎧🎬📷✈️🚗🚌🏍️🚲🏠🏢🛕⛪🗺️🇹🇭') },
];

/** Puts emoji where the cursor is, replacing any selection. */
export function insertEmoji(text: string, start: number, end: number, emoji: string): { text: string; caret: number } {
  return { text: text.slice(0, start) + emoji + text.slice(end), caret: start + emoji.length };
}

// ---------- forward targets ----------

export interface ForwardTarget {
  key: string;
  kind: 'conv' | 'person';
  id: string;
  name: string;
  sub: string;
}

/** Chats to forward into (most recent first), then people without a chat yet. */
export function forwardTargets(conversations: Conversation[], people: Member[], me: string, query: string): ForwardTarget[] {
  const dept = new Map(people.map((p) => [p.userId, p.departmentName ?? '']));
  const chatted = new Set(conversations.filter((c) => c.type === 'direct' && c.peerId).map((c) => c.peerId!));
  const convs: ForwardTarget[] = conversations
    .filter((c) => !c.secret)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((c) => ({ key: 'conv:' + c.id, kind: 'conv', id: c.id, name: c.name, sub: c.type === 'direct' ? (dept.get(c.peerId ?? '') ?? '') : `กลุ่ม ${c.memberCount} คน` }));
  const persons: ForwardTarget[] = people
    .filter((p) => p.userId !== me && !chatted.has(p.userId))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'th'))
    .map((p) => ({ key: 'person:' + p.userId, kind: 'person', id: p.userId, name: p.displayName, sub: p.departmentName ?? '' }));
  const q = query.trim().toLowerCase();
  const all = [...convs, ...persons];
  return q ? all.filter((t) => t.name.toLowerCase().includes(q) || t.sub.toLowerCase().includes(q)) : all;
}
