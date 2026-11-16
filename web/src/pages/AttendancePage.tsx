import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { attendance, errorMessage, type AttendanceSettings, type AttendanceSummary, type DayStatus } from '../lib/api';
import { formatDate, formatTime } from '../lib/time';
import { useOrg } from './Layout';
import { saveBlob } from '../lib/download';
import { areaM2, areaStatus, perimeterM, selfIntersects, type LatLng } from '../lib/geo';
import { AreaMap } from './AreaMap';

const statusLabel: Record<DayStatus['status'], string> = {
  on_time: 'ตรงเวลา',
  late: 'สาย',
  absent: 'ขาด',
  leave: 'ลา',
  off: 'วันหยุด',
  upcoming: '—',
  working: 'กำลังทำงาน',
  incomplete: 'ไม่ลงเวลาออก',
  not_member: '—',
};
const statusChip: Record<DayStatus['status'], string> = {
  on_time: 'accepted',
  late: 'tentative',
  absent: 'declined',
  leave: 'soon',
  off: 'ended',
  upcoming: 'ended',
  working: 'live',
  incomplete: 'tentative',
  not_member: 'ended',
};
const dayNames = ['', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];
const thisMonth = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' }).slice(0, 7);
const t = (ms: number | null) => (ms ? formatTime(ms) : '—');

function position(): Promise<{ lat: number; lng: number; accuracy: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('เบราว์เซอร์นี้ไม่รองรับตำแหน่ง'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => reject(new Error('ไม่ได้รับอนุญาตให้ใช้ตำแหน่ง กดไอคอนที่ช่องที่อยู่เว็บเพื่ออนุญาต')),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  });
}

export function AttendancePage() {
  const { org } = useOrg();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'me';
  const admin = org && (org.myRole === 'owner' || org.myRole === 'admin');
  if (!org) return null;
  return (
    <>
      <div className="page-head">
        <h1>ลงเวลา</h1>
      </div>
      <div className="tabs-row" role="tablist">
        {[
          ['me', 'ของฉัน'],
          ...(admin
            ? [
                ['report', 'รายงาน'],
                ['settings', 'ตั้งค่า'],
              ]
            : []),
        ].map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setParams({ tab: k })}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'report' && admin ? <Report orgId={org.id} /> : tab === 'settings' && admin ? <Settings orgId={org.id} /> : <Mine orgId={org.id} />}
    </>
  );
}

