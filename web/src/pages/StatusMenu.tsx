import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../lib/api';
import { quietChoices, quietIcon, quietLabel, quietNow, setMyStatus, statusText, useMyStatus, type QuietMode } from '../lib/quiet';

/** My status in the top bar: available, "do not disturb" or "in a meeting". */
export function StatusMenu() {
  const status = useMyStatus();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const ref = useRef<HTMLDivElement>(null);

  // A status with an end goes back to "available" on screen by itself.
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const quiet = quietNow(status, now) ? status.mode : '';
  const text = statusText(status, now);

  async function pick(mode: QuietMode, until?: number) {
    setError('');
    try {
      await setMyStatus(mode, until);
      setOpen(false);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="bell status-menu" ref={ref}>
      <button className={'btn ghost status-btn ' + (quiet || 'free')} aria-label={`สถานะของฉัน: ${text}`} title={`สถานะของฉัน: ${text}`} onClick={() => setOpen((v) => !v)}>
        <i aria-hidden />
        <span className="status-btn-label">{quiet ? quietLabel[quiet] : 'ว่าง'}</span>
      </button>
      {open && (
        <div className="bell-menu card status-pop" role="menu" aria-label="ตั้งสถานะ">
          <header>
            <strong>สถานะของฉัน</strong>
            <span className="muted small">{text}</span>
          </header>
          {status.auto && <p className="small notice status-auto">📅 คุณอยู่ในห้องประชุม ระบบตั้ง “ประชุมอยู่” ให้เองจนกว่าจะออกจากห้อง</p>}
          <button className={'status-free' + (quiet ? '' : ' on')} role="menuitem" onClick={() => pick('')}>
            <i aria-hidden /> ว่าง <span className="muted small">แจ้งเตือนตามปกติ</span>
          </button>
          {(['dnd', 'meeting'] as const).map((mode) => (
            <section key={mode} className={'status-group' + (quiet === mode ? ' on' : '')}>
              <strong>
                {quietIcon[mode]} {quietLabel[mode]}
              </strong>
              <div className="status-choices">
                {quietChoices(now).map((c) => (
                  <button key={c.label} className="chip" role="menuitem" aria-label={`${quietLabel[mode]} ${c.label}`} onClick={() => pick(mode, c.until)}>
                    {c.label}
                  </button>
                ))}
              </div>
            </section>
          ))}
          <p className="muted small pad">ระหว่างห้ามรบกวนหรือประชุมอยู่ ข้อความยังส่งถึงคุณตามปกติ แต่จะไม่มีเสียง ป๊อปอัป หรือแจ้งเตือนบนมือถือ รวมถึงข้อความด่วน (DING) และสายโทรเข้า</p>
          {error && (
            <p className="error small pad" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
