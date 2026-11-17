import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError, errorMessage, login, register } from '../lib/api';
import { useSession } from '../lib/session';

/** Only same-site paths may be used as a post-login destination. */
export function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.includes('\\') ? next : '/';
}

/** Mirrors the server rule: 8+ characters with letters and digits. */
export function passwordProblem(pw: string): string {
  if ([...pw].length < 8) return 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร';
  if (!/[0-9]/.test(pw) || !/[^0-9\s]/.test(pw)) return 'รหัสผ่านต้องมีทั้งตัวอักษรและตัวเลข';
  return '';
}

export function LoginPage() {
  const { user, ready } = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'login' | 'register'>(params.get('mode') === 'register' ? 'register' : 'login');
  const [regMode, setRegMode] = useState('open');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [invite, setInvite] = useState('');
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const next = safeNext(params.get('next'));

  useEffect(() => {
    api
      .serverInfo()
      .then((i) => setRegMode(i.registrationMode))
      .catch(() => undefined);
  }, []);

  if (ready && user) return <Navigate to={next} replace />;
  const registering = mode === 'register' && regMode !== 'closed';

  function switchMode(m: 'login' | 'register') {
    setMode(m);
    setError('');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (registering) {
      const problem = passwordProblem(password);
      if (problem) return setError(problem);
      if (password !== confirm) return setError('รหัสผ่านทั้งสองช่องไม่ตรงกัน');
    }
    setBusy(true);
    try {
      if (registering) {
        await register({ email: email.trim(), password, displayName: name.trim(), inviteCode: invite.trim() });
      } else {
        await login(email.trim(), password, needCode ? code.trim() : undefined);
      }
      navigate(next, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'mfa_required') setNeedCode(true);
      else setError(errorMessage(err));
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
        <p className="auth-tagline">แชต งาน และเอกสารขององค์กร ในที่เดียว</p>
        {regMode !== 'closed' && (
          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={!registering} className={!registering ? 'active' : ''} onClick={() => switchMode('login')}>
              เข้าสู่ระบบ
            </button>
            <button type="button" role="tab" aria-selected={registering} className={registering ? 'active' : ''} onClick={() => switchMode('register')}>
              สมัครสมาชิก
            </button>
          </div>
        )}
        {registering && (
          <label>
            ชื่อ-นามสกุล (ที่แสดง)
            <input required maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </label>
        )}
        <label>
          {registering ? 'อีเมล' : 'เลขบัตรประชาชนหรืออีเมล'}
          <input
            type={registering ? 'email' : 'text'}
            autoComplete={registering ? 'email' : 'username'}
            autoCapitalize="none"
            spellCheck={false}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus={!registering}
          />
        </label>
        <label>
          รหัสผ่าน
          <input
            type="password"
            autoComplete={registering ? 'new-password' : 'current-password'}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-describedby={registering ? 'pw-hint' : undefined}
          />
        </label>
        {registering && (
          <span id="pw-hint" className="muted small hint">
            อย่างน้อย 8 ตัว มีทั้งตัวอักษรและตัวเลข
          </span>
        )}
        {registering && (
          <>
            <label>
              ยืนยันรหัสผ่าน
              <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </label>
            <label>
              {regMode === 'invite' ? 'รหัสเชิญองค์กร' : 'รหัสเชิญองค์กร (ถ้ามี)'}
              <input required={regMode === 'invite'} autoCapitalize="characters" value={invite} onChange={(e) => setInvite(e.target.value)} />
            </label>
          </>
        )}
        {!registering && needCode && (
          <label>
            รหัสยืนยัน 6 หลัก หรือรหัสสำรอง
            <input inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          {busy ? 'กรุณารอสักครู่…' : registering ? 'สมัครสมาชิก' : 'เข้าสู่ระบบ'}
        </button>
        {regMode === 'closed' && <p className="muted small">ปิดรับสมัครสมาชิก กรุณาติดต่อผู้ดูแลระบบ</p>}
      </form>
    </main>
  );
}
