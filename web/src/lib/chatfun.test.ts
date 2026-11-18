import { describe, expect, it } from 'vitest';
import { EMOJI_GROUPS, REACTIONS, findSticker, forwardTargets, insertEmoji, myReaction, orgStickerPath, reactionChips, stickerLabel, stickerSrc, withOrgPacks } from './chatfun';
import type { Conversation, Member } from './api';

const conv = (p: Partial<Conversation>): Conversation =>
  ({ id: 'c', type: 'group', orgId: 'o', name: 'ห้อง', lastSeq: 0, lastReadSeq: 0, unread: 0, muted: false, myRole: 'member', memberCount: 2, updatedAt: 0, lastMessage: null, secret: false, retentionSeconds: 0, ...p }) as Conversation;
const member = (userId: string, displayName: string, departmentName = ''): Member => ({ userId, displayName, email: '', title: '', role: 'member', departmentName });

describe('reactions', () => {
  it('offers the seven quick reactions', () => {
    expect(REACTIONS).toEqual(['👍', '❤️', '😂', '😮', '😢', '🙏', '✅']);
  });
  it('summarises who reacted, marking my own', () => {
    const names: Record<string, string> = { a: 'สมชาย', b: 'สมหญิง', me: 'ฉัน' };
    const chips = reactionChips(
      [
        { emoji: '👍', userIds: ['a', 'me'] },
        { emoji: '❤️', userIds: ['b'] },
      ],
      'me',
      (id) => names[id] ?? 'ใครบางคน',
    );
    expect(chips).toEqual([
      { emoji: '👍', count: 2, mine: true, title: 'สมชาย, คุณ' },
      { emoji: '❤️', count: 1, mine: false, title: 'สมหญิง' },
    ]);
    expect(myReaction([{ emoji: '❤️', userIds: ['me'] }], 'me')).toBe('❤️');
    expect(myReaction(undefined, 'me')).toBeNull();
    expect(reactionChips(undefined, 'me', () => '')).toEqual([]);
  });
});

describe('stickers', () => {
  it('maps a sticker id to its picture, refusing anything else', () => {
    expect(stickerSrc('noto/1f602')).toBe('/stickers/noto/1f602.webp');
    expect(stickerSrc('work/salute', true)).toBe('/stickers/work/salute-t.webp');
    expect(stickerSrc('../x/y')).toBeNull();
    expect(stickerSrc('noto/../../etc')).toBeNull();
    expect(stickerSrc('https://evil/x')).toBeNull();
  });
  it('names a sticker from the catalog, with a fallback', () => {
    const catalog = { version: 1, packs: [{ id: 'work', name: 'งาน', animated: false, credit: '', stickers: [{ id: 'salute', label: 'รับทราบ', caption: 'รับทราบ' }] }] };
    expect(stickerLabel('work/salute', catalog)).toBe('รับทราบ');
    expect(stickerLabel('work/gone', catalog)).toBe('สติกเกอร์');
    expect(stickerLabel('work/salute', null)).toBe('สติกเกอร์');
  });
});

describe('organization stickers', () => {
  const base = { version: 1, packs: [{ id: 'noto', name: 'ขยับได้', animated: true, credit: 'Google', stickers: [{ id: '1f602', label: 'ขำ' }] }] };
  const mine = [
    { id: '11111111-1111-1111-1111-111111111111', pack: 'มาสคอต', label: 'สู้ๆ' },
    { id: '22222222-2222-2222-2222-222222222222', pack: 'มาสคอต', label: '' },
    { id: '33333333-3333-3333-3333-333333333333', pack: 'ปีใหม่', label: 'สวัสดีปีใหม่' },
  ];
  it('come first, one tab per pack name, after which the built-in packs follow', () => {
    const c = withOrgPacks(base, mine);
    expect(c.packs.map((p) => p.name)).toEqual(['มาสคอต', 'ปีใหม่', 'ขยับได้']);
    expect(c.packs[0].id).toBe('org');
    expect(c.packs[0].stickers.map((s) => s.id)).toEqual(['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222']);
    expect(findSticker('org/33333333-3333-3333-3333-333333333333', c)?.label).toBe('สวัสดีปีใหม่');
    expect(stickerLabel('org/22222222-2222-2222-2222-222222222222', c)).toBe('สติกเกอร์');
    expect(withOrgPacks(null, mine).packs).toHaveLength(2);
    expect(withOrgPacks(base, []).packs).toHaveLength(1);
  });
  it('load through the API (they need sign-in), never as a static file', () => {
    expect(orgStickerPath('org/11111111-1111-1111-1111-111111111111')).toBe('/api/v1/stickers/11111111-1111-1111-1111-111111111111');
    expect(orgStickerPath('noto/1f602')).toBeNull();
    expect(stickerSrc('org/11111111-1111-1111-1111-111111111111')).toBeNull();
  });
});

describe('emoji', () => {
  it('has groups with plenty of emoji and no duplicates within a group', () => {
    expect(EMOJI_GROUPS.length).toBeGreaterThanOrEqual(6);
    for (const g of EMOJI_GROUPS) {
      expect(g.emoji.length).toBeGreaterThan(10);
      expect(new Set(g.emoji).size).toBe(g.emoji.length);
    }
  });
  it('inserts at the cursor, replacing a selection', () => {
    expect(insertEmoji('สวัสดีครับ', 6, 6, '🙏')).toEqual({ text: 'สวัสดี🙏ครับ', caret: 8 });
    expect(insertEmoji('abc', 1, 2, '😂')).toEqual({ text: 'a😂c', caret: 3 });
    expect(insertEmoji('', 0, 0, '👍')).toEqual({ text: '👍', caret: 2 });
  });
});

describe('forward targets', () => {
  const conversations = [
    conv({ id: 'g1', name: 'เวรดึก ER', updatedAt: 5 }),
    conv({ id: 'd1', type: 'direct', name: 'สมชาย ใจดี', peerId: 'u1', updatedAt: 9 }),
    conv({ id: 's1', name: 'ลับ', secret: true }),
  ];
  const people = [member('u1', 'สมชาย ใจดี', 'ER'), member('u2', 'สมหญิง รักงาน', 'เภสัชกรรม'), member('me', 'ฉันเอง')];
  it('lists recent chats first, then people I have not chatted with, never secret rooms or me', () => {
    const t = forwardTargets(conversations, people, 'me', '');
    expect(t.map((x) => x.key)).toEqual(['conv:d1', 'conv:g1', 'person:u2']);
    expect(t[2]).toMatchObject({ kind: 'person', id: 'u2', name: 'สมหญิง รักงาน', sub: 'เภสัชกรรม' });
  });
  it('searches by name or department', () => {
    expect(forwardTargets(conversations, people, 'me', 'เภสัช').map((x) => x.key)).toEqual(['person:u2']);
    expect(forwardTargets(conversations, people, 'me', 'er').map((x) => x.key)).toEqual(['conv:d1', 'conv:g1']);
  });
});
