import { useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, HardDrive, Table2 } from 'lucide-react';
import { errorMessage, request } from '../lib/api';
import { formatTime } from '../lib/time';
import { useOrg } from './Layout';

// สถิติการใช้งาน: how the organization uses SCP Talk, and the server's health.

interface DayCount {
  day: string;
  messages: number;
  senders: number;
  clockIns: number;
}
interface OrgStats {
  members: number;
  onlineNow: number;
  activeToday: number;
  active7d: number;
  neverSignedIn: number;
  onDutyNow: number;
  clockedInToday: number;
  messagesToday: number;
  days: DayCount[];
  topGroups: { id: string; name: string; messages: number; members: number }[];
}
interface Health {
  uptimeSeconds: number;
  diskFreeBytes: number;
  diskTotalBytes: number;
  filesBytes: number;
  lastBackupAt: number | null;
  online: number;
  events: { kind: string; detail: string; createdAt: number }[];
}

const gb = (b: number) => (b / 1024 ** 3).toFixed(b < 10 * 1024 ** 3 ? 1 : 0) + ' GB';
const dayLabel = (d: string) => {
  const [, m, dd] = d.split('-');
  return `${Number(dd)}/${Number(m)}`;
};
const weekday = (d: string) => ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'][new Date(d + 'T00:00:00').getDay()];

