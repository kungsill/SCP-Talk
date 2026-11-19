import { useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { errorMessage } from '../lib/api';
import { PRESETS, savePrefs, uploadBackground, type ChatPrefs, type Look } from '../lib/chatlook';

/** Choose the chat background, for all chats or for this chat only. */
export function ChatLookDialog({ convId, prefs, onClose }: { convId: string; prefs: ChatPrefs; onClose: () => void }) {
  const [scope, setScope] = useState<'all' | 'this'>(prefs.conv?.[convId] ? 'this' : 'all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = (scope === 'this' ? prefs.conv?.[convId] : prefs.all) ?? { bg: 'auto' };

  async function apply(look: Look | null) {
    setBusy(true);
    setError('');
    try {
      const next: ChatPrefs = { all: prefs.all, conv: { ...(prefs.conv ?? {}) } };
      if (scope === 'all') {
        if (look) next.all = look;
        else delete next.all;
      } else if (look) next.conv![convId] = look;
      else delete next.conv![convId];
      await savePrefs(next);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card form" role="dialog" aria-label="ตั้งค่าพื้นหลังแชต" onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>พื้นหลังแชต</h2>
          <button className="icon-btn" aria-label="ปิด" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </header>
        <div className="seg" role="tablist" aria-label="ใช้กับ">
          <button role="tab" aria-selected={scope === 'all'} className={scope === 'all' ? 'active' : ''} onClick={() => setScope('all')}>
            ทุกแชต
          </button>
          <button role="tab" aria-selected={scope === 'this'} className={scope === 'this' ? 'active' : ''} onClick={() => setScope('this')}>
            เฉพาะแชตนี้
          </button>
        </div>
        <div className="look-grid">
          {PRESETS.map((p) => (
            <button key={p.key} type="button" disabled={busy} className={'look-swatch' + (current.bg === p.key ? ' on' : '')} onClick={() => void apply({ bg: p.key })} aria-pressed={current.bg === p.key}>
              <span className="look-sample" style={{ background: p.css }}>
                <i className="s-them" />
                <i className="s-me" />
              </span>
              {p.label}
            </button>
          ))}
          <label className={'look-swatch' + (current.bg === 'image' ? ' on' : '')}>
            <span className="look-sample look-upload">
              <ImagePlus size={22} aria-hidden />
            </span>
            {busy ? 'กำลังอัปโหลด…' : 'รูปของฉัน'}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setBusy(true);
                uploadBackground(f)
                  .then((id) => apply({ bg: 'image', image: id }))
                  .catch((err) => (setError(errorMessage(err)), setBusy(false)));
              }}
            />
          </label>
        </div>
        {scope === 'this' && prefs.conv?.[convId] && (
          <button className="btn ghost small" disabled={busy} onClick={() => void apply(null)}>
            ใช้แบบเดียวกับทุกแชต
          </button>
        )}
        <p className="muted small">ตั้งค่านี้ผูกกับบัญชีของคุณ เปลี่ยนเครื่องก็ยังเหมือนเดิม คนอื่นไม่เห็นพื้นหลังที่คุณเลือก</p>
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
