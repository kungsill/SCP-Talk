import { useEffect, useMemo, useState } from 'react';
import { CalendarOff, Camera, ChevronDown, Clock, Link2, MapPin, Plus, ScanFace, ShieldCheck, ShieldOff, Trash2, Users, Wifi } from 'lucide-react';
import { api, attendance, errorMessage, type AttendanceSettings, type BackofficeInfo, type Member } from '../lib/api';
import { areaM2, perimeterM, selfIntersects, type LatLng } from '../lib/geo';
import { formatDate, formatTime } from '../lib/time';
import { AreaMap } from './AreaMap';
import { DateField, thaiDate, TimeField } from './ThaiDate';

// HRD › ลงเวลา › ตั้งค่า: one section per topic, plain words, and a save bar
// that appears only when something changed.

const DAYS: [number, string][] = [
  [1, 'จ'],
  [2, 'อ'],
  [3, 'พ'],
  [4, 'พฤ'],
  [5, 'ศ'],
  [6, 'ส'],
  [7, 'อา'],
];
const DAY_FULL = ['', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์'];

function position(): Promise<{ lat: number; lng: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('เบราว์เซอร์นี้ไม่รองรับตำแหน่ง'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => reject(new Error('ไม่ได้รับอนุญาตให้ใช้ตำแหน่ง กดไอคอนที่ช่องที่อยู่เว็บเพื่ออนุญาต')),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  });
}

/** "จ–ศ" / "จ, พ, ศ" / "ทุกวัน" */
function daysText(days: number[]): string {
  const d = [...days].sort();
  if (d.length === 7) return 'ทุกวัน';
  if (d.length === 0) return 'ไม่มีวันทำงาน';
  const run = d.every((x, i) => i === 0 || x === d[i - 1] + 1);
  return run && d.length > 2 ? `${DAY_FULL[d[0]]}–${DAY_FULL[d[d.length - 1]]}` : d.map((x) => DAY_FULL[x]).join(', ');
}

function addMinutes(hm: string, m: number): string {
  const [h, mm] = hm.split(':').map(Number);
  const t = h * 60 + mm + m;
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
}

