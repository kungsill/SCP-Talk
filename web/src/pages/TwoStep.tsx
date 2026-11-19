import { useState, type FormEvent } from 'react';
import qrcode from 'qrcode-generator';
import { Copy, Download, KeyRound, ShieldCheck, ShieldOff } from 'lucide-react';
import { errorMessage, request } from '../lib/api';
import { saveBlob } from '../lib/download';
import { PasswordInput } from './PasswordInput';

// Two-step sign-in (Authenticator app): turn on with password -> QR -> code,
// keep the backup codes; turn off with password + code.

type Step = { kind: 'idle' } | { kind: 'password' } | { kind: 'scan'; secret: string; uri: string } | { kind: 'codes'; codes: string[] } | { kind: 'off' };

function QR({ text }: { text: string }) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  // An <img> from the library's own SVG text: no HTML from outside is injected.
  const svg = q.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  return <img className="mfa-qr" alt="คิวอาร์โค้ดสำหรับแอป Authenticator" src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)} />;
}

export function TwoStep({ enabled, important, onChange }: { enabled: boolean; important: boolean; onChange: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const reset = () => (setStep({ kind: 'idle' }), setPassword(''), setCode(''), setError(''));

  if (step.kind === 'idle')
    return (
      <div className={'mfa-box' + (!enabled && important ? ' warn' : '')}>
        {enabled ? (
          <>
            <p className="small">
              <ShieldCheck size={16} aria-hidden className="inline-icon ok-text" /> เข้าสู่ระบบต้องใช้รหัสจากแอป Authenticator ด้วย
            </p>
            <button className="btn ghost small" onClick={() => setStep({ kind: 'off' })}>
              <ShieldOff size={15} aria-hidden /> ปิดการยืนยัน 2 ขั้นตอน
            </button>
          </>
        ) : (
          <>
            <p className="small">
              {important ? <strong>บัญชีผู้ดูแลแก้ไขข้อมูลบุคลากรได้ ควรเปิดการยืนยัน 2 ขั้นตอน </strong> : 'เพิ่มความปลอดภัย: '}
              ถึงรหัสผ่านหลุด คนอื่นก็เข้าบัญชีไม่ได้ถ้าไม่มีมือถือของคุณ
            </p>
            <button className="btn primary small" onClick={() => setStep({ kind: 'password' })}>
              <KeyRound size={15} aria-hidden /> เปิดการยืนยัน 2 ขั้นตอน
            </button>
          </>
        )}
      </div>
    );

  if (step.kind === 'password' || step.kind === 'off') {
    const off = step.kind === 'off';
    const submit = (e: FormEvent) => {
      e.preventDefault();
      void run(async () => {
        if (off) {
          await request<null>('POST', '/api/v1/me/mfa/disable', { password, code: code.replace(/\s/g, '') });
          reset();
          onChange();
        } else {
          const r = await request<{ secret: string; uri: string }>('POST', '/api/v1/me/mfa/setup', { password });
          setPassword('');
          setStep({ kind: 'scan', ...r });
        }
      });
    };
    return (
      <form className="mfa-box form" onSubmit={submit}>
        <strong>{off ? 'ปิดการยืนยัน 2 ขั้นตอน' : 'ขั้นที่ 1: ยืนยันรหัสผ่าน'}</strong>
        <label>
          รหัสผ่านปัจจุบัน
          <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
        </label>
        {off && (
          <label>
            รหัส 6 หลักจากแอป (หรือรหัสสำรอง)
            <input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required />
          </label>
        )}
        {error && <p className="error small">{error}</p>}
        <div className="upload-actions">
          <button type="button" className="btn ghost" onClick={reset}>
            ยกเลิก
          </button>
          <button className={'btn ' + (off ? 'danger' : 'primary')} disabled={busy}>
            {off ? 'ปิด' : 'ถัดไป'}
          </button>
        </div>
      </form>
    );
  }

  if (step.kind === 'scan')
    return (
      <form
        className="mfa-box form"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const r = await request<{ recoveryCodes: string[] }>('POST', '/api/v1/me/mfa/enable', { code: code.replace(/\s/g, '') });
            setCode('');
            setStep({ kind: 'codes', codes: r.recoveryCodes });
            onChange();
          });
        }}
      >
        <strong>ขั้นที่ 2: เพิ่มบัญชีในแอป Authenticator</strong>
        <p className="small muted">ใช้แอป Google Authenticator หรือ Microsoft Authenticator บนมือถือ แล้วสแกนคิวอาร์นี้</p>
        <div className="mfa-scan">
          <QR text={step.uri} />
          <div className="mfa-manual small">
            <a className="btn ghost small" href={step.uri}>
              เปิดในแอปบนมือถือเครื่องนี้
            </a>
            <span className="muted">หรือพิมพ์รหัสนี้ในแอปเอง:</span>
            <code className="mfa-secret">{step.secret.match(/.{1,4}/g)?.join(' ')}</code>
          </div>
        </div>
        <label>
          ขั้นที่ 3: ใส่รหัส 6 หลักที่แอปแสดง
          <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
        </label>
        {error && <p className="error small">{error}</p>}
        <div className="upload-actions">
          <button type="button" className="btn ghost" onClick={reset}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={busy}>
            เปิดใช้งาน
          </button>
        </div>
      </form>
    );

  const text = 'รหัสสำรอง SCP Talk (ใช้ได้รหัสละ 1 ครั้ง ถ้ามือถือหาย)\n\n' + step.codes.join('\n') + '\n';
  return (
    <div className="mfa-box">
      <strong>
        <ShieldCheck size={16} aria-hidden className="inline-icon ok-text" /> เปิดการยืนยัน 2 ขั้นตอนแล้ว
      </strong>
      <p className="small">
        <strong>เก็บรหัสสำรองนี้ไว้ในที่ปลอดภัย</strong> ถ้ามือถือหายหรือลบแอป ใช้รหัสเหล่านี้เข้าสู่ระบบแทนได้ รหัสละ 1 ครั้ง ระบบจะไม่แสดงอีก
      </p>
      <ol className="mfa-codes">
        {step.codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      <div className="upload-actions">
        <button type="button" className="btn ghost small" onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}>
          <Copy size={15} aria-hidden /> {copied ? 'คัดลอกแล้ว' : 'คัดลอก'}
        </button>
        <button type="button" className="btn ghost small" onClick={() => void saveBlob(new Blob([text], { type: 'text/plain' }), 'scp-talk-รหัสสำรอง.txt')}>
          <Download size={15} aria-hidden /> บันทึกเป็นไฟล์
        </button>
        <button type="button" className="btn primary small" onClick={reset}>
          เก็บไว้แล้ว
        </button>
      </div>
    </div>
  );
}
