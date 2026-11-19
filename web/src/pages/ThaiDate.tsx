import { useRef } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';

// Month and day pickers that read the Thai way (19 พ.ย. 2569, 24-hour time),
// whatever language the browser is set to.

export const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
export const THAI_MONTHS_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const WEEKDAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];

/** "2026-11-19" → "พฤหัสบดี 19 พ.ย. 2569" (or without the weekday). */
export function thaiDate(iso: string, weekday = false): string {
  const [y, m, d] = iso.split('-').map(Number);
  const s = `${d} ${THAI_MONTHS_SHORT[m - 1]} ${y + 543}`;
  return weekday ? `${WEEKDAYS[new Date(y, m - 1, d).getDay()]} ${s}` : s;
}

function shiftMonth(ym: string, by: number): string {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function shiftDay(iso: string, by: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(y, m - 1, d + by);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

/** ‹ พฤศจิกายน 2569 › with a month list in the middle. */
export function MonthPicker({ value, max, onChange, label }: { value: string; max?: string; onChange: (ym: string) => void; label: string }) {
  const [y, m] = value.split('-').map(Number);
  const maxYear = max ? Number(max.slice(0, 4)) : y + 1;
  const years = Array.from({ length: 6 }, (_, i) => maxYear - 5 + i);
  const next = shiftMonth(value, 1);
  return (
    <div className="date-pick" role="group" aria-label={label}>
      <button type="button" className="icon-btn" aria-label="เดือนก่อน" onClick={() => onChange(shiftMonth(value, -1))}>
        <ChevronLeft size={18} aria-hidden />
      </button>
      <select aria-label="เดือน" value={m} onChange={(e) => onChange(`${y}-${String(e.target.value).padStart(2, '0')}`)}>
        {THAI_MONTHS.map((n, i) => (
          <option key={n} value={i + 1} disabled={!!max && `${y}-${String(i + 1).padStart(2, '0')}` > max}>
            {n}
          </option>
        ))}
      </select>
      <select aria-label="ปี" value={y} onChange={(e) => onChange(`${e.target.value}-${String(m).padStart(2, '0')}`)}>
        {years.map((yy) => (
          <option key={yy} value={yy}>
            {yy + 543}
          </option>
        ))}
      </select>
      <button type="button" className="icon-btn" aria-label="เดือนถัดไป" disabled={!!max && next > max} onClick={() => onChange(next)}>
        <ChevronRight size={18} aria-hidden />
      </button>
    </div>
  );
}

/** ‹ พฤหัสบดี 19 พ.ย. 2569 › — tap the date to open the calendar. */
export function DayPicker({ value, max, onChange, label }: { value: string; max?: string; onChange: (iso: string) => void; label: string }) {
  const input = useRef<HTMLInputElement>(null);
  const next = shiftDay(value, 1);
  return (
    <div className="date-pick" role="group" aria-label={label}>
      <button type="button" className="icon-btn" aria-label="วันก่อน" onClick={() => onChange(shiftDay(value, -1))}>
        <ChevronLeft size={18} aria-hidden />
      </button>
      <label className="date-face">
        <CalendarDays size={16} aria-hidden />
        <span>{thaiDate(value, true)}</span>
        <input
          ref={input}
          type="date"
          value={value}
          max={max}
          aria-label="วันที่"
          onClick={() => input.current?.showPicker?.()}
          onChange={(e) => e.target.value && onChange(e.target.value)}
        />
      </label>
      <button type="button" className="icon-btn" aria-label="วันถัดไป" disabled={!!max && next > max} onClick={() => onChange(next)}>
        <ChevronRight size={18} aria-hidden />
      </button>
    </div>
  );
}

/** 24-hour time as hour and minute lists (browsers may show AM/PM otherwise). */
export function TimeField({ value, onChange, label }: { value: string; onChange: (hm: string) => void; label: string }) {
  const [h, m] = (value || '00:00').split(':');
  const minutes = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));
  if (!minutes.includes(m)) minutes.push(m);
  minutes.sort();
  return (
    <span className="time-field" role="group" aria-label={label}>
      <select aria-label={label + ' ชั่วโมง'} value={h} onChange={(e) => onChange(`${e.target.value}:${m}`)}>
        {Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')).map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
      <span aria-hidden>:</span>
      <select aria-label={label + ' นาที'} value={m} onChange={(e) => onChange(`${h}:${e.target.value}`)}>
        {minutes.map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
      <span className="muted small">น.</span>
    </span>
  );
}

/** A date box that reads the Thai way; tap to open the calendar. Empty = placeholder. */
export function DateField({ value, onChange, label, placeholder = 'เลือกวันที่' }: { value: string; onChange: (iso: string) => void; label: string; placeholder?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <label className={'date-pick date-face date-field' + (value ? '' : ' empty')}>
      <CalendarDays size={16} aria-hidden />
      <span>{value ? thaiDate(value, true) : placeholder}</span>
      <input ref={input} type="date" value={value} aria-label={label} onClick={() => input.current?.showPicker?.()} onChange={(e) => onChange(e.target.value)} required />
    </label>
  );
}
