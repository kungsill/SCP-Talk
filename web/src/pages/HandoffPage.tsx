import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { errorMessage, exchangeHandoff } from '../lib/api';
import { safeNext } from './LoginPage';

/** Landing page for "open in browser" from the app: /handoff#code=... */
export function HandoffPage() {
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice; a code works once.
    started.current = true;
    const code = new URLSearchParams(location.hash.slice(1)).get('code');
    // Drop the code from the address bar and history immediately.
    history.replaceState(null, '', '/handoff');
    if (!code) {
      setError('ลิงก์ไม่ถูกต้อง กรุณากดจากแอปอีกครั้ง');
      return;
    }
    exchangeHandoff(code)
      .then((next) => navigate(safeNext(next), { replace: true }))
      .catch((e) => setError(errorMessage(e)));
  }, [navigate]);

  return (
    <main className="auth">
      <div className="card auth-card">
        {error ? (
          <>
            <p className="error" role="alert">
              {error}
            </p>
            <Link className="btn" to="/login">
              เข้าสู่ระบบด้วยอีเมล
            </Link>
          </>
        ) : (
          <p className="muted">กำลังเปิดจากแอป…</p>
        )}
      </div>
    </main>
  );
}
