import { describe, expect, it } from 'vitest';
import { slidesProblem } from './slides';

const f = (name: string, type: string, size = 1000) => ({ name, type, size });

describe('slides: which files can go on the whiteboard', () => {
  it('one PDF, or pictures', () => {
    expect(slidesProblem([f('งบ.pdf', 'application/pdf')])).toBe('');
    expect(slidesProblem([f('scan.PDF', '')])).toBe('');
    expect(slidesProblem([f('1.png', 'image/png'), f('2.jpg', 'image/jpeg')])).toBe('');
  });
  it('says what to do instead', () => {
    expect(slidesProblem([])).toMatch(/ยังไม่ได้เลือก/);
    expect(slidesProblem([f('deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')])).toMatch(/บันทึกเป็น PDF/);
    expect(slidesProblem([f('a.docx', 'application/msword')])).toMatch(/เฉพาะ PDF หรือรูปภาพ/);
    expect(slidesProblem([f('a.pdf', 'application/pdf'), f('b.pdf', 'application/pdf')])).toMatch(/ทีละ 1 ไฟล์/);
    expect(slidesProblem([f('a.pdf', 'application/pdf'), f('b.png', 'image/png')])).toMatch(/ทีละ 1 ไฟล์/);
    expect(slidesProblem([f('big.pdf', 'application/pdf', 200 * 1024 * 1024)])).toMatch(/100 MB/);
    expect(slidesProblem(Array.from({ length: 301 }, (_, i) => f(i + '.png', 'image/png')))).toMatch(/ไม่เกิน 300/);
  });
});
