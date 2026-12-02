import { useCallback, useEffect, useState } from 'react';
import { Copy, Link2, Link2Off, Share2, UserPlus } from 'lucide-react';
import { api, errorMessage, guestLinkUrl, type GuestLink } from '../lib/api';
import { externalBrowserUrl } from '../lib/inapp';

/** Hosts: turn on a link for people outside the hospital, copy or share it, turn it off. */
export function GuestLinkCard({ meetingId, title, compact = false }: { meetingId: string; title: string; compact?: boolean }) {
  const [link, setLink] = useState<GuestLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => api.guestLink(meetingId).then(setLink).catch((e) => setError(errorMessage(e))), [meetingId]);
  useEffect(() => {
    void load();
    const t = window.setInterval(load, 15_000);
    return () => window.clearInterval(t);
  }, [load]);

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

  if (!link) return error ? <p className="error small">{error}</p> : null;
  const base = link.url || (link.token ? guestLinkUrl(link.token) : '');
  // Sent by LINE: tapping it opens Chrome / Safari, where mic and camera work.
  const url = base ? externalBrowserUrl(base) : '';
  const text = `ขอเชิญเข้าร่วมประชุม "${title}"\n${url}`;

  return (
    <div className={'guest-link' + (compact ? ' compact' : '')}>
      <div className="guest-link-head">
        <UserPlus size={18} aria-hidden />
        <strong>ลิงก์สำหรับแขก (คนนอกโรงพยาบาล)</strong>
        {link.enabled && <span className="sbadge ok">เปิดอยู่</span>}
      </div>
      {!link.enabled ? (
        <>
          <p className="muted small">แขกเปิดลิงก์แล้วพิมพ์ชื่อได้เลย ไม่ต้องสมัคร รอโฮสต์กดอนุญาตก่อนเข้าห้อง (หรือตั้งให้เข้าได้ทันที) และเห็นได้แค่ห้องประชุมนี้</p>
          <button type="button" className="btn small" disabled={busy} onClick={() => void run(async () => setLink(await api.openGuestLink(meetingId)))}>
            <Link2 size={15} aria-hidden /> เปิดลิงก์สำหรับแขก
          </button>
        </>
      ) : (
        <>
          <div className="guest-url">
            <input readOnly value={url} aria-label="ลิงก์สำหรับแขก" onFocus={(e) => e.target.select()} />
            <button
              type="button"
              className="btn small"
              onClick={() =>
                void navigator.clipboard?.writeText(text).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                })
              }
            >
              <Copy size={15} aria-hidden /> {copied ? 'คัดลอกแล้ว' : 'คัดลอก'}
            </button>
            {typeof navigator.share === 'function' && (
              <button type="button" className="btn small" onClick={() => void navigator.share({ title, text }).catch(() => undefined)}>
                <Share2 size={15} aria-hidden /> แชร์
              </button>
            )}
          </div>
          <label className="guest-auto">
            <input
              type="checkbox"
              checked={!!link.autoAdmit}
              disabled={busy}
              onChange={(e) => {
                const on = e.target.checked;
                if (on && !window.confirm('ให้แขกเข้าห้องได้ทันทีโดยไม่ต้องรออนุญาต?\nใครได้ลิงก์นี้ไปก็เข้าห้องได้เลย ส่งลิงก์ให้เฉพาะคนที่เชิญ')) return;
                void run(async () => setLink(await api.setGuestAutoAdmit(meetingId, on)));
              }}
            />
            <span>
              <strong>แขกเข้าห้องได้ทันที ไม่ต้องรออนุญาต</strong>
              <span className="muted small"> · ใช้เมื่อไม่มีโฮสต์อยู่ในห้องคอยกดอนุญาต ใครได้ลิงก์ก็เข้าได้เลย</span>
            </span>
          </label>
          <p className="muted small">
            {link.waiting > 0 ? <strong>แขกรออนุญาต {link.waiting} คน · </strong> : ''}
            {link.admitted > 0 ? `แขกในห้อง ${link.admitted} คน · ` : ''}
            {link.autoAdmit ? 'แขกเข้าห้องได้เอง · ' : 'อนุญาตแขกได้ในห้องประชุม (รายชื่อ › รอเข้าห้อง) · '}
            ลิงก์หมดอายุเองเมื่อจบการประชุม
          </p>
          <button
            type="button"
            className="btn ghost small danger-text"
            disabled={busy}
            onClick={() => {
              if (window.confirm('ปิดลิงก์สำหรับแขก? แขกที่อยู่ในห้องจะถูกเชิญออก และลิงก์เดิมจะใช้ไม่ได้')) void run(async () => (await api.closeGuestLink(meetingId), await load()));
            }}
          >
            <Link2Off size={15} aria-hidden /> ปิดลิงก์
          </button>
        </>
      )}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}