function Mine({ orgId }: { orgId: string }) {
  const [today, setToday] = useState<DayStatus | null>(null);
  const [settings, setSettings] = useState<AttendanceSettings | null>(null);
  const [month, setMonth] = useState(thisMonth());
  const [days, setDays] = useState<DayStatus[]>([]);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fixing, setFixing] = useState<{ date: string; kind: 'in' | 'out'; time: string; reason: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [pos, setPos] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);
  const [geoError, setGeoError] = useState('');
  const mode = settings?.areaMode ?? 'none';

  const load = useCallback(() => {
    attendance
      .today(orgId)
      .then((r) => {
        setToday(r.today);
        setSettings(r.settings);
      })
      .catch((e) => setError(errorMessage(e)));
    attendance.month(orgId, month).then(setDays).catch((e) => setError(errorMessage(e)));
  }, [orgId, month]);
  useEffect(load, [load]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  // Follow the phone's GPS while this page is open (DingTalk-style): the
  // button opens once the person is inside the area. The server re-checks.
  useEffect(() => {
    if (mode === 'none') return;
    if (!navigator.geolocation) {
      setGeoError('เบราว์เซอร์นี้ไม่รองรับตำแหน่ง');
      return;
    }
    const id = navigator.geolocation.watchPosition(
      (p) => {
        setGeoError('');
        setPos({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy });
      },
      (e) => setGeoError(e.code === e.PERMISSION_DENIED ? 'ไม่ได้รับอนุญาตให้ใช้ตำแหน่ง กรุณาอนุญาตตำแหน่งเพื่อลงเวลา' : 'ยังหาตำแหน่ง GPS ไม่ได้ ลองออกไปที่โล่งหรือเปิด GPS'),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [mode]);
  const area = settings ? areaStatus(settings, pos) : { kind: 'free' as const };
  const inArea = area.kind === 'free' || area.kind === 'inside';

  async function clock(kind: 'in' | 'out') {
    setBusy(true);
    setError('');
    try {
      const r = await attendance.clock(orgId, kind, mode === 'none' ? undefined : (pos ?? (await position())));
      setToday(r.today);
      load();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function sendFix(e: FormEvent) {
    e.preventDefault();
    if (!fixing) return;
    setError('');
    try {
      const a = await attendance.correct(orgId, fixing);
      setFixing(null);
      setNotice(a.id);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const clockText = new Date(now).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour12: false });
  const canIn = today && !today.in && today.status !== 'leave';
  const canOut = today && today.in;

  return (
    <>
      <section className="card clock-card">
        <div className="clock-time" aria-label="เวลาปัจจุบัน">
          {clockText}
        </div>
        <div className="muted">{formatDate(now)}</div>
        {settings && (
          <div className="muted small">
            เวลาทำงาน {settings.workStart}–{settings.workEnd} น. (ผ่อนผัน {settings.graceMinutes} นาที)
            {mode === 'circle' && ` · ต้องอยู่ในรัศมี ${settings.officeRadiusM} ม.`}
            {mode === 'polygon' && ' · ต้องอยู่ในขอบเขตที่กำหนด'}
          </div>
        )}
        {settings && mode !== 'none' && (
          <>
            <div className={'area-status ' + area.kind} data-testid="area-status" role="status">
              {area.kind === 'inside' && '✅ อยู่ในพื้นที่ลงเวลา'}
              {area.kind === 'outside' && `📍 ยังไม่ถึงพื้นที่ลงเวลา อีกประมาณ ${Math.max(1, Math.round(area.distanceM ?? 0)).toLocaleString('th-TH')} ม.`}
              {area.kind === 'waiting' && (geoError || 'กำลังหาตำแหน่ง GPS…')}
            </div>
            <AreaMap
              className="small"
              mode={mode}
              polygon={settings.areaPolygon}
              center={settings.officeLat != null && settings.officeLng != null ? [settings.officeLat, settings.officeLng] : null}
              radiusM={settings.officeRadiusM}
              me={pos ? [pos.lat, pos.lng] : null}
              editable={false}
            />
          </>
        )}
        {today && (
          <div className="clock-today">
            <span className={'chip ' + statusChip[today.status]}>{statusLabel[today.status]}</span>
            <span>เข้า {t(today.in)}</span>
            <span>ออก {t(today.out)}</span>
            {today.lateMinutes > 0 && <span className="muted small">สาย {today.lateMinutes} นาที</span>}
          </div>
        )}
        <div className="actions">
          <button className="btn primary big" disabled={busy || !canIn || !inArea} onClick={() => clock('in')}>
            ลงเวลาเข้างาน
          </button>
          <button className="btn big" disabled={busy || !canOut || !inArea} onClick={() => clock('out')}>
            ลงเวลาออกงาน
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>

      {notice && (
        <p className="notice">
          ส่งคำขอแก้เวลาแล้ว รอผู้ดูแลอนุมัติ — <Link to={`/approvals/${notice}`}>ดูคำขอ</Link>
        </p>
      )}

      <div className="page-head">
        <h2>ประวัติรายเดือน</h2>
        <input type="month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value)} aria-label="เลือกเดือน" />
      </div>
      <div className="table-wrap card">
        <table className="att-table">
          <thead>
            <tr>
              <th>วันที่</th>
              <th>สถานะ</th>
              <th>เข้า</th>
              <th>ออก</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => {
              const wd = new Date(d.date + 'T00:00:00').getDay() || 7;
              return (
                <tr key={d.date} className={d.status === 'off' ? 'off' : ''}>
                  <td>
                    {dayNames[wd]} {Number(d.date.slice(8))}
                  </td>
                  <td>
                    <span className={'chip small ' + statusChip[d.status]}>{statusLabel[d.status]}</span>
                    {d.leave && <span className="muted small"> {d.leave}</span>}
                    {d.lateMinutes > 0 && <span className="muted small"> {d.lateMinutes} นาที</span>}
                    {d.corrected && <span className="muted small"> (แก้ไขแล้ว)</span>}
                  </td>
                  <td>{t(d.in)}</td>
                  <td>{t(d.out)}</td>
                  <td>
                    {['absent', 'incomplete', 'late'].includes(d.status) && (
                      <button
                        className="btn ghost small"
                        onClick={() => setFixing({ date: d.date, kind: d.in ? 'out' : 'in', time: d.in ? (settingsEnd(settings) ?? '17:00') : (settings?.workStart ?? '08:00'), reason: '' })}
                      >
                        ขอแก้เวลา
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {fixing && (
        <div className="dialog-backdrop" onClick={() => setFixing(null)}>
          <form className="dialog card form" role="dialog" aria-label="ขอแก้เวลา" onClick={(e) => e.stopPropagation()} onSubmit={sendFix}>
            <h2>ขอแก้เวลา {formatDate(new Date(fixing.date + 'T00:00:00').getTime())}</h2>
            <label>
              รายการ
              <select value={fixing.kind} onChange={(e) => setFixing({ ...fixing, kind: e.target.value as 'in' | 'out' })}>
                <option value="in">เข้างาน</option>
                <option value="out">ออกงาน</option>
              </select>
            </label>
            <label>
              เวลาที่ถูกต้อง
              <input type="time" required value={fixing.time} onChange={(e) => setFixing({ ...fixing, time: e.target.value })} />
            </label>
            <label>
              เหตุผล
              <textarea required rows={2} value={fixing.reason} onChange={(e) => setFixing({ ...fixing, reason: e.target.value })} />
            </label>
            <p className="muted small">คำขอจะส่งให้ผู้ดูแลองค์กรอนุมัติ เมื่ออนุมัติแล้วเวลาจะถูกบันทึกให้อัตโนมัติ</p>
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => setFixing(null)}>
                ยกเลิก
              </button>
              <button className="btn primary">ส่งคำขอ</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

const settingsEnd = (s: AttendanceSettings | null) => s?.workEnd;

function Report({ orgId }: { orgId: string }) {
  const [month, setMonth] = useState(thisMonth());
  const [people, setPeople] = useState<AttendanceSummary[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    attendance
      .report(orgId, month)
      .then((r) => setPeople(r.people))
      .catch((e) => setError(errorMessage(e)));
  }, [orgId, month]);

  async function csv() {
    try {
      await saveBlob(await attendance.reportCsv(orgId, month), `attendance-${month}.csv`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <>
      <div className="page-head">
        <input type="month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value)} aria-label="เดือนของรายงาน" />
        <button className="btn" onClick={csv}>
          ดาวน์โหลด CSV
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="table-wrap card">
        <table className="att-table">
          <thead>
            <tr>
              <th>ชื่อ</th>
              <th>แผนก</th>
              <th>มา</th>
              <th>สาย</th>
              <th>สาย (นาที)</th>
              <th>ขาด</th>
              <th>ลา</th>
              <th>ไม่ลงออก</th>
            </tr>
          </thead>
          <tbody>
            {people?.map((p) => (
              <tr key={p.userId}>
                <td>{p.displayName}</td>
                <td>{p.department || '—'}</td>
                <td>{p.present}</td>
                <td>{p.late}</td>
                <td>{p.lateMinutes}</td>
                <td className={p.absent ? 'bad' : ''}>{p.absent}</td>
                <td>{p.leave}</td>
                <td>{p.incomplete}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Settings({ orgId }: { orgId: string }) {
  const [s, setS] = useState<AttendanceSettings | null>(null);
  const [nets, setNets] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [focus, setFocus] = useState<LatLng | null>(null);
  useEffect(() => {
    attendance
      .settings(orgId)
      .then((x) => {
        setS(x);
        setNets(x.allowedNetworks.join(', '));
      })
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!s) return;
    setError('');
    setMsg('');
    try {
      const out = await attendance.saveSettings(orgId, { ...s, allowedNetworks: nets.split(',').map((n) => n.trim()).filter(Boolean) });
      setS(out);
      setMsg('บันทึกแล้ว');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function here() {
    try {
      const p = await position();
      const ll: LatLng = [Number(p.lat.toFixed(6)), Number(p.lng.toFixed(6))];
      setFocus(ll);
      if (s?.areaMode === 'circle') setS({ ...s, officeLat: ll[0], officeLng: ll[1], officeRadiusM: s.officeRadiusM || 200 });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  if (!s) return error ? <p className="error">{error}</p> : <p className="muted">กำลังโหลด…</p>;
  return (
    <form className="card form" onSubmit={save}>
      <div className="grid2">
        <label>
          เวลาเข้างาน
          <input type="time" value={s.workStart} onChange={(e) => setS({ ...s, workStart: e.target.value })} />
        </label>
        <label>
          เวลาออกงาน
          <input type="time" value={s.workEnd} onChange={(e) => setS({ ...s, workEnd: e.target.value })} />
        </label>
      </div>
      <label>
        ผ่อนผันก่อนนับว่าสาย (นาที)
        <input type="number" min={0} max={240} value={s.graceMinutes} onChange={(e) => setS({ ...s, graceMinutes: Number(e.target.value) })} />
      </label>
      <fieldset>
        <legend>วันทำงาน</legend>
        <div className="row-form wrap">
          {[1, 2, 3, 4, 5, 6, 7].map((d) => (
            <label key={d} className="check">
              <input
                type="checkbox"
                checked={s.workdays.includes(d)}
                onChange={(e) => setS({ ...s, workdays: e.target.checked ? [...s.workdays, d].sort() : s.workdays.filter((x) => x !== d) })}
              />
              {dayNames[d]}
            </label>
          ))}
        </div>
      </fieldset>
      <label>
        เครือข่ายที่ลงเวลาได้ (IP หรือ CIDR คั่นด้วย , — เว้นว่าง = ทุกที่)
        <input value={nets} placeholder="เช่น 203.0.113.10, 10.0.0.0/16" onChange={(e) => setNets(e.target.value)} />
      </label>
      <fieldset>
        <legend>พื้นที่ลงเวลา</legend>
        <div className="area-modes" role="radiogroup" aria-label="รูปแบบพื้นที่ลงเวลา">
          {(
            [
              ['none', 'ไม่จำกัด'],
              ['circle', 'วงกลม (จุดกลาง + รัศมี)'],
              ['polygon', 'ขอบเขต (วาดบนแผนที่)'],
            ] as const
          ).map(([mode, label]) => (
            <label key={mode} className="check">
              <input type="radio" name="areaMode" checked={s.areaMode === mode} onChange={() => setS({ ...s, areaMode: mode })} />
              {label}
            </label>
          ))}
        </div>
        {s.areaMode === 'circle' && (
          <div className="grid3">
            <label>
              ละติจูด
              <input inputMode="decimal" value={s.officeLat ?? ''} onChange={(e) => setS({ ...s, officeLat: e.target.value === '' ? null : Number(e.target.value) })} />
            </label>
            <label>
              ลองจิจูด
              <input inputMode="decimal" value={s.officeLng ?? ''} onChange={(e) => setS({ ...s, officeLng: e.target.value === '' ? null : Number(e.target.value) })} />
            </label>
            <label>
              รัศมี (ม.)
              <input type="number" min={0} max={50000} value={s.officeRadiusM} onChange={(e) => setS({ ...s, officeRadiusM: Number(e.target.value) })} />
            </label>
          </div>
        )}
        {s.areaMode === 'polygon' && (
          <label>
            ระยะเผื่อ GPS (ม.) — อยู่นอกเส้นไม่เกินระยะนี้ยังลงเวลาได้
            <input type="number" min={0} max={200} value={s.areaMarginM} onChange={(e) => setS({ ...s, areaMarginM: Number(e.target.value) })} />
          </label>
        )}
        {s.areaMode !== 'none' && (
          <>
            <AreaMap
              mode={s.areaMode}
              polygon={s.areaPolygon}
              center={s.officeLat != null && s.officeLng != null ? [s.officeLat, s.officeLng] : null}
              radiusM={s.officeRadiusM}
              editable
              focus={focus}
              onChange={(poly) => setS({ ...s, areaPolygon: poly })}
              onCenter={(c) => setS({ ...s, officeLat: c[0], officeLng: c[1], officeRadiusM: s.officeRadiusM || 200 })}
            />
            <div className="row-form wrap">
              <button type="button" className="btn small" onClick={here}>
                ใช้ตำแหน่งปัจจุบัน
              </button>
              {s.areaMode === 'polygon' && (
                <>
                  <button type="button" className="btn small" disabled={s.areaPolygon.length === 0} onClick={() => setS({ ...s, areaPolygon: s.areaPolygon.slice(0, -1) })}>
                    ลบจุดล่าสุด
                  </button>
                  <button type="button" className="btn small" disabled={s.areaPolygon.length === 0} onClick={() => setS({ ...s, areaPolygon: [] })}>
                    ล้าง
                  </button>
                </>
              )}
            </div>
            {s.areaMode === 'polygon' && (
              <p className="muted small" data-testid="area-size">
                {s.areaPolygon.length} จุด · พื้นที่ {Math.round(areaM2(s.areaPolygon)).toLocaleString('th-TH')} ตร.ม. · เส้นรอบ{' '}
                {Math.round(perimeterM(s.areaPolygon)).toLocaleString('th-TH')} ม.
                {s.areaPolygon.length < 3 && ' — คลิกบนแผนที่เพื่อเพิ่มจุดอย่างน้อย 3 จุด'}
                {selfIntersects(s.areaPolygon) && ' — เส้นตัดกันเอง กรุณาลากจุดใหม่'}
              </p>
            )}
            <p className="muted small">
              {s.areaMode === 'polygon' ? 'คลิกเพิ่มจุดตามแนวรั้ว ลากจุดเพื่อปรับ' : 'คลิกบนแผนที่เพื่อย้ายจุดกลาง'} · ตำแหน่งจากมือถือปลอมได้ ควรใช้ร่วมกับการจำกัดเครือข่าย
            </p>
          </>
        )}
      </fieldset>
      {error && <p className="error">{error}</p>}
      {msg && <p className="notice">{msg}</p>}
      <div className="actions">
        <button className="btn primary">บันทึก</button>
      </div>
    </form>
  );
}