export function AttendanceSettingsPanel({ orgId }: { orgId: string }) {
  const [saved, setSaved] = useState<AttendanceSettings | null>(null);
  const [s, setS] = useState<AttendanceSettings | null>(null);
  const [nets, setNets] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [focus, setFocus] = useState<LatLng | null>(null);
  const [newDay, setNewDay] = useState({ date: '', name: '' });
  const [members, setMembers] = useState<Member[]>([]);
  const [memberQuery, setMemberQuery] = useState('');
  const [clockQuery, setClockQuery] = useState('');

  useEffect(() => {
    api.members(orgId).then(setMembers).catch((e) => setError(errorMessage(e)));
    attendance
      .settings(orgId)
      .then((x) => {
        const v = { ...x, holidays: x.holidays ?? [] };
        setSaved(v);
        setS(v);
        setNets(x.allowedNetworks.join(', '));
      })
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);

  const draft = useMemo(() => (s ? { ...s, allowedNetworks: nets.split(',').map((n) => n.trim()).filter(Boolean) } : null), [s, nets]);
  const dirty = !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  const departments = useMemo(() => {
    const names = new Set<string>();
    for (const m of members) {
      if (m.departmentName) names.add(m.departmentName);
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'th'));
  }, [members]);

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const out = await attendance.saveSettings(orgId, draft);
      const v = { ...out, holidays: out.holidays ?? [] };
      setSaved(v);
      setS(v);
      setNets(out.allowedNetworks.join(', '));
      setMsg('บันทึกแล้ว');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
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
  const identity = s.faceRequired ? 'face' : s.photoRequired ? 'photo' : 'none';
  const holidays = [...(s.holidays ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  const upcoming = holidays.filter((h) => h.date >= today);
  const past = holidays.filter((h) => h.date < today);

  function addClockUsers(ids: string[]) {
    if (!s) return;
    const set = new Set(s.clockUserIds ?? []);
    ids.forEach((id) => set.add(id));
    setS({ ...s, clockAccessMode: 'selected', clockUserIds: [...set] });
  }

  return (
    <div className="hr-settings">
      {/* ---------- App Clock-In Access Control ---------- */}
      <section className="card hr-section" aria-labelledby="hr-clock-access">
        <header className="hr-head">
          <span className="hr-icon c-rose">
            <ShieldCheck size={20} aria-hidden />
          </span>
          <div>
            <h2 id="hr-clock-access">สิทธิ์ลงเวลาเข้า-ออกงานผ่านแอป SCP Talk</h2>
            <p className="muted small">กำหนดว่าใครสามารถกดลงเวลาเข้า-ออกงานผ่านแอปนี้ได้ (เช่น เปิดเฉพาะแอดมิน, HRD, กลุ่มงานสุขภาพดิจิทัล หรือรายบุคคล)</p>
          </div>
        </header>
        <div className="choice-cards" role="radiogroup" aria-label="กลุ่มผู้มีสิทธิ์ลงเวลาผ่านแอป">
          {(
            [
              ['all', 'ทุกคนในองค์กร', 'บุคลากรทุกคนลงเวลาผ่านแอปได้', Users],
              ['selected', 'เฉพาะรายชื่อที่กำหนด', 'จำกัดเฉพาะแอดมิน / HRD / กลุ่มนำร่องที่เลือก', ShieldCheck],
            ] as const
          ).map(([m, title, sub, Icon]) => {
            const active = (s.clockAccessMode ?? 'all') === m;
            return (
              <label key={m} className={'choice-card' + (active ? ' on' : '')}>
                <input type="radio" name="clockAccessMode" checked={active} onChange={() => setS({ ...s, clockAccessMode: m })} />
                <Icon size={20} aria-hidden />
                <strong>{title}</strong>
                <span className="muted small">{sub}</span>
              </label>
            );
          })}
        </div>
        {(s.clockAccessMode ?? 'all') === 'selected' && (
          <>
            <p className="small">
              เลือกแล้ว <strong>{(s.clockUserIds ?? []).length}</strong> คน · คนที่ไม่ได้อยู่ในรายชื่อจะไม่สามารถกดลงเวลาผ่านแอปนี้ได้
            </p>
            <div className="row-form wrap">
              <button
                type="button"
                className="btn small"
                onClick={() => addClockUsers(members.filter((m) => m.role === 'owner' || m.role === 'admin').map((m) => m.userId))}
              >
                + เลือกแอดมิน / HRD ทั้งหมด
              </button>
              <select
                aria-label="เพิ่มทั้งหน่วยงาน"
                defaultValue=""
                style={{ width: 'auto', minHeight: 34 }}
                onChange={(e) => {
                  const dept = e.target.value;
                  if (dept) {
                    addClockUsers(members.filter((m) => m.departmentName === dept).map((m) => m.userId));
                    e.target.value = '';
                  }
                }}
              >
                <option value="">+ เพิ่มทั้งหน่วยงาน…</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d} ({members.filter((m) => m.departmentName === d).length} คน)
                  </option>
                ))}
              </select>
              {(s.clockUserIds ?? []).length > 0 && (
                <button type="button" className="btn ghost small danger-text" onClick={() => setS({ ...s, clockUserIds: [] })}>
                  ล้างทั้งหมด
                </button>
              )}
            </div>
            <input
              type="search"
              aria-label="ค้นหาผู้มีสิทธิ์ลงเวลาผ่านแอป"
              placeholder="ค้นหาชื่อ ตำแหน่ง หรือหน่วยงาน"
              value={clockQuery}
              onChange={(e) => setClockQuery(e.target.value)}
            />
            <div className="outside-members" role="group" aria-label="รายชื่อผู้มีสิทธิ์ลงเวลาผ่านแอป">
              {members
                .filter((m) => `${m.displayName} ${m.departmentName ?? ''} ${m.title ?? ''}`.toLocaleLowerCase().includes(clockQuery.trim().toLocaleLowerCase()))
                .map((m) => {
                  const checked = (s.clockUserIds ?? []).includes(m.userId);
                  return (
                    <label key={m.userId} className="outside-member">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setS({
                            ...s,
                            clockUserIds: e.target.checked
                              ? [...(s.clockUserIds ?? []), m.userId]
                              : (s.clockUserIds ?? []).filter((id) => id !== m.userId),
                          })
                        }
                      />
                      <span>
                        {m.displayName}
                        {m.role !== 'member' && <span className="sbadge brand" style={{ marginLeft: 6 }}>{m.role === 'owner' ? 'เจ้าของ' : 'แอดมิน/HRD'}</span>}
                        {m.departmentName && <span className="muted small"> · {m.departmentName}</span>}
                      </span>
                    </label>
                  );
                })}
            </div>
            <p className="muted small">กดปุ่ม “บันทึก” ด้านล่างเพื่อเปิดใช้สิทธิ์ที่เลือก</p>
          </>
        )}
      </section>

      {/* ---------- Work hours ---------- */}
      <section className="card hr-section" aria-labelledby="hr-hours">
        <header className="hr-head">
          <span className="hr-icon c-blue">
            <Clock size={20} aria-hidden />
          </span>
          <div>
            <h2 id="hr-hours">เวลาทำงาน</h2>
            <p className="muted small">
              {daysText(s.workdays)} {s.workStart}–{s.workEnd} น. · เข้าหลัง {addMinutes(s.workStart, s.graceMinutes)} น. นับว่าสาย
            </p>
          </div>
        </header>
        <div className="hr-fields">
          <div className="hr-field">
            <span className="hr-label">เวลาเข้างาน</span>
            <TimeField label="เวลาเข้างาน" value={s.workStart} onChange={(v) => setS({ ...s, workStart: v })} />
          </div>
          <div className="hr-field">
            <span className="hr-label">เวลาออกงาน</span>
            <TimeField label="เวลาออกงาน" value={s.workEnd} onChange={(v) => setS({ ...s, workEnd: v })} />
          </div>
          <label className="hr-field">
            <span className="hr-label">ผ่อนผันก่อนนับว่าสาย</span>
            <span className="unit-input">
              <input type="number" min={0} max={240} value={s.graceMinutes} onChange={(e) => setS({ ...s, graceMinutes: Number(e.target.value) })} aria-label="ผ่อนผัน (นาที)" />
              <span>นาที</span>
            </span>
          </label>
        </div>
        <div className="hr-field">
          <span className="hr-label">วันทำงาน</span>
          <div className="day-chips" role="group" aria-label="วันทำงาน">
            {DAYS.map(([d, short]) => {
              const on = s.workdays.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  className={'day-chip' + (on ? ' on' : '')}
                  aria-pressed={on}
                  aria-label={DAY_FULL[d]}
                  onClick={() => setS({ ...s, workdays: on ? s.workdays.filter((x) => x !== d) : [...s.workdays, d].sort() })}
                >
                  {short}
                </button>
              );
            })}
          </div>
        </div>
        <label className="outside-member">
          <input type="checkbox" checked={s.earlyOutLock !== false} onChange={(e) => setS({ ...s, earlyOutLock: e.target.checked })} />
          <span>
            ห้ามสแกนออกก่อนเวลาออกงาน
            <span className="muted small"> · เข้างานแล้วปุ่มออกงานจะกดได้ตั้งแต่ {s.workEnd} น. (เฉพาะวันทำงาน) ถ้าต้องออกก่อนให้ยื่นคำขอแก้เวลา</span>
          </span>
        </label>
        <p className="muted small">กะเวรและตารางเวรใช้จาก BACKoffice · เวลานี้ใช้คิดสาย/ขาดในรายงานของ SCP Talk</p>
      </section>

      {/* ---------- Holidays ---------- */}
      <section className="card hr-section" aria-labelledby="hr-holidays">
        <header className="hr-head">
          <span className="hr-icon c-rose">
            <CalendarOff size={20} aria-hidden />
          </span>
          <div>
            <h2 id="hr-holidays">วันหยุด</h2>
            <p className="muted small">วันหยุดราชการและวันหยุดของโรงพยาบาล ไม่นับขาดและไม่นับสาย</p>
          </div>
        </header>
        <form
          className="holiday-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newDay.date || holidays.some((h) => h.date === newDay.date)) return;
            setS({ ...s, holidays: [...holidays, { date: newDay.date, name: newDay.name.trim() }] });
            setNewDay({ date: '', name: '' });
          }}
        >
          <DateField label="วันที่หยุด" value={newDay.date} onChange={(d) => setNewDay({ ...newDay, date: d })} />
          <input value={newDay.name} maxLength={80} placeholder="ชื่อวันหยุด เช่น วันพ่อแห่งชาติ" onChange={(e) => setNewDay({ ...newDay, name: e.target.value })} aria-label="ชื่อวันหยุด" />
          <button className="btn small" disabled={!newDay.date}>
            <Plus size={15} aria-hidden /> เพิ่ม
          </button>
        </form>
        {newDay.date && holidays.some((h) => h.date === newDay.date) && <p className="error small">มีวันนี้อยู่แล้ว</p>}
        {upcoming.length === 0 && past.length === 0 ? (
          <p className="muted small">ยังไม่มีวันหยุด</p>
        ) : (
          <ul className="holiday-list">
            {upcoming.map((h) => (
              <li key={h.date}>
                <span className="holiday-date">{thaiDate(h.date, true)}</span>
                <span className="ellipsis">{h.name || 'วันหยุด'}</span>
                <button type="button" className="icon-btn" aria-label={'ลบ ' + thaiDate(h.date)} onClick={() => setS({ ...s, holidays: holidays.filter((x) => x.date !== h.date) })}>
                  <Trash2 size={16} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        {past.length > 0 && (
          <details className="hr-more">
            <summary>วันหยุดที่ผ่านมาแล้ว {past.length} วัน</summary>
            <ul className="holiday-list past">
              {past.reverse().map((h) => (
                <li key={h.date}>
                  <span className="holiday-date">{thaiDate(h.date, true)}</span>
                  <span className="ellipsis">{h.name || 'วันหยุด'}</span>
                  <button type="button" className="icon-btn" aria-label={'ลบ ' + thaiDate(h.date)} onClick={() => setS({ ...s, holidays: holidays.filter((x) => x.date !== h.date) })}>
                    <Trash2 size={16} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      {/* ---------- Where ---------- */}
      <section className="card hr-section" aria-labelledby="hr-area">
        <header className="hr-head">
          <span className="hr-icon c-green">
            <MapPin size={20} aria-hidden />
          </span>
          <div>
            <h2 id="hr-area">พื้นที่ลงเวลา</h2>
            <p className="muted small">ลงเวลาได้เฉพาะในพื้นที่ ยกเว้นรายชื่อที่ผู้ดูแลอนุญาตไว้ด้านล่าง</p>
          </div>
        </header>
        <div className="choice-cards" role="radiogroup" aria-label="รูปแบบพื้นที่ลงเวลา">
          {(
            [
              ['none', 'ไม่จำกัด', 'ลงเวลาได้ทุกที่'],
              ['circle', 'วงกลม', 'จุดกลาง + รัศมี'],
              ['polygon', 'วาดขอบเขต', 'ตามแนวรั้วบนแผนที่'],
            ] as const
          ).map(([mode, title, sub]) => (
            <label key={mode} className={'choice-card' + (s.areaMode === mode ? ' on' : '')}>
              <input type="radio" name="areaMode" checked={s.areaMode === mode} onChange={() => setS({ ...s, areaMode: mode })} />
              <strong>{title}</strong>
              <span className="muted small">{sub}</span>
            </label>
          ))}
        </div>
        {s.areaMode === 'circle' && (
          <div className="hr-fields">
            <label className="hr-field">
              <span className="hr-label">ละติจูด</span>
              <input inputMode="decimal" value={s.officeLat ?? ''} onChange={(e) => setS({ ...s, officeLat: e.target.value === '' ? null : Number(e.target.value) })} />
            </label>
            <label className="hr-field">
              <span className="hr-label">ลองจิจูด</span>
              <input inputMode="decimal" value={s.officeLng ?? ''} onChange={(e) => setS({ ...s, officeLng: e.target.value === '' ? null : Number(e.target.value) })} />
            </label>
            <label className="hr-field">
              <span className="hr-label">รัศมี</span>
              <span className="unit-input">
                <input type="number" min={0} max={50000} value={s.officeRadiusM} onChange={(e) => setS({ ...s, officeRadiusM: Number(e.target.value) })} aria-label="รัศมี (ม.)" />
                <span>ม.</span>
              </span>
            </label>
          </div>
        )}
        {s.areaMode === 'polygon' && (
          <label className="hr-field">
            <span className="hr-label">ระยะเผื่อ GPS นอกเส้น</span>
            <span className="unit-input">
              <input type="number" min={0} max={200} value={s.areaMarginM} onChange={(e) => setS({ ...s, areaMarginM: Number(e.target.value) })} aria-label="ระยะเผื่อ GPS (ม.)" />
              <span>ม.</span>
            </span>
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
                {s.areaPolygon.length} จุด · พื้นที่ {Math.round(areaM2(s.areaPolygon)).toLocaleString('th-TH')} ตร.ม. · เส้นรอบ {Math.round(perimeterM(s.areaPolygon)).toLocaleString('th-TH')} ม.
                {s.areaPolygon.length < 3 && ' — คลิกบนแผนที่เพื่อเพิ่มจุดอย่างน้อย 3 จุด'}
                {selfIntersects(s.areaPolygon) && ' — เส้นตัดกันเอง กรุณาลากจุดใหม่'}
              </p>
            )}
            <p className="muted small">{s.areaMode === 'polygon' ? 'คลิกเพิ่มจุดตามแนวรั้ว ลากจุดเพื่อปรับ' : 'คลิกบนแผนที่เพื่อย้ายจุดกลาง'}</p>
          </>
        )}
        <details className="hr-more" open={nets.trim() !== ''}>
          <summary>
            <Wifi size={15} aria-hidden /> ขั้นสูง: จำกัดเครือข่าย (สำหรับฝ่ายไอที)
          </summary>
          <label className="hr-field">
            <span className="hr-label">IP หรือ CIDR ที่ลงเวลาได้ คั่นด้วย , (เว้นว่าง = ทุกเครือข่าย)</span>
            <input value={nets} placeholder="เช่น 203.0.113.10, 10.0.0.0/16" onChange={(e) => setNets(e.target.value)} aria-label="เครือข่ายที่ลงเวลาได้" />
          </label>
          <p className="muted small">ตำแหน่งจากมือถือปลอมได้ ใช้ร่วมกับเครือข่ายของโรงพยาบาลจะแน่นอนขึ้น</p>
        </details>
      </section>

      <section className="card hr-section" aria-labelledby="hr-outside">
        <header className="hr-head">
          <span className="hr-icon c-green"><MapPin size={20} aria-hidden /></span>
          <div>
            <h2 id="hr-outside">ผู้มีสิทธิ์ลงเวลานอกพื้นที่</h2>
            <p className="muted small">อนุญาตเฉพาะรายชื่อที่เลือก รวมถึงกรณีอยู่นอกเครือข่ายที่ทำงาน ผู้มีสิทธิ์ยังต้องระบุเหตุผลและยืนยันตัวตนตามที่ตั้งไว้</p>
          </div>
        </header>
        <p className="small">เลือกแล้ว {(s.outsideUserIds ?? []).length} คน · หากไม่เลือกรายชื่อ จะไม่มีใครลงเวลานอกพื้นที่ได้</p>
        <input type="search" aria-label="ค้นหาผู้มีสิทธิ์ลงเวลานอกพื้นที่" placeholder="ค้นหาชื่อหรือหน่วยงาน" value={memberQuery} onChange={(e) => setMemberQuery(e.target.value)} />
        <div className="outside-members" role="group" aria-label="รายชื่อผู้มีสิทธิ์ลงเวลานอกพื้นที่">
          {members.filter((m) => `${m.displayName} ${m.departmentName ?? ''}`.toLocaleLowerCase().includes(memberQuery.trim().toLocaleLowerCase())).map((m) => (
            <label key={m.userId} className="outside-member">
              <input type="checkbox" checked={(s.outsideUserIds ?? []).includes(m.userId)} onChange={(e) => setS({ ...s, outsideUserIds: e.target.checked ? [...(s.outsideUserIds ?? []), m.userId] : (s.outsideUserIds ?? []).filter((id) => id !== m.userId) })} />
              <span>{m.displayName}{m.departmentName && <span className="muted small"> · {m.departmentName}</span>}</span>
            </label>
          ))}
        </div>
        <p className="muted small">กดบันทึกด้านล่างเพื่อใช้สิทธิ์ที่เลือก ผู้ดูแลระบบต้องอยู่ในรายชื่อด้วยหากต้องลงเวลานอกพื้นที่</p>
      </section>

      {/* ---------- Identity ---------- */}
      <section className="card hr-section" aria-labelledby="hr-identity">
        <header className="hr-head">
          <span className="hr-icon c-violet">
            <ScanFace size={20} aria-hidden />
          </span>
          <div>
            <h2 id="hr-identity">ยืนยันตัวตนตอนลงเวลา</h2>
            <p className="muted small">กันการลงเวลาแทนกัน</p>
          </div>
        </header>
        <div className="choice-cards" role="radiogroup" aria-label="การยืนยันตัวตน">
          {(
            [
              ['none', 'ไม่ต้อง', 'กดปุ่มลงเวลาอย่างเดียว', ShieldOff],
              ['photo', 'ถ่ายรูป', 'ถ่ายรูปสด HRD ดูรูปเอง', Camera],
              ['face', 'สแกนใบหน้า', 'ระบบเทียบใบหน้าให้', ScanFace],
            ] as const
          ).map(([m, title, sub, Icon]) => (
            <label key={m} className={'choice-card' + (identity === m ? ' on' : '')}>
              <input type="radio" name="identity" checked={identity === m} onChange={() => setS({ ...s, photoRequired: m !== 'none', faceRequired: m === 'face' })} />
              <Icon size={20} aria-hidden />
              <strong>{title}</strong>
              <span className="muted small">{sub}</span>
            </label>
          ))}
        </div>
        {s.faceRequired && (
          <label className="hr-field">
            <span className="hr-label">
              ความเหมือนที่ถือว่าผ่าน: <strong>{s.faceThreshold}%</strong> <span className="muted">(สูง = เข้มงวด)</span>
            </span>
            <input type="range" min={70} max={85} step={1} value={s.faceThreshold} onChange={(e) => setS({ ...s, faceThreshold: Number(e.target.value) })} aria-label="เกณฑ์ความเหมือนของใบหน้า" />
          </label>
        )}
        {identity !== 'none' && (
          <ul className="hr-notes small muted">
            {s.faceRequired ? (
              <>
                <li>พนักงานลงทะเบียนใบหน้าครั้งเดียว HRD อนุมัติในแท็บ "ใบหน้า"</li>
                <li>ตอนลงเวลาต้องถอดหน้ากาก แล้วทำ 2 ท่าที่ระบบสุ่ม (หันซ้าย/ขวา กะพริบตา ยิ้ม)</li>
                <li>ไม่ผ่าน 3 ครั้ง ส่งให้ HRD ตรวจได้ที่ "บันทึกรายวัน" › รอตรวจ</li>
              </>
            ) : (
              <li>ถ่ายรูปสดจากกล้องหน้า เลือกรูปจากคลังไม่ได้ ดูรูปได้ในแท็บ "บันทึกรายวัน"</li>
            )}
            <li>อุปกรณ์ที่ไม่มีกล้องลงเวลาไม่ได้ ระบบแจ้งให้เปลี่ยนอุปกรณ์</li>
            <li>รูปเห็นเฉพาะผู้ดูแลองค์กรกับเจ้าตัว และลบเองเมื่อครบ 90 วัน</li>
          </ul>
        )}
      </section>

      <BackofficePanel orgId={orgId} />

      {(dirty || msg || error) && (
        <div className={'save-bar' + (dirty ? ' dirty' : '')} role="status">
          <span className="grow">{error ? <span className="error">{error}</span> : dirty ? 'มีการเปลี่ยนแปลงที่ยังไม่บันทึก' : '✅ ' + msg}</span>
          {dirty && (
            <>
              <button
                type="button"
                className="btn ghost small"
                onClick={() => {
                  setS(saved);
                  setNets(saved?.allowedNetworks.join(', ') ?? '');
                  setError('');
                }}
              >
                ยกเลิก
              </button>
              <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
                บันทึก
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export const boLabel: Record<string, [string, string]> = {
  hold: ['wait', 'รอ HRD ตรวจก่อนส่ง'],
  pending: ['wait', 'รอส่ง BACKoffice'],
  sent: ['ok', 'ส่ง BACKoffice แล้ว'],
  failed: ['off', 'ส่ง BACKoffice ไม่สำเร็จ'],
  no_id: ['off', 'ไม่มี BACKoffice ID'],
  skip: ['mute', 'ไม่ส่ง (HRD ปฏิเสธ)'],
};

/** HRD: is sending clock-ins to BACKoffice working? Test reads only. */
function BackofficePanel({ orgId }: { orgId: string }) {
  const [info, setInfo] = useState<BackofficeInfo | null>(null);
  const [sn, setSn] = useState('');
  const [test, setTest] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    attendance
      .backoffice(orgId)
      .then(setInfo)
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);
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
  if (!info) return error ? <p className="error">{error}</p> : null;
  const c = info.counts;
  return (
    <section className="card hr-section" aria-labelledby="hr-bo">
      <header className="hr-head">
        <span className="hr-icon c-amber">
          <Link2 size={20} aria-hidden />
        </span>
        <div>
          <h2 id="hr-bo">ส่งเวลาเข้า BACKoffice</h2>
          <p className="muted small">ส่งเวลาลงงานไปที่ระบบ Time Attendance ของ BACKoffice อัตโนมัติ (เหมือนเครื่องสแกนนิ้วอีกเครื่อง)</p>
        </div>
        <span className={'sbadge ' + (info.configured ? 'ok' : 'mute')}>{info.configured ? 'เชื่อมต่อแล้ว' : 'ยังไม่เชื่อมต่อ'}</span>
      </header>
      {info.configured ? (
        <p className="small">
          ส่งไปที่ <strong>{info.host}</strong> ในนามเครื่อง <strong>{info.deviceSn}</strong>
          {info.lastSentAt && ` · ส่งล่าสุด ${formatDate(info.lastSentAt)} ${formatTime(info.lastSentAt)} น.`}
        </p>
      ) : (
        <p className="small">ยังไม่ได้เชื่อมต่อ ติดต่อผู้ดูแลระบบ (ฝ่ายไอที) ให้ตั้งค่าการเชื่อมต่อ ระหว่างนี้เวลาลงงานยังเก็บใน SCP Talk ครบ เชื่อมต่อแล้วจะส่งย้อนหลัง 31 วันให้</p>
      )}
      <div className="bo-counts" aria-label="สถานะ 31 วันล่าสุด">
        {(['sent', 'pending', 'hold', 'failed', 'no_id'] as const).map((k) => (
          <span key={k} className={'bo-count ' + ((c[k] ?? 0) > 0 ? boLabel[k][0] : '')}>
            <strong>{(c[k] ?? 0).toLocaleString('th-TH')}</strong>
            <span>{boLabel[k][1]}</span>
          </span>
        ))}
      </div>
      {info.membersWithoutId > 0 && (
        <p className="small late-note">
          พนักงาน {info.membersWithoutId.toLocaleString('th-TH')} คนยังไม่มี BACKoffice ID จะไม่ถูกส่ง · ใส่ได้ที่หน้า องค์กร › สมาชิก › แก้ไข
        </p>
      )}
      {info.lastError && <p className="late-note small">ปัญหาล่าสุด: {info.lastError}</p>}
      {info.configured && (
        <div className="row-form wrap">
          <input value={sn} placeholder={`หมายเลขเครื่อง (ว่าง = ${info.deviceSn})`} onChange={(e) => setSn(e.target.value)} aria-label="หมายเลขเครื่องที่จะทดสอบ" />
          <button
            type="button"
            className="btn small"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await attendance.testBackoffice(orgId, sn.trim());
                setTest(r.ok ? `✅ เชื่อมต่อได้ · เครื่อง ${r.deviceSn} วันนี้มี ${r.count ?? 0} รายการ` : `❌ ${r.message}`);
              })
            }
          >
            ทดสอบการเชื่อมต่อ
          </button>
          <button type="button" className="btn small" disabled={busy} onClick={() => void run(async () => setInfo(await attendance.retryBackoffice(orgId)))}>
            ส่งรายการที่ค้างตอนนี้
          </button>
        </div>
      )}
      {test && <p className="small">{test}</p>}
      {error && <p className="error">{error}</p>}
      {!info.configured && (
        <details className="hr-more">
          <summary>
            <ChevronDown size={15} aria-hidden /> สำหรับผู้ดูแลระบบ: วิธีตั้งค่า
          </summary>
          <p className="small muted">
            ใส่ <code>SCP_BACKOFFICE_URL</code>, <code>SCP_BACKOFFICE_TOKEN</code> และ <code>SCP_BACKOFFICE_DEVICE_SN</code> ในไฟล์ <code>config\scptalk.env</code> บนเครื่องเซิร์ฟเวอร์ แล้วรัน <code>restart.ps1</code>
          </p>
        </details>
      )}
    </section>
  );
}
