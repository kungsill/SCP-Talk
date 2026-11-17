import { describe, expect, it } from 'vitest';
import { canEditOnline, editorsText, filenameFromDisposition, officeAppFor, saveTarget } from './office';

describe('officeAppFor', () => {
  it('picks the SCP Office app by the file extension', () => {
    expect(officeAppFor('หนังสือภายใน.docx')).toBe('word');
    expect(officeAppFor('memo.DOC')).toBe('word');
    expect(officeAppFor('note.odt')).toBe('word');
    expect(officeAppFor('งบประมาณ.xlsx')).toBe('grid');
    expect(officeAppFor('list.csv')).toBe('grid');
    expect(officeAppFor('slides.pptx')).toBe('deck');
    expect(officeAppFor('scan.pdf')).toBe('pdf');
    expect(officeAppFor('photo.jpg')).toBeNull();
    expect(officeAppFor('noextension')).toBeNull();
  });
});

describe('canEditOnline', () => {
  it('needs an app that is installed on the server', () => {
    expect(canEditOnline('a.docx', ['word'])).toBe(true);
    expect(canEditOnline('a.xlsx', ['word'])).toBe(false);
    expect(canEditOnline('a.docx', [])).toBe(false);
  });
});

describe('saveTarget', () => {
  it('saves as a new version when the format is unchanged', () => {
    expect(saveTarget('หนังสือ.docx', 'หนังสือ.docx')).toEqual({ replace: true, name: 'หนังสือ.docx' });
    expect(saveTarget('A.DOCX', 'A.docx')).toEqual({ replace: true, name: 'A.DOCX' });
  });
  it('saves a new file beside it when the app wrote another format', () => {
    expect(saveTarget('เก่า.doc', 'เก่า.docx')).toEqual({ replace: false, name: 'เก่า.docx' });
  });
});

describe('filenameFromDisposition', () => {
  it('reads the UTF-8 name, else the plain one', () => {
    expect(filenameFromDisposition(`attachment; filename="_.docx"; filename*=UTF-8''${encodeURIComponent('หนังสือภายใน.docx')}`)).toBe('หนังสือภายใน.docx');
    expect(filenameFromDisposition('inline; filename="report.pdf"')).toBe('report.pdf');
    expect(filenameFromDisposition(null)).toBe('');
  });
});

describe('editorsText', () => {
  it('names who else has the file open', () => {
    expect(editorsText([])).toBe('');
    expect(editorsText([{ name: 'สุภาพร ศรีสุข' }])).toBe('สุภาพร ศรีสุข');
    expect(editorsText([{ name: 'สุภาพร' }, { name: 'กมลวรรณ' }])).toBe('สุภาพร และ กมลวรรณ');
    expect(editorsText([{ name: 'สุภาพร' }, { name: 'กมลวรรณ' }, { name: 'ณัฐพล' }])).toBe('สุภาพร และอีก 2 คน');
  });
});
