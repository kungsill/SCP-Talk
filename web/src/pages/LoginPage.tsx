import { useEffect, useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError, errorMessage, login, register } from '../lib/api';
import { isMeetingSite, talkSiteUrl } from '../lib/site';
import { passwordProblem } from '../lib/password';
import { useSession } from '../lib/session';
import { PasswordInput, PasswordRules } from './PasswordInput';

export { passwordProblem };

/** Only same-site paths may be used as a post-login destination. */
export function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.includes('\\') ? next : '/';
}

/** Why the server sent the browser back from a ThaID sign-in (?thaid=…). */
export const THAID_REASONS: Record<string, string> = {
  not_found: 'ไม่พบบัญชีที่ตรงกับเลขบัตรประชาชนใน ThaID กรุณาติดต่อ HRD เพื่อเพิ่มรายชื่อ',
  disabled: 'บัญชีนี้ถูกระงับการใช้งาน',
  cancelled: 'ยกเลิกการเข้าสู่ระบบด้วย ThaID แล้ว',
  expired: 'การเข้าสู่ระบบด้วย ThaID หมดเวลา กรุณากดปุ่มอีกครั้ง',
  rate_limited: 'พยายามเข้าสู่ระบบบ่อยเกินไป กรุณารอ 1 นาที',
  not_configured: 'ระบบยังไม่ได้ตั้งค่าการเข้าสู่ระบบด้วย ThaID',
  failed: 'เข้าสู่ระบบด้วย ThaID ไม่สำเร็จ กรุณาลองใหม่อีกครั้ง',
};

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
  const thaidReason = params.get('thaid');
  const [error, setError] = useState(thaidReason ? THAID_REASONS[thaidReason] || THAID_REASONS.failed : '');
  const [thaid, setThaid] = useState(false);
  const next = safeNext(params.get('next'));

  const meetingSite = isMeetingSite();
  useEffect(() => {
    api
      .serverInfo()
      .then((i) => {
        // The meeting site never signs people up: same accounts as SCP Talk.
        setRegMode(meetingSite ? 'closed' : i.registrationMode);
        setThaid(!!i.thaid);
      })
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
          {meetingSite ? 'SCP Meeting' : 'SCP Talk'}
        </div>
        <p className="auth-tagline">{meetingSite ? 'ประชุมออนไลน์ของโรงพยาบาล ใช้บัญชีเดียวกับ SCP Talk' : 'แชต งาน และเอกสารขององค์กร ในที่เดียว'}</p>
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
        {!registering && thaid && (
          <>
            {/* A plain link: the server answers with a redirect to ThaID. */}
            <a
              className="btn thaid-btn"
              href={
                meetingSite
                  ? talkSiteUrl() + '/api/v1/auth/thaid/start?site=meeting&next=' + encodeURIComponent(next)
                  : '/api/v1/auth/thaid/start?next=' + encodeURIComponent(next)
              }
            >
              <span className="thaid-mark" aria-hidden="true">
                Tha<b>ID</b>
              </span>
              ลงชื่อเข้าใช้ด้วย ThaID
            </a>
            <div className="auth-or">
              <span>หรือ</span>
            </div>
          </>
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
          <PasswordInput
            autoComplete={registering ? 'new-password' : 'current-password'}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {registering && <PasswordRules pw={password} />}
        {registering && (
          <>
            <label>
              ยืนยันรหัสผ่าน
              <PasswordInput autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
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
        {regMode === 'closed' && !meetingSite && <p className="muted small">ปิดรับสมัครสมาชิก กรุณาติดต่อผู้ดูแลระบบ</p>}
        {meetingSite && <p className="muted small">สำหรับเจ้าหน้าที่โรงพยาบาล ล็อกอินด้วย ThaID หรือรหัสที่ได้รับจากผู้ดูแลระบบ แขกภายนอกเข้าได้ทางลิงก์ที่ผู้จัดส่งให้เท่านั้น</p>}
        <p className="muted small auth-legal">
          การเข้าสู่ระบบถือว่ายอมรับ <a href="/terms">ข้อกำหนดการใช้งาน</a> และ <a href="/privacy">นโยบายความเป็นส่วนตัว</a>
        </p>
      </form>
    </main>
  );
}
