import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { DisconnectButton, MediaDeviceMenu, TrackToggle, useLocalParticipant } from '@livekit/components-react';
import { Track } from 'livekit-client';
import { PhoneOff, X } from 'lucide-react';
import { SCREEN_CAPTURE } from '../lib/screenshare';

/** True while the window is phone-sized (the bar then keeps only the main buttons). */
export function useNarrow(query = '(max-width: 700px)') {
  const [on, setOn] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const h = () => setOn(m.matches);
    h();
    m.addEventListener('change', h);
    return () => m.removeEventListener('change', h);
  }, [query]);
  return on;
}

type BarButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: ReactNode;
  /** The button's name; also shown beside the icon on wide screens when `wide` is set. */
  label: string;
  /** Show the label from this width up: 'md' (900px) or 'lg' (1280px). Otherwise icon only, name in the tooltip. */
  wide?: 'md' | 'lg';
  active?: boolean;
  badge?: number;
  badgeLabel?: string;
  /** A small number beside the icon, always shown (e.g. how many people are in). */
  count?: number;
};

/** A round control bar button: an icon, a label on wide screens, and a red count. */
export function BarButton({ icon, label, wide, active, badge, badgeLabel, count, className, ...rest }: BarButtonProps) {
  return (
    <button type="button" className={'lk-button bar-btn' + (active ? ' active' : '') + (className ? ' ' + className : '')} aria-label={label} title={label} aria-pressed={active} {...rest}>
      {icon}
      {count !== undefined && <span className="bar-count">{count}</span>}
      {wide && <span className={'bar-label ' + wide}>{label}</span>}
      {!!badge && badge > 0 && (
        <span className="badge" aria-label={badgeLabel}>
          {badge}
        </span>
      )}
    </button>
  );
}

/** Microphone or camera on/off, with the device list beside it. */
export function DeviceToggle({ kind }: { kind: 'mic' | 'cam' }) {
  const mic = kind === 'mic';
  const label = mic ? 'ไมโครโฟน' : 'กล้อง';
  return (
    <div className="lk-button-group bar-device">
      <TrackToggle source={mic ? Track.Source.Microphone : Track.Source.Camera} className="lk-button bar-btn" aria-label={label} title={label} onDeviceError={() => undefined}>
        <span className="bar-label md">{label}</span>
      </TrackToggle>
      <div className="lk-button-group-menu">
        <MediaDeviceMenu kind={mic ? 'audioinput' : 'videoinput'} title={mic ? 'เลือกไมโครโฟน' : 'เลือกกล้อง'} aria-label={mic ? 'เลือกไมโครโฟน' : 'เลือกกล้อง'} />
      </div>
    </div>
  );
}

/** Whether this browser can share its screen at all (phones mostly cannot). */
export const canShareScreen = () => !!navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function';

/** Share my screen, or stop. `sheet` draws it as a tile of the "more" sheet. */
export function ShareToggle({ sheet }: { sheet?: boolean }) {
  const { isScreenShareEnabled: on } = useLocalParticipant();
  const label = on ? 'หยุดแชร์จอ' : 'แชร์จอ';
  return (
    <TrackToggle
      source={Track.Source.ScreenShare}
      className={sheet ? 'sheet-item' : 'lk-button bar-btn'}
      aria-label={label}
      title={label}
      captureOptions={SCREEN_CAPTURE}
      onDeviceError={() => undefined}
    >
      <span className={sheet ? 'sheet-label' : 'bar-label md'}>{label}</span>
    </TrackToggle>
  );
}

export function LeaveButton() {
  return (
    <DisconnectButton className="lk-disconnect-button bar-btn bar-leave" aria-label="ออกจากห้อง" title="ออกจากห้อง">
      <PhoneOff size={20} aria-hidden />
      <span className="bar-label md">ออกจากห้อง</span>
    </DisconnectButton>
  );
}

/** Phone: the buttons that do not fit the bar, as a sheet from the bottom. */
export function MoreSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  return (
    <>
      <div className="room-scrim" onClick={onClose} aria-hidden />
      <div className="room-sheet" role="dialog" aria-label="เพิ่มเติม">
        <div className="room-sheet-head">
          <span className="room-sheet-grip" aria-hidden />
          <button type="button" className="room-sheet-close" aria-label="ปิด" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="room-sheet-grid">{children}</div>
      </div>
    </>
  );
}

/** One tile of the "more" sheet. */
export function SheetItem({ icon, label, active, badge, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: ReactNode; label: string; active?: boolean; badge?: number }) {
  return (
    <button type="button" className={'sheet-item' + (active ? ' active' : '')} aria-pressed={active} {...rest}>
      <span className="sheet-icon">
        {icon}
        {!!badge && badge > 0 && <span className="badge">{badge}</span>}
      </span>
      <span className="sheet-label">{label}</span>
    </button>
  );
}