export function StatsPage() {
  const { org } = useOrg();
  const [stats, setStats] = useState<OrgStats | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState('');
  const [table, setTable] = useState(false);

  useEffect(() => {
    if (!org) return;
    let live = true;
    const load = () => {
      request<OrgStats>('GET', `/api/v1/orgs/${encodeURIComponent(org.id)}/stats`)
        .then((s) => live && setStats(s))
        .catch((e) => live && setError(errorMessage(e)));
      request<Health>('GET', '/api/v1/admin/health')
        .then((h) => live && setHealth(h))
        .catch(() => undefined);
    };
    load();
    const t = window.setInterval(load, 60_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [org]);

  if (error) return <p className="error">{error}</p>;
  if (!stats) return <p className="muted">กำลังโหลดสถิติ…</p>;
  const diskPct = health && health.diskTotalBytes ? Math.round((health.diskFreeBytes / health.diskTotalBytes) * 100) : null;
  const backupAge = health?.lastBackupAt ? (Date.now() - health.lastBackupAt) / 3600_000 : null;

  return (
    <div className="stats-page">
      <header className="page-head">
        <h1>สถิติการใช้งาน</h1>
        <p className="muted small">{org?.name} · อัปเดตทุก 1 นาที</p>
      </header>

      <section className="stat-tiles" aria-label="ภาพรวม">
        <Tile label="ใช้งานวันนี้" value={stats.activeToday} of={stats.members} hint={`7 วัน: ${stats.active7d} คน`} />
        <Tile label="ออนไลน์ตอนนี้" value={stats.onlineNow} of={stats.members} />
        <Tile label="กำลังปฏิบัติงาน" value={stats.onDutyNow} hint={`ลงเวลาเข้าวันนี้ ${stats.clockedInToday} คน`} />
        <Tile label="ข้อความวันนี้" value={stats.messagesToday} />
        <Tile label="ยังไม่เคยเข้าใช้" value={stats.neverSignedIn} of={stats.members} hint="ควรแจ้งให้เข้าระบบ" />
      </section>

      <section className="card stats-card">
        <div className="stats-card-head">
          <h2>14 วันที่ผ่านมา</h2>
          <button type="button" className="btn ghost small" onClick={() => setTable((v) => !v)} aria-pressed={table}>
            <Table2 size={15} aria-hidden /> {table ? 'ดูเป็นกราฟ' : 'ดูเป็นตาราง'}
          </button>
        </div>
        {table ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>วันที่</th>
                  <th className="num">ข้อความ</th>
                  <th className="num">คนที่ส่งข้อความ</th>
                  <th className="num">ลงเวลาเข้า (คน)</th>
                </tr>
              </thead>
              <tbody>
                {[...stats.days].reverse().map((d) => (
                  <tr key={d.day}>
                    <td>
                      {weekday(d.day)} {dayLabel(d.day)}
                    </td>
                    <td className="num">{d.messages.toLocaleString()}</td>
                    <td className="num">{d.senders.toLocaleString()}</td>
                    <td className="num">{d.clockIns.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="stats-charts">
            <BarChart title="ข้อความต่อวัน" unit="ข้อความ" days={stats.days} value={(d) => d.messages} extra={(d) => `${d.senders} คนส่ง`} />
            <BarChart title="ลงเวลาเข้างานต่อวัน" unit="คน" days={stats.days} value={(d) => d.clockIns} />
          </div>
        )}
      </section>

      <div className="stats-two">
        <section className="card stats-card">
          <h2>กลุ่มที่คุยกันมากที่สุด (7 วัน)</h2>
          {stats.topGroups.length === 0 ? (
            <p className="muted small">ยังไม่มีข้อความในกลุ่มสัปดาห์นี้</p>
          ) : (
            <ol className="top-groups">
              {stats.topGroups.map((g) => (
                <li key={g.id}>
                  <span className="ellipsis">{g.name}</span>
                  <span className="muted small">{g.members} คน</span>
                  <strong>{g.messages.toLocaleString()}</strong>
                </li>
              ))}
            </ol>
          )}
        </section>

        {health && (
          <section className="card stats-card">
            <h2>สถานะเซิร์ฟเวอร์</h2>
            <ul className="health-list">
              <li className={diskPct !== null && diskPct < 10 ? 'bad' : 'ok'}>
                <HardDrive size={17} aria-hidden />
                <span>
                  ดิสก์ว่าง <strong>{gb(health.diskFreeBytes)}</strong> จาก {gb(health.diskTotalBytes)} ({diskPct}%) · ไฟล์ในระบบ {gb(health.filesBytes)}
                </span>
              </li>
              <li className={backupAge === null || backupAge > 36 ? 'bad' : 'ok'}>
                {backupAge === null || backupAge > 36 ? <AlertTriangle size={17} aria-hidden /> : <CheckCircle2 size={17} aria-hidden />}
                <span>
                  {health.lastBackupAt
                    ? `สำรองข้อมูลล่าสุด ${new Date(health.lastBackupAt).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })} ${formatTime(health.lastBackupAt)}`
                    : 'ยังไม่พบไฟล์สำรองข้อมูล'}
                </span>
              </li>
              <li className="ok">
                <Activity size={17} aria-hidden />
                <span>
                  ทำงานต่อเนื่อง {Math.floor(health.uptimeSeconds / 86400) > 0 && `${Math.floor(health.uptimeSeconds / 86400)} วัน `}
                  {Math.floor((health.uptimeSeconds % 86400) / 3600)} ชม. · เปิดแอปอยู่ {health.online} คน
                </span>
              </li>
            </ul>
            {health.events.length > 0 && (
              <>
                <h3 className="small">เหตุการณ์ล่าสุด</h3>
                <ul className="event-list">
                  {health.events.slice(0, 6).map((e) => (
                    <li key={e.createdAt + e.kind} className={e.kind === 'planned' ? '' : 'bad'}>
                      <span className="muted small">
                        {new Date(e.createdAt).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })} {formatTime(e.createdAt)}
                      </span>
                      <span>{e.detail}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function Tile({ label, value, of, hint }: { label: string; value: number; of?: number; hint?: string }) {
  return (
    <div className="card stat-tile">
      <span className="muted small">{label}</span>
      <strong className="stat-value">
        {value.toLocaleString()}
        {of !== undefined && <span className="stat-of"> / {of.toLocaleString()}</span>}
      </strong>
      {hint && <span className="muted small">{hint}</span>}
    </div>
  );
}

/** One measure per chart, bars from a zero baseline, value on hover or focus. */
function BarChart({ title, unit, days, value, extra }: { title: string; unit: string; days: DayCount[]; value: (d: DayCount) => number; extra?: (d: DayCount) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...days.map(value));
  const top = niceMax(Math.max(2, max)); // whole numbers on the axis
  const shown = hover ?? days.length - 1;
  const d = days[shown];
  return (
    <figure className="bar-chart">
      <figcaption>
        <span>{title}</span>
        <span className="bar-readout">
          {weekday(d.day)} {dayLabel(d.day)}: <strong>{value(d).toLocaleString()}</strong> {unit}
          {extra && <span className="muted"> · {extra(d)}</span>}
        </span>
      </figcaption>
      <div className="bar-plot" role="img" aria-label={`${title} 14 วัน สูงสุด ${max.toLocaleString()} ${unit}`}>
        <div className="bar-grid" aria-hidden>
          <span data-v={top.toLocaleString()} />
          <span data-v={(top / 2).toLocaleString()} />
          <span data-v="0" />
        </div>
        <div className="bar-row" onMouseLeave={() => setHover(null)}>
          {days.map((x, i) => (
            <button
              type="button"
              key={x.day}
              className={'bar-hit' + (i === shown ? ' on' : '')}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onClick={() => setHover(i)}
              aria-label={`${dayLabel(x.day)} ${value(x)} ${unit}`}
            >
              <span className="bar" style={{ height: `${(value(x) / top) * 100}%` }} />
            </button>
          ))}
        </div>
      </div>
      <div className="bar-axis" aria-hidden>
        {days.map((x, i) => (
          <span key={x.day}>{i % 2 === days.length % 2 ? '' : dayLabel(x.day)}</span>
        ))}
      </div>
    </figure>
  );
}

function niceMax(n: number): number {
  const p = 10 ** Math.floor(Math.log10(n));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= n) return m * p;
  return 10 * p;
}
