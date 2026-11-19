import { useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { passwordChecks } from '../lib/password';

/** Password input with a show/hide eye toggle button inside the field. */
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [show, setShow] = useState(false);
  const label = show ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน';
  return (
    <span className="pw-field">
      <input {...props} type={show ? 'text' : 'password'} />
      <button type="button" className="pw-toggle" aria-label={label} title={label} onClick={() => setShow((v) => !v)}>
        {show ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
      </button>
    </span>
  );
}

/** Live password requirement checklist shown while typing a new password. */
export function PasswordRules({ pw }: { pw: string }) {
  const checks = passwordChecks(pw);
  return (
    <ul className="pw-rules small" aria-label="เงื่อนไขรหัสผ่าน">
      <li className={checks.length ? 'ok' : ''}>อย่างน้อย 8 ตัวอักษร</li>
      <li className={checks.upper ? 'ok' : ''}>ตัวพิมพ์ใหญ่ (A-Z)</li>
      <li className={checks.lower ? 'ok' : ''}>ตัวพิมพ์เล็ก (a-z)</li>
      <li className={checks.digit ? 'ok' : ''}>ตัวเลข (0-9)</li>
      <li className={checks.special ? 'ok' : ''}>อักขระพิเศษ (เช่น . ! @ #)</li>
    </ul>
  );
}
