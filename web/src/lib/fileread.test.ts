import { describe, expect, it } from 'vitest';
import { readKind } from './fileread';

describe('files that open to read in the app', () => {
  it('reads PDFs in the PDF reader', () => {
    expect(readKind('สไลด์นำเสนอ (2).pdf', 'application/pdf')).toBe('pdf');
    expect(readKind('scan.PDF', 'application/octet-stream')).toBe('pdf');
  });

  it('reads Word, Excel, PowerPoint and text in the office reader', () => {
    expect(readKind('TTM_Calendar_คู่มือ.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('office');
    expect(readKind('เวร.xlsx')).toBe('office');
    expect(readKind('รายชื่อ.csv')).toBe('office');
    expect(readKind('สไลด์.pptx')).toBe('office');
    expect(readKind('บันทึก.txt')).toBe('office');
  });

  it('downloads what the app cannot read', () => {
    expect(readKind('เก่า.doc')).toBeNull();
    expect(readKind('ภาพ.zip')).toBeNull();
    expect(readKind('สไลด์เก่า.ppt')).toBeNull();
  });
});
