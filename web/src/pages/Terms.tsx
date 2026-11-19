import { useState } from 'react';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { acceptTerms, errorMessage } from '../lib/api';
import { TERMS, TERMS_DATE, TERMS_VERSION } from '../lib/terms';

/** First visit (and each new version): read and accept, or sign out. */
export function TermsDialog({ onSignOut }: { onSignOut: () => void }) {
  const [agree, setAgree] = useState(false);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="dialog-backdrop terms-backdrop">
      <div className="dialog card terms-dialog" role="dialog" aria-modal="true" aria-labelledby="terms-title">
        <span className="terms-icon" aria-hidden>
          <ShieldCheck size={26} />
        </span>
        <h2 id="terms-title">ข้อกำหนดและความเป็นส่วนตัว</h2>
        <p className="terms-intro">
          ก่อนใช้ SCP Talk โปรดอ่านและยอมรับ{' '}
          <button type="button" className="link-btn" onClick={() => setFull((v) => !v)} aria-expanded={full}>
            ข้อกำหนดการใช้งานและนโยบายความเป็นส่วนตัว
          </button>{' '}
          ของโรงพยาบาลสีชมพู (ฉบับวันที่ {TERMS_DATE})
        </p>
        {full ? (
          <div className="terms-points terms-full">
            {TERMS.map((t, i) => (
              <section key={t.title}>
                <h3>
                  {i + 1}. {t.title}
                </h3>
                <ul>
                  {t.full.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <ul className="terms-points">
            {TERMS.map((t) => (
              <li key={t.title}>
                <strong>{t.title}:</strong> {t.short}
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="link-btn small terms-more" onClick={() => setFull((v) => !v)}>
          {full ? 'ดูแบบสรุป' : 'อ่านฉบับเต็ม'}
        </button>
        <label className="terms-agree">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>ฉันได้อ่านและยอมรับข้อกำหนดการใช้งาน และยินยอมให้โรงพยาบาลสีชมพูเก็บและใช้ข้อมูลส่วนบุคคลของฉัน รวมถึงข้อมูลใบหน้าเพื่อยืนยันตัวตนตอนลงเวลา ตามนโยบายความเป็นส่วนตัวนี้</span>
        </label>
        {error && <p className="error small">{error}</p>}
        <button
          type="button"
          className="btn primary terms-accept"
          disabled={!agree || busy}
          onClick={() => {
            setBusy(true);
            setError('');
            acceptTerms(TERMS_VERSION)
              .catch((e) => setError(errorMessage(e)))
              .finally(() => setBusy(false));
          }}
        >
          ยอมรับและเริ่มใช้งาน
        </button>
        <button type="button" className="link-btn terms-decline" onClick={onSignOut}>
          ไม่ยอมรับ และออกจากระบบ
        </button>
      </div>
    </div>
  );
}

/** The full text, kept at the top of the announcements page. */
export function TermsCard({ acceptedAt }: { acceptedAt?: number }) {
  const [open, setOpen] = useState(() => location.hash === '#terms');
  return (
    <section className={'card terms-card' + (open ? ' open' : '')} id="terms" aria-labelledby="terms-card-title">
      <button type="button" className="terms-card-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="terms-icon small" aria-hidden>
          <ShieldCheck size={20} />
        </span>
        <span className="grow">
          <span className="terms-pin">📌 ประกาศถาวร</span>
          <strong id="terms-card-title">ข้อกำหนดการใช้งานและนโยบายความเป็นส่วนตัว</strong>
          <span className="muted small">
            ฉบับวันที่ {TERMS_DATE}
            {acceptedAt ? ` · คุณยอมรับเมื่อ ${new Date(acceptedAt).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
          </span>
        </span>
        <ChevronDown size={20} aria-hidden className="terms-chevron" />
      </button>
      {open && (
        <div className="terms-full">
          {TERMS.map((t, i) => (
            <section key={t.title}>
              <h3>
                {i + 1}. {t.title}
              </h3>
              <ul>
                {t.full.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}
