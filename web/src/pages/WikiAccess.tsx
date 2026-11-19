import { useEffect, useState } from 'react';
import { Building2, Eye, Lock, Paperclip, Trash2, Users, type LucideIcon } from 'lucide-react';
import { chat, drive, errorMessage } from '../lib/api';
import { docs, type Space, type SpaceFile, type SpaceVisibility } from '../lib/docs';
import { DeptPicker, type Dept } from './DeptPicker';
import { FileCard } from './FileCard';
import { PdfViewer, isPdf } from './PdfViewer';
import { saveBlob } from '../lib/download';

// Who can read a knowledge-base space, and the files (PDF manuals, forms) kept in it.

const audience: Record<SpaceVisibility, { name: string; hint: string; Icon: LucideIcon }> = {
  org_view: { name: 'ทุกคนดูได้', hint: 'ทุกคนในองค์กรเปิดอ่านได้ แก้ไขได้เฉพาะคนที่เพิ่มสิทธิ์', Icon: Eye },
  org_edit: { name: 'ทุกคนแก้ไขได้', hint: 'ทุกคนในองค์กรอ่าน เพิ่มหน้า และเพิ่มไฟล์ได้', Icon: Users },
  departments: { name: 'เฉพาะหน่วยงานที่เลือก', hint: 'คนในหน่วยงานที่เลือก (รวมหน่วยงานย่อย) อ่านได้', Icon: Building2 },
  private: { name: 'เฉพาะผู้ดูแล', hint: 'ผู้ดูแลองค์กร ผู้สร้าง และคนที่เพิ่มสิทธิ์เท่านั้น', Icon: Lock },
};
const order: SpaceVisibility[] = ['org_view', 'org_edit', 'departments', 'private'];

/** "เฉพาะ: งานการพยาบาลผู้ป่วยนอก, งานโภชนศาสตร์ +2" */
export function audienceText(s: Pick<Space, 'visibility' | 'departments'>): string {
  if (s.visibility !== 'departments') return audience[s.visibility]?.name ?? '';
  const names = (s.departments ?? []).map((d) => d.name);
  if (!names.length) return audience.departments.name;
  return 'เฉพาะ ' + names.slice(0, 2).join(', ') + (names.length > 2 ? ` +${names.length - 2}` : '');
}

export function SpaceBadge({ space }: { space: Pick<Space, 'visibility' | 'departments'> }) {
  const a = audience[space.visibility] ?? audience.private;
  const all = space.visibility === 'departments' ? space.departments?.map((d) => d.name).join(', ') : undefined;
  return (
    <span className={'vis-badge vis-' + space.visibility} title={all}>
      <a.Icon size={12} aria-hidden />
      {audienceText(space)}
    </span>
  );
}

/** Choose who can read the space; departments come from the organization's tree. */
export function SpaceAudiencePicker({
  orgId,
  value,
  chosen,
  onChange,
}: {
  orgId: string;
  value: SpaceVisibility;
  chosen: Set<string>;
  onChange: (v: SpaceVisibility, chosen: Set<string>) => void;
}) {
  const [depts, setDepts] = useState<Dept[]>([]);
  useEffect(() => {
    drive
      .departments(orgId)
      .then(setDepts)
      .catch(() => undefined);
  }, [orgId]);
  return (
    <fieldset className="vis-picker">
      <legend>ใครดูพื้นที่นี้ได้</legend>
      {order.map((v) => {
        const { name, hint, Icon } = audience[v];
        return (
          <label key={v} className={'vis-option' + (value === v ? ' on' : '')}>
            <input type="radio" name="space-audience" checked={value === v} onChange={() => onChange(v, chosen)} disabled={v === 'departments' && depts.length === 0} />
            <Icon size={18} aria-hidden />
            <span>
              <strong>{name}</strong>
              <span className="muted small">{hint}</span>
            </span>
          </label>
        );
      })}
      {value === 'departments' && (
        <>
          <DeptPicker depts={depts} chosen={chosen} onChange={(next) => onChange(value, next)} label="หน่วยงานที่ดูได้" />
          <span className="muted small">{chosen.size ? `เลือกแล้ว ${chosen.size} หน่วยงาน` : 'ยังไม่ได้เลือกหน่วยงาน'}</span>
        </>
      )}
      <span className="muted small">ผู้ดูแลองค์กรเห็นและจัดการทุกพื้นที่เสมอ</span>
    </fieldset>
  );
}

/** The files kept in a space: open/download for readers; add/remove for editors. */
export function SpaceFiles({ spaceId, files, canEdit, onChange }: { spaceId: string; files: SpaceFile[]; canEdit: boolean; onChange: () => void }) {
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState<SpaceFile | null>(null);
  async function add(picked: File[]) {
    if (!picked.length) return;
    setError('');
    try {
      const ids: string[] = [];
      for (const [i, f] of picked.entries()) {
        setProgress(`กำลังอัปโหลด ${i + 1}/${picked.length}: ${f.name}`);
        ids.push((await drive.upload(`wikiSpace=${encodeURIComponent(spaceId)}`, f)).id);
      }
      await docs.addSpaceFiles(spaceId, ids);
      onChange();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setProgress('');
    }
  }
  if (!files.length && !canEdit) return null;
  return (
    <section className="card space-files" aria-label="ไฟล์ในพื้นที่">
      <header className="space-files-head">
        <h2>
          <Paperclip size={17} aria-hidden /> ไฟล์ในพื้นที่ <span className="muted small">{files.length ? files.length + ' ไฟล์' : ''}</span>
        </h2>
        {canEdit && (
          <label className="btn small">
            <Paperclip size={15} aria-hidden /> เพิ่มไฟล์
            <input
              type="file"
              multiple
              hidden
              aria-label="เพิ่มไฟล์ในพื้นที่"
              disabled={!!progress}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = '';
                void add(picked);
              }}
            />
          </label>
        )}
      </header>
      {progress && <p className="muted small">{progress}</p>}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {files.length === 0 ? (
        <p className="muted small">ยังไม่มีไฟล์ เพิ่มคู่มือ PDF แบบฟอร์ม หรือเอกสารประกอบได้ คนที่ดูพื้นที่นี้ได้จะเปิดไฟล์ได้</p>
      ) : (
        <ul className="space-file-list">
          {files.map((f) => (
            <li key={f.id}>
              <FileCard name={f.name} size={f.size} mime={f.mime} load={() => chat.fileBlob(f.id)} onOpen={isPdf(f.name, f.mime) ? () => setReading(f) : undefined} />
              {canEdit && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={'ลบไฟล์ ' + f.name}
                  title="ลบไฟล์"
                  onClick={() => {
                    if (!confirm(`ลบไฟล์ "${f.name}" ออกจากพื้นที่?`)) return;
                    docs
                      .removeSpaceFile(spaceId, f.id)
                      .then(onChange)
                      .catch((e) => setError(errorMessage(e)));
                  }}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {reading && (
        <PdfViewer
          name={reading.name}
          load={() => chat.fileBlob(reading.id)}
          onClose={() => setReading(null)}
          onDownload={() => void chat.fileBlob(reading.id).then((b) => saveBlob(b, reading.name))}
        />
      )}
    </section>
  );
}
