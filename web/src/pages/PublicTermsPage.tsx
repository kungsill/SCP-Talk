import { useEffect } from 'react';
import { Link } from 'react-router';
import { TERMS, TERMS_DATE } from '../lib/terms';

/**
 * The terms of use and privacy notice, open to anyone without signing in:
 * /terms and /privacy (the address given when registering with ThaID and
 * other services). Same text people accept inside the app.
 */
export function PublicTermsPage({ focus }: { focus: 'terms' | 'privacy' }) {
  const title = focus === 'privacy' ? 'นโยบายความเป็นส่วนตัว' : 'ข้อกำหนดการใช้งาน';
  useEffect(() => {
    document.title = `${title} · SCP Talk`;
  }, [title]);
  return (
    <main className="auth public-terms">
      <article className="card public-terms-card">
        <img className="auth-logo" src="/logo.webp" alt="โรงพยาบาลสีชมพู" width={480} height={321} />
        <h1>ข้อกำหนดการใช้งานและนโยบายความเป็นส่วนตัว</h1>
        <p className="muted">
          SCP Talk ระบบสื่อสารภายในของโรงพยาบาลสีชมพู · ฉบับวันที่ {TERMS_DATE}
        </p>
        {TERMS.map((t, i) => (
          <section key={t.title}>
            <h2>
              {i + 1}. {t.title}
            </h2>
            <ul>
              {t.full.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        ))}
        <p className="muted small">
          สอบถามหรือใช้สิทธิเกี่ยวกับข้อมูลส่วนบุคคล ติดต่องานเทคโนโลยีสารสนเทศ โรงพยาบาลสีชมพู
        </p>
        <Link className="btn" to="/login">
          เข้าสู่ระบบ SCP Talk
        </Link>
      </article>
    </main>
  );
}
