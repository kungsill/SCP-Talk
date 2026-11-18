import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { errorMessage, fun, type OrgSticker } from '../lib/api';
import { StickerImg } from './ChatPickers';

/** Admins add the hospital's own stickers (PNG, GIF or WebP up to 2 MB) in named packs. */
export function OrgStickers({ orgId }: { orgId: string }) {
  const [list, setList] = useState<OrgSticker[] | null>(null);
  const [pack, setPack] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const files = useRef<HTMLInputElement>(null);
  const load = useCallback(() => fun.orgStickers(orgId).then(setList).catch((e) => setError(errorMessage(e))), [orgId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function add(e: FormEvent) {
    e.preventDefault();
    const chosen = [...(files.current?.files ?? [])];
    if (!pack.trim() || chosen.length === 0) return;
    setBusy(true);
    setError('');
    setNotice('');
    let done = 0;
    try {
      for (const f of chosen) {
        await fun.addOrgSticker(orgId, pack.trim(), chosen.length === 1 ? label.trim() : '', f);
        done++;
      }
      setNotice(`เพิ่มสติกเกอร์แล้ว ${done} รูป`);
      setLabel('');
      if (files.current) files.current.value = '';
    } catch (err) {
      setError((done ? `เพิ่มได้ ${done} รูป แล้วติดปัญหา: ` : '') + errorMessage(err));
    } finally {
      setBusy(false);
      void load();
    }
  }

  async function remove(s: OrgSticker) {
    if (!window.confirm(`เอาสติกเกอร์ ${s.label || 'นี้'} ออกจากชุด "${s.pack}"? ข้อความที่ส่งไปแล้วยังเห็นรูปเดิม`)) return;
    try {
      await fun.removeOrgSticker(orgId, s.id);
      void load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const packs = [...new Set((list ?? []).map((s) => s.pack))];
  return (
    <section className="card org-stickers">
      <h2>สติกเกอร์ของโรงพยาบาล</h2>
      <p className="muted small">รูป PNG, GIF (ขยับได้) หรือ WebP ไม่เกิน 2 MB ต่อรูป ทุกคนในองค์กรจะเห็นเป็นแท็บแรกในหน้าสติกเกอร์</p>
      <form className="org-sticker-form" onSubmit={add}>
        <input value={pack} onChange={(e) => setPack(e.target.value)} placeholder="ชื่อชุด เช่น มาสคอต รพ." aria-label="ชื่อชุดสติกเกอร์" maxLength={40} list="sticker-packs" required />
        <datalist id="sticker-packs">
          {packs.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="คำอธิบาย (ถ้ามี)" aria-label="คำอธิบายสติกเกอร์" maxLength={40} />
        <input ref={files} type="file" accept="image/png,image/gif,image/webp,image/jpeg" multiple aria-label="รูปสติกเกอร์" required />
        <button className="btn primary" disabled={busy}>
          <Upload size={16} aria-hidden /> {busy ? 'กำลังเพิ่ม…' : 'เพิ่ม'}
        </button>
      </form>
      {notice && (
        <p className="notice ok small" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {list === null ? (
        <p className="muted small">กำลังโหลด…</p>
      ) : list.length === 0 ? (
        <p className="muted small">ยังไม่มีสติกเกอร์ของโรงพยาบาล</p>
      ) : (
        packs.map((p) => (
          <div key={p} className="org-sticker-pack">
            <h3>{p}</h3>
            <ul className="org-sticker-grid">
              {list
                .filter((s) => s.pack === p)
                .map((s) => (
                  <li key={s.id}>
                    <StickerImg id={'org/' + s.id} size={72} alt={s.label} />
                    <span className="small">{s.label}</span>
                    <button type="button" className="icon-btn danger-text" aria-label={'เอาออก ' + (s.label || 'สติกเกอร์')} title="เอาออก" onClick={() => void remove(s)}>
                      <Trash2 size={15} aria-hidden />
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}
