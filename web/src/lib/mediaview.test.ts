import { describe, expect, it } from 'vitest';
import type { Message } from './api';
import { isMedia, isVideo, stripRange } from './mediaview';

const msg = (over: Partial<Message>): Message => ({ id: 'm', type: 'text', body: '', senderId: 'u', createdAt: 0, seq: 1, ...over }) as Message;
const file = (name: string, mime: string) => ({ id: 'f', name, mime, size: 1 });

describe('media in the viewer', () => {
  it('takes pictures and videos, not voice notes or other files', () => {
    expect(isMedia(msg({ type: 'image', file: file('a.jpg', 'image/jpeg') } as Partial<Message>))).toBe(true);
    expect(isVideo(msg({ type: 'file', file: file('trip.mp4', 'video/mp4') } as Partial<Message>))).toBe(true);
    // Older voice notes were stored as video/webm.
    expect(isMedia(msg({ type: 'file', file: file('ข้อความเสียง-1.webm', 'video/webm') } as Partial<Message>))).toBe(false);
    expect(isMedia(msg({ type: 'file', file: file('memo.pdf', 'application/pdf') } as Partial<Message>))).toBe(false);
    expect(isMedia(msg({ type: 'file', recalled: true, file: file('trip.mp4', 'video/mp4') } as Partial<Message>))).toBe(false);
  });

  it('shows a window of thumbnails around the current one', () => {
    expect(stripRange(0, 3, 12)).toEqual([0, 3]);
    expect(stripRange(50, 100, 12)).toEqual([38, 63]);
    expect(stripRange(2, 100, 12)).toEqual([0, 25]); // near the start: still 25 tiles
    expect(stripRange(99, 100, 12)).toEqual([75, 100]);
  });
});
