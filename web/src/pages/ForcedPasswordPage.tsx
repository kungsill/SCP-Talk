import { useState, type FormEvent } from 'react';
import { changePassword, errorMessage, logout } from '../lib/api';
import { useSession } from '../lib/session';
import { passwordProblem } from './LoginPage';

/** First login with the temporary staff password: set your own before anything else. */
export function ForcedPasswordPage() {
  const { user } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    const problem = passwordProblem(next);
    if (problem) return setError(problem);
    if (next === current) return setError('รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเริ่มต้น');
    if (next !== confirm) return setError('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน');
    setBusy(true);
    try {
      await changePassword(current, next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth">
      <form className="card auth-card" onSubmit={submit}>
        <img className="auth-logo" src="/logo.webp" alt="โรงพยาบาลสีชมพู" width={480} height={321} />
        <div className="brand-lg">
          <img className="brand-logo" src="/icon-192.png" alt="" />
          SCP Talk
        </div>
        <h1>ตั้งรหัสผ่านใหม่</h1>
        <p className="muted small">
          สวัสดี {user?.displayName} นี่คือการเข้าสู่ระบบครั้งแรกด้วยรหัสผ่านเริ่มต้น กรุณาตั้งรหัสผ่านของคุณเองก่อนใช้งาน
          และอย่าบอกรหัสผ่านนี้กับผู้อื่น
        </p>
        <label>
          รหัสผ่านปัจจุบัน
          <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
        </label>
        <label>
          รหัสผ่านใหม่
          <input type="password" autoComplete="new-password" required value={next} onChange={(e) => setNext(e.target.value)} aria-describedby="new-pw-hint" />
        </label>
        <span id="new-pw-hint" className="muted small hint">
          อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข
        </span>
        <label>
          ยืนยันรหัสผ่านใหม่
          <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          บันทึกรหัสผ่าน
        </button>
        <button type="button" className="btn ghost" onClick={() => logout().catch(() => undefined)}>
          ออกจากระบบ
        </button>
      </form>
    </main>
  );
}
