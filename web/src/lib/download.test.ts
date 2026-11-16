import { describe, expect, it } from 'vitest';
import { safeFileName, saveBlob } from './download';

function fakeApp() {
  const calls: unknown[][] = [];
  return { calls, callHandler: async (...args: unknown[]) => void calls.push(args) };
}

describe('saving files', () => {
  it('hands the file to the SCP Talk app when running inside it', async () => {
    const app = fakeApp();
    const text = 'ชื่อ,เวลา\nสมชาย,08:00\n';
    await saveBlob(new Blob([text], { type: 'text/csv' }), 'attendance-2026-11.csv', app);
    expect(app.calls).toEqual([['scpDownload', 'attendance-2026-11.csv', 'text/csv', Buffer.from(text).toString('base64')]]);
  });

  it('encodes large files exactly', async () => {
    const bytes = new Uint8Array(300_000).map((_, i) => (i * 31) % 256);
    const app = fakeApp();
    await saveBlob(new Blob([bytes]), 'scan.bin', app);
    expect(app.calls[0][3]).toBe(Buffer.from(bytes).toString('base64'));
    expect(app.calls[0][2]).toBe('application/octet-stream');
  });

  it('cleans names that are unsafe on a phone or PC', () => {
    expect(safeFileName('../a/b:c*?.csv')).toBe('.._a_b_c__.csv');
    expect(safeFileName('x'.repeat(300))).toHaveLength(120);
    expect(safeFileName('  ')).toBe('file');
  });
});
