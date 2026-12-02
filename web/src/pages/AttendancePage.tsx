import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  AlarmClock,
  CalendarCheck,
  CalendarX,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  ImageOff,
  LogIn,
  Lock,
  LogOut,
  MapPin,
  ScanFace,
  Search,
  Umbrella,
  UserX,
} from 'lucide-react';
import { dayTone, followUpLabel, followUps, lateText, monthStats, outOpensAt, scanFailNote, shownDays } from '../lib/attview';
import { Avatar } from './Avatar';
import { ClockCamera } from './ClockCamera';
import { FaceScan } from './FaceScan';
import { ensureWasmAllowed } from '../lib/face';
import { useApprovalsEnabled } from '../lib/features';
import { useSession } from '../lib/session';
import {
  ApiError,
  attendance,
  errorMessage,
  type AttendanceLogEntry,
  type AttendanceSettings,
  type AttendanceSummary,
  type ClockPhoto,
  type DayStatus,
  type FaceChallenge,
  type FaceEnrollment,
  type FaceMe,
  type OutsideReason,
  type ScanFailure,
  OUTSIDE_TYPES,
} from '../lib/api';
import { formatDate, formatTime } from '../lib/time';
import { useOrg } from './Layout';
import { saveBlob } from '../lib/download';
import { areaStatus } from '../lib/geo';
import { AreaMap } from './AreaMap';
import { AttendanceSettingsPanel, boLabel } from './AttendanceSettings';
import { HrdPersonModal } from './HrdPersonModal';
import { DayPicker, MonthPicker } from './ThaiDate';

const statusLabel: Record<DayStatus['status'], string> = {
  on_time: 'ตรงเวลา',
  late: 'สาย',
  absent: 'ขาด',
  leave: 'ลา',
  off: 'วันหยุด',
  holiday: 'วันหยุด',
  upcoming: '—',
  working: 'กำลังทำงาน',
  incomplete: 'ไม่ลงเวลาออก',
  not_member: '—',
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

/** The tab strip. On a narrow phone it scrolls sideways to show the chosen
 * tab, only when the tab changes: it never moves the page up or down (it
 * scrolled itself into view on every redraw, which threw the page back to the top). */
function AttTabs({ tabs, active, onPick }: { tabs: [string, string][]; active: string; onPick: (k: string) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = strip.current;
    const el = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!box || !el) return;
    const b = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left < b.left) box.scrollLeft -= b.left - r.left;
    else if (r.right > b.right) box.scrollLeft += r.right - b.right;
  }, [active]);
  return (
    <div className="seg att-tabs" role="tablist" ref={strip}>
      {tabs.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={active === k} className={active === k ? 'active' : ''} onClick={() => onPick(k)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export function AttendancePage({ manage = false }: { manage?: boolean }) {
  const { org } = useOrg();
  const [params, setParams] = useSearchParams();
  const admin = org && (org.myRole === 'owner' || org.myRole === 'admin');
  if (!org) return null;

  if (manage) {
    if (!admin) {
      return (
        <section className="card">
          <h1>จัดการลงเวลา (HRD)</h1>
          <p role="alert">หน้านี้สำหรับผู้ดูแลและเจ้าขององค์กร</p>
          <Link className="btn" to="/attendance">
            กลับหน้าลงเวลา
          </Link>
        </section>
      );
    }
    const tab = params.get('tab') ?? 'faces';
    return (
      <>
        <div className="page-head">
          <div>
            <h1>ลงเวลา · จัดการระบบ</h1>
            <p className="muted small page-sub">อนุมัติใบหน้าสำหรับสแกนลงเวลา ตั้งค่าเวลา/พื้นที่/วันหยุด และเชื่อมต่อ BACKoffice</p>
          </div>
          <Link className="btn ghost small" to="/attendance">
            <Clock size={16} aria-hidden /> ไปหน้าลงเวลาและรายงาน
          </Link>
        </div>
        <AttTabs
          tabs={[
            ['faces', 'ใบหน้า'],
            ['settings', 'ตั้งค่า'],
          ]}
          active={tab}
          onPick={(k) => {
            const next = new URLSearchParams(params);
            next.set('tab', k);
            setParams(next);
          }}
        />
        {tab === 'settings' ? <AttendanceSettingsPanel orgId={org.id} /> : <FaceAdmin orgId={org.id} />}
      </>
    );
  }

  const tab = params.get('tab') ?? 'me';
  return (
    <>
      <div className="page-head">
        <div>
          <h1>ลงเวลา</h1>
          <p className="muted small page-sub">ลงเวลาเข้า-ออกงานจากมือถือหรือคอม และดูประวัติ</p>
        </div>
        {admin && (
          <Link className="btn ghost small" to="/admin?section=attendance">
            จัดการใบหน้า & ตั้งค่า (หน้า Admin) →
          </Link>
        )}
      </div>
      {admin && (
        <AttTabs
          tabs={[
            ['me', 'ของฉัน'],
            ['report', 'รายงาน'],
            ['log', 'บันทึกรายวัน'],
          ]}
          active={tab}
          onPick={(k) => {
            const next = new URLSearchParams(params);
            next.set('tab', k);
            setParams(next);
          }}
        />
      )}
      {tab === 'report' && admin ? (
        <Report orgId={org.id} />
      ) : tab === 'log' && admin ? (
        <DailyLog orgId={org.id} />
      ) : (
        <Mine orgId={org.id} />
      )}
    </>
  );
}

function Mine({ orgId }: { orgId: string }) {
  const { user } = useSession();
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
  const [camera, setCamera] = useState<'in' | 'out' | null>(null);
  const [askOutside, setAskOutside] = useState<'in' | 'out' | null>(null);
  const approvals = useApprovalsEnabled();
  const [face, setFace] = useState<FaceMe | null>(null);
  const [scan, setScan] = useState<{ kind: 'in' | 'out'; challenge: FaceChallenge; review: boolean } | null>(null);
  const [faceMsg, setFaceMsg] = useState<{ tone: 'pass' | 'review' | 'fail'; text: string; kind: 'in' | 'out'; canReview: boolean } | null>(null);
  const [enrolling, setEnrolling] = useState(false);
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
    attendance
      .faceMe(orgId)
      .then(setFace)
      .catch(() => undefined);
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
  // The face scan needs WebAssembly, which only a page loaded at /attendance gets.
  useEffect(() => {
    if (settings?.faceRequired) ensureWasmAllowed();
  }, [settings?.faceRequired]);
  const area = settings ? areaStatus(settings, pos) : { kind: 'free' as const };
  const inArea = area.kind === 'free' || area.kind === 'inside';
  const canClock = !settings || settings.clockAccessMode !== 'selected' || (!!user && (settings.clockUserIds ?? []).includes(user.id));
  const canOutside = !!user && !!settings?.outsideUserIds?.includes(user.id);
  const areaBlocked = area.kind === 'outside' && !canOutside;

  // Clocking outside the area: the reason (picked + written) comes first.
  const outside = useRef<OutsideReason | undefined>(undefined);
  function clock(kind: 'in' | 'out') {
    if (areaBlocked) {
      setError('คุณไม่ได้รับสิทธิ์ลงเวลานอกพื้นที่ กรุณาติดต่อผู้ดูแลระบบ');
      return;
    }
    if (mode !== 'none' && area.kind === 'outside' && !outside.current) {
      setAskOutside(kind);
      return;
    }
    proceed(kind);
  }
  // A face scan or a photo, when HRD requires one, comes before clocking.
  function proceed(kind: 'in' | 'out') {
    if (settings?.faceRequired) void startScan(kind, false);
    else if (settings?.photoRequired) {
      setError('');
      setCamera(kind);
    } else void send(kind);
  }

  async function startScan(kind: 'in' | 'out', review: boolean) {
    setError('');
    setFaceMsg(null);
    try {
      setScan({ kind, challenge: await attendance.faceChallenge(orgId, kind), review });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // Closed or timed out before the pictures were taken: it counts as a failed
  // scan (three let the person send one to HRD), and HRD sees why.
  async function giveUp(why?: string) {
    if (!scan) return;
    const { kind, challenge } = scan;
    setScan(null);
    let attempts = challenge.attempts + 1;
    try {
      attempts = (await attendance.faceAbandon(orgId, challenge.id, why ?? '')).attempts;
    } catch {
      /* counted when the next scan starts */
    }
    const canReview = attempts >= challenge.maxAttempts;
    setFaceMsg({
      tone: 'fail',
      kind,
      canReview,
      text:
        `ยังสแกน${kind === 'in' ? 'เข้า' : 'ออก'}งานไม่สำเร็จ ยังไม่ได้ลงเวลา` +
        (canReview ? ` · ไม่สำเร็จ ${attempts} ครั้งแล้ว ส่งให้ HRD ตรวจได้` : ' · ลองอีกครั้งในที่สว่าง หรือกดเปิดไฟหน้าจอ'),
    });
  }

  async function sendScan(pictures: Blob[]) {
    if (!scan) return;
    const { kind, challenge, review } = scan;
    setScan(null);
    setBusy(true);
    const label = kind === 'in' ? 'เข้างาน' : 'ออกงาน';
    try {
      const where = mode === 'none' ? undefined : (pos ?? (await position()));
      const r = await attendance.faceClock(orgId, challenge.id, pictures, where, review, outside.current);
      outside.current = undefined;
      setToday(r.today);
      load();
      setFaceMsg(
        r.face.status === 'pass'
          ? { tone: 'pass', kind, canReview: false, text: `✅ ลงเวลา${label}แล้ว · ใบหน้าตรงกัน ${r.face.score ?? '-'}%` }
          : { tone: 'review', kind, canReview: false, text: `ลงเวลา${label}แล้ว รอ HRD ตรวจ (${r.face.note || 'ส่งให้ตรวจ'})` },
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === 'outside_reason_required') {
        outside.current = undefined;
        setAskOutside(kind);
      } else if (e instanceof ApiError && e.code === 'face_failed') {
        setFaceMsg({ tone: 'fail', kind, text: e.message, canReview: challenge.attempts + 1 >= challenge.maxAttempts });
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function send(kind: 'in' | 'out', photo?: Blob) {
    setCamera(null);
    setBusy(true);
    setError('');
    try {
      const where = mode === 'none' ? undefined : (pos ?? (await position()));
      const proof: ClockPhoto | undefined = photo ? { photoId: await attendance.uploadPhoto(orgId, photo) } : undefined;
      const r = await attendance.clock(orgId, kind, where, proof, outside.current);
      outside.current = undefined;
      setToday(r.today);
      load();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'outside_reason_required') {
        // The server found me outside (or off the work network): ask why.
        outside.current = undefined;
        setAskOutside(kind);
      } else setError(errorMessage(e));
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
  const outLock = canOut && !today?.out && settings ? outOpensAt(settings, now) : null;
  const stats = monthStats(days);
  const rows = shownDays(days);

  return (
    <>
      <section className="card clock-card">
        <div className="clock-time" aria-label="เวลาปัจจุบัน">
          {clockText}
        </div>
        <div className="muted">{formatDate(now)}</div>
        {settings && (
          <div className="clock-rules muted small">
            <span>
              <Clock size={14} aria-hidden /> เวลาทำงาน {settings.workStart}–{settings.workEnd} น. (ผ่อนผัน {settings.graceMinutes} นาที)
            </span>
            {mode !== 'none' && (
              <span>
                <MapPin size={14} aria-hidden /> {mode === 'circle' ? `ต้องอยู่ในรัศมี ${settings.officeRadiusM} ม.` : 'ต้องอยู่ในขอบเขตที่กำหนด'}
              </span>
            )}
            {settings.faceRequired ? (
              <span>
                <ScanFace size={14} aria-hidden /> สแกนใบหน้าตอนลงเวลา (ถอดหน้ากาก)
              </span>
            ) : (
              settings.photoRequired && (
                <span>
                  <Camera size={14} aria-hidden /> ถ่ายรูปตอนลงเวลา
                </span>
              )
            )}
          </div>
        )}
        {!canClock ? (
          <div className="notice warn" role="status" style={{ maxWidth: 460, textAlign: 'left', marginTop: '0.4rem' }}>
            <strong>🔒 บัญชีนี้ยังไม่ได้เปิดสิทธิ์ลงเวลาผ่านแอป SCP Talk</strong>
            <p className="muted small" style={{ margin: '0.35rem 0 0' }}>
              ขณะนี้ระบบเปิดให้ลงเวลาผ่านแอปเฉพาะผู้ที่ได้รับสิทธิ์ (กลุ่มนำร่อง: แอดมิน / HRD / งานสุขภาพดิจิทัล) กรุณาลงเวลาผ่านเครื่องสแกนของโรงพยาบาลตามปกติ หรือติดต่อ HRD หากต้องการขอเปิดสิทธิ์
            </p>
          </div>
        ) : (
          <>
            {settings && mode !== 'none' && (
              <>
                <div className={'area-status ' + area.kind} data-testid="area-status" role="status">
                  {area.kind === 'inside' && '✅ อยู่ในพื้นที่ลงเวลา'}
                  {area.kind === 'outside' && `📍 ยังไม่ถึงพื้นที่ลงเวลา อีกประมาณ ${Math.max(1, Math.round(area.distanceM ?? 0)).toLocaleString('th-TH')} ม.`}
                  {area.kind === 'waiting' && (geoError || 'กำลังหาตำแหน่ง GPS…')}
                </div>
                {area.kind === 'outside' && (canIn || (canOut && !today?.out)) && <p className="muted small">{canOutside ? 'คุณได้รับสิทธิ์ลงเวลานอกพื้นที่ ต้องเลือกเหตุผลและระบุรายละเอียด' : 'คุณไม่ได้รับสิทธิ์ลงเวลานอกพื้นที่ กรุณาเข้าพื้นที่ลงเวลาหรือติดต่อผู้ดูแลระบบ'}</p>}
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
            <div className="clock-action">
              {today?.status === 'leave' ? (
                <div className="clock-done leave">
                  <Umbrella size={30} aria-hidden />
                  วันนี้ลา{today.leave ? ` (${today.leave})` : ''}
                </div>
              ) : canIn ? (
                <button className={'clock-btn in' + (!inArea ? ' outside' : '')} disabled={busy || area.kind === 'waiting' || areaBlocked} onClick={() => clock('in')} aria-label="ลงเวลาเข้างาน">
                  <LogIn size={30} aria-hidden />
                  <strong>เข้างาน</strong>
                  <span>{clockText.slice(0, 5)}</span>
                </button>
              ) : canOut && !today?.out && outLock ? (
                <div className="clock-locked">
                  <button className="clock-btn out" disabled aria-label={`ออกงานได้ตั้งแต่ ${outLock.at} น.`} data-testid="clock-out-locked">
                    <Lock size={28} aria-hidden />
                    <strong>ออกงาน</strong>
                    <span>{outLock.at} น.</span>
                  </button>
                  <p className="muted small" role="status">
                    กำลังปฏิบัติงาน · สแกนออกได้ตั้งแต่ {outLock.at} น. (อีก {lateText(outLock.minutesLeft)})
                    <br />
                    ต้องออกก่อนเวลา? ยื่นคำขอแก้เวลาหรือติดต่อ HRD
                  </p>
                </div>
              ) : canOut && !today?.out ? (
                <button className={'clock-btn out' + (!inArea ? ' outside' : '')} disabled={busy || area.kind === 'waiting' || areaBlocked} onClick={() => clock('out')} aria-label="ลงเวลาออกงาน">
                  <LogOut size={30} aria-hidden />
                  <strong>ออกงาน</strong>
                  <span>{clockText.slice(0, 5)}</span>
                </button>
              ) : today?.out ? (
                <div className="clock-done">
                  <CheckCircle2 size={34} aria-hidden />
                  ลงเวลาครบแล้ว
                  <button className="btn ghost small" disabled={busy || area.kind === 'waiting' || areaBlocked} onClick={() => clock('out')}>
                    ลงเวลาออกงานใหม่
                  </button>
                </div>
              ) : null}
            </div>
          </>
        )}
        {today && (
          <div className="clock-today">
            <span className={'sbadge ' + dayTone[today.status]}>{statusLabel[today.status]}</span>
            <span className="clock-slot">
              <LogIn size={15} aria-hidden />
              <span>เข้า {t(today.in)}</span>
            </span>
            <span className="clock-slot">
              <LogOut size={15} aria-hidden />
              <span>ออก {t(today.out)}</span>
            </span>
            {today.lateMinutes > 0 && <span className="late-note">สาย {lateText(today.lateMinutes)}</span>}
          </div>
        )}
        {faceMsg && (
          <div className={'face-result ' + faceMsg.tone} role="status">
            <p className={faceMsg.tone === 'fail' ? 'error' : ''}>{faceMsg.text}</p>
            {faceMsg.tone === 'fail' && (
              <div className="row-form wrap">
                <button className="btn small" disabled={busy} onClick={() => void startScan(faceMsg.kind, false)}>
                  สแกนอีกครั้ง
                </button>
                {faceMsg.canReview && (
                  <button className="btn small" disabled={busy} onClick={() => void startScan(faceMsg.kind, true)}>
                    สแกนอีกครั้งและส่งให้ HRD ตรวจ
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>

      {settings?.faceRequired && face && <FaceCard face={face} onEnroll={() => setEnrolling(true)} onWithdraw={async () => setFace(await attendance.withdrawFace(orgId))} />}

      {camera && <ClockCamera kind={camera} onPhoto={(jpeg) => void send(camera, jpeg)} onClose={() => setCamera(null)} />}
      {askOutside && (
        <OutsideDialog
          kind={askOutside}
          distanceM={area.kind === 'outside' ? area.distanceM : undefined}
          onClose={() => setAskOutside(null)}
          onDone={(why) => {
            outside.current = why;
            const k = askOutside;
            setAskOutside(null);
            proceed(k);
          }}
        />
      )}
      {scan && (
        <FaceScan
          title={`สแกนใบหน้า ลงเวลา${scan.kind === 'in' ? 'เข้างาน' : 'ออกงาน'}`}
          steps={['front', ...scan.challenge.steps]}
          expiresAt={scan.challenge.expiresAt}
          manual={scan.review}
          onDone={(p) => void sendScan(p)}
          onClose={(why) => void giveUp(why)}
        />
      )}
      {enrolling && (
        <FaceEnroll
          orgId={orgId}
          onDone={(f) => {
            setFace(f);
            setEnrolling(false);
          }}
          onClose={() => setEnrolling(false)}
        />
      )}

      {notice && (
        <p className="notice">
          ส่งคำขอแก้เวลาแล้ว รอผู้ดูแลอนุมัติ — <Link to={`/approvals/${notice}`}>ดูคำขอ</Link>
        </p>
      )}

      <div className="page-head">
        <h2>ประวัติรายเดือน</h2>
        <MonthPicker label="เลือกเดือน" value={month} max={thisMonth()} onChange={setMonth} />
      </div>
      <div className="stats att-stats">
        {(
          [
            ['มาทำงาน', stats.worked, 'วัน', CalendarCheck, 'ok'],
            ['สาย', stats.late, 'ครั้ง', AlarmClock, 'wait'],
            ['ขาด', stats.absent, 'วัน', UserX, 'off'],
            ['ลา', stats.leave, 'วัน', Umbrella, 'info'],
          ] as const
        ).map(([label, n, unit, Icon, tone]) => (
          <div key={label} className={'stat static ' + tone}>
            <span className="stat-icon" aria-hidden>
              <Icon size={20} />
            </span>
            <span className="stat-n">
              {n} <small>{unit}</small>
            </span>
            <span className="stat-label">{label === 'สาย' && stats.lateMinutes ? `สาย รวม ${lateText(stats.lateMinutes)}` : label}</span>
          </div>
        ))}
      </div>
      {rows.length === 0 ? (
        <div className="empty-state card">
          <CalendarX size={34} aria-hidden />
          <p>ยังไม่มีวันทำงานในเดือนนี้</p>
        </div>
      ) : (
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
              {rows.map((d) => {
                const wd = new Date(d.date + 'T00:00:00').getDay() || 7;
                return (
                  <tr key={d.date} className={d.status === 'off' || d.status === 'holiday' ? 'off' : ''}>
                    <td className="att-date">
                      <span className="att-day">{Number(d.date.slice(8))}</span>
                      <span className="muted small">{dayNames[wd]}</span>
                    </td>
                    <td>
                      <span className={'sbadge ' + dayTone[d.status]}>{statusLabel[d.status]}</span>
                      {d.leave && <span className="muted small"> {d.leave}</span>}
                      {d.holiday && <span className="muted small"> {d.holiday}</span>}
                      {d.lateMinutes > 0 && <span className="late-note small"> {lateText(d.lateMinutes)}</span>}
                      {d.corrected && <span className="muted small"> (แก้ไขแล้ว)</span>}
                      {scanFailNote(d) && <span className="scan-fail-note small">{scanFailNote(d)}</span>}
                    </td>
                    <td className="att-time">{t(d.in)}</td>
                    <td className="att-time">{t(d.out)}</td>
                    <td className="att-fix">
                      {approvals && ['absent', 'incomplete', 'late'].includes(d.status) && (
                        <button
                          className="btn ghost small"
                          onClick={() => {
                            const kind = d.in ? 'out' : 'in';
                            // The scan that did not pass is the best guess of the real time.
                            const failed = d.scanFailedKind === kind && d.scanFailedAt ? formatTime(d.scanFailedAt) : null;
                            const time = failed ?? (kind === 'out' ? (settingsEnd(settings) ?? '17:00') : (settings?.workStart ?? '08:00'));
                            setFixing({ date: d.date, kind, time, reason: failed ? `สแกนใบหน้าตอน ${failed} น. แต่ไม่ผ่าน` : '' });
                          }}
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
      )}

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
  const [q, setQ] = useState('');
  const [hrdView, setHrdView] = useState<{ userId: string; tab: 'profile' | 'face' | 'attendance' } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    attendance
      .report(orgId, month)
      .then((r) => setPeople(r.people))
      .catch((e) => setError(errorMessage(e)));
  }, [orgId, month]);
  useEffect(load, [load]);

  async function csv() {
    try {
      await saveBlob(await attendance.reportCsv(orgId, month), `attendance-${month}.csv`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const shown = (people ?? []).filter((p) => !q.trim() || (p.displayName + ' ' + p.department).toLowerCase().includes(q.trim().toLowerCase()));
  const sum = (k: 'late' | 'absent' | 'incomplete' | 'leave') => (people ?? []).reduce((n, p) => n + p[k], 0);
  return (
    <>
      <div className="report-tools">
        <MonthPicker label="เดือนของรายงาน" value={month} max={thisMonth()} onChange={setMonth} />
        <label className="search">
          <Search size={18} aria-hidden />
          <input type="search" placeholder="ค้นหาชื่อหรือแผนก" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาพนักงาน" />
        </label>
        <button className="btn" onClick={csv}>
          <Download size={16} aria-hidden /> ดาวน์โหลด CSV
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="stats att-stats">
        {(
          [
            ['พนักงาน', people?.length ?? 0, 'คน', CalendarCheck, 'brand'],
            ['สาย', sum('late'), 'ครั้ง', AlarmClock, 'wait'],
            ['ขาด', sum('absent'), 'วัน', UserX, 'off'],
            ['ไม่ลงเวลาออก', sum('incomplete'), 'ครั้ง', LogOut, 'mute'],
          ] as const
        ).map(([label, n, unit, Icon, tone]) => (
          <div key={label} className={'stat static ' + tone}>
            <span className="stat-icon" aria-hidden>
              <Icon size={20} />
            </span>
            <span className="stat-n">
              {n} <small>{unit}</small>
            </span>
            <span className="stat-label">{label}</span>
          </div>
        ))}
      </div>
      <div className="table-wrap card">
        <table className="att-table report">
          <thead>
            <tr>
              <th>ชื่อ (กดดูข้อมูลได้)</th>
              <th>แผนก</th>
              <th>มา</th>
              <th>สาย</th>
              <th>เวลาที่สาย</th>
              <th>ขาด</th>
              <th>ลา</th>
              <th>ไม่ลงออก</th>
              <th>จัดการ</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.userId} className="hrd-clickable-row" onClick={() => setHrdView({ userId: p.userId, tab: 'attendance' })}>
                <td>
                  <button
                    type="button"
                    className="att-person link-like"
                    onClick={(e) => {
                      e.stopPropagation();
                      setHrdView({ userId: p.userId, tab: 'attendance' });
                    }}
                  >
                    <Avatar name={p.displayName} userId={p.userId} size="sm" />
                    <strong>{p.displayName}</strong>
                  </button>
                </td>
                <td className="muted">{p.department || '—'}</td>
                <td>{p.present}</td>
                <td className={p.late ? 'warn' : 'zero'}>{p.late}</td>
                <td className={p.lateMinutes ? 'warn' : 'zero'}>{p.lateMinutes ? lateText(p.lateMinutes) : 0}</td>
                <td className={p.absent ? 'bad' : 'zero'}>{p.absent}</td>
                <td className={p.leave ? '' : 'zero'}>{p.leave}</td>
                <td className={p.incomplete ? 'warn' : 'zero'}>{p.incomplete}</td>
                <td onClick={(e) => e.stopPropagation()}>
                  <div className="actions" style={{ justifyContent: 'flex-start', gap: '0.25rem' }}>
                    <button type="button" className="btn ghost small" onClick={() => setHrdView({ userId: p.userId, tab: 'profile' })}>
                      โปรไฟล์
                    </button>
                    <button type="button" className="btn ghost small" onClick={() => setHrdView({ userId: p.userId, tab: 'face' })}>
                      ใบหน้า
                    </button>
                    <button type="button" className="btn ghost small" onClick={() => setHrdView({ userId: p.userId, tab: 'attendance' })}>
                      ตารางเวลา
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {people && shown.length === 0 && (
              <tr>
                <td colSpan={9} className="muted">
                  ไม่พบพนักงานที่ค้นหา
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {hrdView && (
        <HrdPersonModal
          orgId={orgId}
          userId={hrdView.userId}
          initialTab={hrdView.tab}
          initialMonth={month}
          onClose={() => setHrdView(null)}
          onChanged={load}
        />
      )}
    </>
  );
}

function FaceCard({ face, onEnroll, onWithdraw }: { face: FaceMe; onEnroll: () => void; onWithdraw: () => Promise<void> }) {
  const [error, setError] = useState('');
  return (
    <section className="card face-card">
      <ScanFace size={30} aria-hidden />
      <div className="grow">
        <strong>ใบหน้าสำหรับลงเวลา</strong>
        <div className="muted small">
          {face.status === 'active' && `✅ ลงทะเบียนแล้ว ตั้งแต่ ${formatDate(face.activeSince ?? 0)}`}
          {face.status === 'pending' && '⏳ รอ HRD อนุมัติ — ระหว่างนี้ลงเวลาได้ แต่ HRD จะตรวจทุกครั้ง'}
          {face.status === 'none' && 'ยังไม่ได้ลงทะเบียน — ลงทะเบียนครั้งเดียวก่อนลงเวลา'}
        </div>
        {!face.ready && <div className="late-note small">ระบบสแกนใบหน้ายังไม่พร้อม แจ้งผู้ดูแลระบบ</div>}
        {error && <p className="error small">{error}</p>}
      </div>
      <div className="row-form wrap">
        <button className={face.status === 'none' ? 'btn primary' : 'btn'} disabled={!face.ready} onClick={onEnroll}>
          {face.status === 'none' ? 'ลงทะเบียนใบหน้า' : 'ลงทะเบียนใหม่'}
        </button>
        {face.status !== 'none' && (
          <button
            className="btn ghost small danger-text"
            onClick={() => {
              if (window.confirm('ถอนความยินยอมและลบข้อมูลใบหน้าของคุณ? หลังลบ การลงเวลาจะส่งให้ HRD ตรวจทุกครั้งจนกว่าจะลงทะเบียนใหม่'))
                onWithdraw().catch((e) => setError(errorMessage(e)));
            }}
          >
            ถอนความยินยอม
          </button>
        )}
      </div>
    </section>
  );
}

/** Consent (PDPA s.26), then three guided pictures: front, left, right. */
function FaceEnroll({ orgId, onDone, onClose }: { orgId: string; onDone: (f: FaceMe) => void; onClose: () => void }) {
  const [agreed, setAgreed] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function upload(p: Blob[]) {
    setScanning(false);
    setBusy(true);
    setError('');
    try {
      onDone(await attendance.enrollFace(orgId, { front: p[0], left: p[1], right: p[2] }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (scanning) return <FaceScan title="ลงทะเบียนใบหน้า" steps={['front', 'turn_left', 'turn_right']} onDone={(p) => void upload(p)} onClose={() => setScanning(false)} />;
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card form" role="dialog" aria-label="ลงทะเบียนใบหน้า" onClick={(e) => e.stopPropagation()}>
        <h2>ลงทะเบียนใบหน้า</h2>
        <div className="small">
          <p>เพื่อยืนยันว่าผู้ลงเวลาเป็นคุณจริง ระบบจะเก็บ:</p>
          <ul>
            <li>รูปหน้าตรง 1 รูป และค่าตัวเลขของใบหน้าที่คำนวณจากรูป 3 รูป (ตรง หันซ้าย หันขวา)</li>
            <li>รูปตอนลงเวลาแต่ละครั้ง เก็บ 90 วัน</li>
          </ul>
          <p>
            ข้อมูลอยู่บนเซิร์ฟเวอร์ของโรงพยาบาลเท่านั้น ไม่ส่งให้บุคคลภายนอก ผู้ที่เห็นรูปคือ HRD/ผู้ดูแลองค์กรและตัวคุณ ใช้เพื่อการลงเวลาเท่านั้น ถอนความยินยอมได้ทุกเมื่อ (ข้อมูลใบหน้าจะถูกลบ)
            และถูกลบเมื่อพ้นสภาพสมาชิกขององค์กร
          </p>
          <p>ถ้าไม่ยินยอม ยังลงเวลาได้ด้วยการสแกน แต่ HRD จะตรวจทุกครั้ง</p>
        </div>
        <label className="check">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          ข้าพเจ้ายินยอมให้เก็บและใช้ข้อมูลใบหน้าเพื่อการลงเวลาตามที่ระบุข้างต้น
        </label>
        <p className="muted small">ถอดหน้ากากและแว่นกันแดด อยู่ในที่มีแสงสว่าง ทำตามที่บอกบนจอ: มองตรง → หันซ้าย → หันขวา</p>
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button className="btn ghost" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={!agreed || busy} onClick={() => setScanning(true)}>
            {busy ? 'กำลังตรวจ…' : 'เริ่มสแกน'}
          </button>
        </div>
      </div>
    </div>
  );
}

function LoadedImg({ load, alt }: { load: () => Promise<string>; alt: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    load()
      .then((u) => live && setSrc(u))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
    // load is a fresh closure each render; the picture depends on the caller's key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (failed) return <span className="att-nophoto">ไม่มีรูป</span>;
  return src ? <img src={src} alt={alt} /> : <span className="att-thumb loading" aria-hidden />;
}

/** HRD: approve or decline face registrations; see who is registered. */
function FaceAdmin({ orgId }: { orgId: string }) {
  const [list, setList] = useState<FaceEnrollment[] | null>(null);
  const [q, setQ] = useState('');
  const [zoom, setZoom] = useState<{ id: string; name: string } | null>(null);
  const [hrdView, setHrdView] = useState<{ userId: string; tab: 'profile' | 'face' | 'attendance' } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    attendance
      .faceEnrollments(orgId)
      .then(setList)
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);
  useEffect(load, [load]);
  async function decide(id: string, approve: boolean) {
    setError('');
    try {
      setList(await attendance.decideFace(orgId, id, approve));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function resetUser(userId: string, name: string) {
    if (!window.confirm(`ล้างข้อมูลใบหน้าของ ${name} เพื่อให้สแกนลงทะเบียนใหม่หรือไม่?`)) return;
    setError('');
    try {
      setList(await attendance.resetUserFace(orgId, userId));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  const term = q.trim().toLowerCase();
  const filtered = (list ?? []).filter((e) => !term || `${e.displayName} ${e.department}`.toLowerCase().includes(term));
  const pending = filtered.filter((e) => e.status === 'pending');
  const active = filtered.filter((e) => e.status === 'active');
  return (
    <>
      <div className="report-tools">
        <label className="search">
          <Search size={18} aria-hidden />
          <input type="search" placeholder="ค้นหาชื่อหรือหน่วยงานที่ลงทะเบียนใบหน้า" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาใบหน้า" />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <section className="card">
        <h2>รออนุมัติ {pending.length ? `(${pending.length})` : ''}</h2>
        <p className="muted small">กดที่รูปใบหน้าเพื่อขยายดู หรือกดที่ชื่อเพื่อดูข้อมูลโปรไฟล์และประวัติสแกน</p>
        {pending.length === 0 ? (
          <p className="muted">ไม่มีคำขอที่รออนุมัติ</p>
        ) : (
          <ul className="face-list">
            {pending.map((e) => (
              <li key={e.id}>
                <button type="button" className="att-thumb" onClick={() => setZoom({ id: e.id, name: e.displayName })} title="กดเพื่อขยายดูรูปใบหน้า">
                  <LoadedImg key={e.id} load={() => attendance.enrollmentPhoto(orgId, e.id)} alt={`ใบหน้าของ ${e.displayName}`} />
                </button>
                <button type="button" className="grow link-like" onClick={() => setHrdView({ userId: e.userId, tab: 'face' })}>
                  <strong>{e.displayName}</strong>
                  <span className="muted small">
                    {' '}
                    {e.department && `· ${e.department} `}· ส่งเมื่อ {formatDate(e.createdAt)} {formatTime(e.createdAt)}
                  </span>
                </button>
                <button className="btn ghost small" onClick={() => setHrdView({ userId: e.userId, tab: 'profile' })}>
                  โปรไฟล์
                </button>
                <button className="btn small" onClick={() => void decide(e.id, false)}>
                  ไม่อนุมัติ
                </button>
                <button className="btn primary small" onClick={() => void decide(e.id, true)}>
                  อนุมัติ
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="card">
        <h2>ลงทะเบียนแล้ว ({active.length})</h2>
        {active.length === 0 ? (
          <p className="muted">ยังไม่มี</p>
        ) : (
          <ul className="face-list">
            {active.map((e) => (
              <li key={e.id}>
                <button type="button" className="att-thumb" onClick={() => setZoom({ id: e.id, name: e.displayName })} title="กดเพื่อขยายดูรูปใบหน้า">
                  <LoadedImg key={e.id} load={() => attendance.enrollmentPhoto(orgId, e.id)} alt={`ใบหน้าของ ${e.displayName}`} />
                </button>
                <button type="button" className="grow link-like" onClick={() => setHrdView({ userId: e.userId, tab: 'face' })}>
                  <strong>{e.displayName}</strong>
                  <span className="muted small"> {e.department && `· ${e.department} `}· อนุมัติเมื่อ {formatDate(e.decidedAt ?? e.createdAt)}</span>
                </button>
                <button className="btn ghost small" onClick={() => setHrdView({ userId: e.userId, tab: 'profile' })}>
                  โปรไฟล์
                </button>
                <button className="btn ghost small" onClick={() => setHrdView({ userId: e.userId, tab: 'face' })}>
                  ประวัติสแกน
                </button>
                <button className="btn small" onClick={() => void resetUser(e.userId, e.displayName)}>
                  ให้สแกนใหม่
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {zoom && (
        <div className="dialog-backdrop" onClick={() => setZoom(null)}>
          <figure className="dialog card att-photo-view" onClick={(e) => e.stopPropagation()}>
            <LoadedImg key={zoom.id} load={() => attendance.enrollmentPhoto(orgId, zoom.id)} alt={`ใบหน้าของ ${zoom.name}`} />
            <figcaption>
              <strong>ใบหน้าลงทะเบียนของ {zoom.name}</strong>
            </figcaption>
            <button className="btn" onClick={() => setZoom(null)}>
              ปิด
            </button>
          </figure>
        </div>
      )}
      {hrdView && (
        <HrdPersonModal
          orgId={orgId}
          userId={hrdView.userId}
          initialTab={hrdView.tab}
          onClose={() => setHrdView(null)}
          onChanged={load}
        />
      )}
    </>
  );
}

const faceBadge: Record<string, [string, string]> = {
  pass: ['ok', 'ผ่าน'],
  review: ['wait', 'รอตรวจ'],
  approved: ['ok', 'HRD ยืนยัน'],
  rejected: ['off', 'HRD ปฏิเสธ'],
};

const todayDate = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });

function PhotoThumb({ orgId, entry, onOpen }: { orgId: string; entry: AttendanceLogEntry; onOpen: (url: string) => void }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (entry.photo !== 'ok') return;
    let live = true;
    attendance
      .photoUrl(orgId, entry.id)
      .then((u) => live && setUrl(u))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [orgId, entry.id, entry.photo]);
  if (entry.photo === 'expired') return <span className="muted small">รูปหมดอายุ</span>;
  if (entry.photo === 'none' && !entry.photoSkipReason && !failed) return <span className="muted">—</span>;
  if (entry.photo === 'none' || failed)
    return (
      <span className="att-nophoto" title={entry.photoSkipReason || 'ไม่มีรูป'}>
        <ImageOff size={18} aria-hidden />
      </span>
    );
  return url ? (
    <button type="button" className="att-thumb" onClick={() => onOpen(url)} aria-label={`ดูรูปของ ${entry.displayName}`}>
      <img src={url} alt="" />
    </button>
  ) : (
    <span className="att-thumb loading" aria-hidden />
  );
}

/** HRD's view of one day: every clock-in/out with its picture and flags. */
type LogFilter = 'all' | 'review' | 'failed' | 'follow';

function DailyLog({ orgId }: { orgId: string }) {
  // ?date=YYYY-MM-DD&filter=follow opens a given day's follow-up list (linked from the admin overview).
  const [params] = useSearchParams();
  const [date, setDate] = useState(() => {
    const d = params.get('date') ?? '';
    return /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= todayDate() ? d : todayDate();
  });
  const [records, setRecords] = useState<AttendanceLogEntry[] | null>(null);
  const [failures, setFailures] = useState<ScanFailure[]>([]);
  const [filter, setFilter] = useState<LogFilter>(() => {
    const f = params.get('filter');
    return f === 'review' || f === 'failed' || f === 'follow' ? f : 'all';
  });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<{ url: string; entry: AttendanceLogEntry } | null>(null);
  const [reviewing, setReviewing] = useState<AttendanceLogEntry | null>(null);
  const [hrdView, setHrdView] = useState<{ userId: string; tab: 'profile' | 'face' | 'attendance' } | null>(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => {
    attendance
      .log(orgId, date)
      .then((r) => {
        setRecords(r.records);
        setFailures(r.failures ?? []);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [orgId, date]);
  useEffect(() => {
    setRecords(null);
    reload();
  }, [reload]);

  async function settle(entry: AttendanceLogEntry, approve: boolean) {
    setError('');
    try {
      await attendance.review(orgId, entry.id, approve);
      setReviewing(null);
      reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const toReview = (r: AttendanceLogEntry) => r.faceStatus === 'review';
  const shown = (records ?? []).filter(
    (r) => (filter === 'all' || toReview(r)) && (!q.trim() || (r.displayName + ' ' + r.department).toLowerCase().includes(q.trim().toLowerCase())),
  );
  const nReview = (records ?? []).filter(toReview).length;
  const failedShown = failures.filter((f) => !q.trim() || (f.displayName + ' ' + f.department).toLowerCase().includes(q.trim().toLowerCase()));
  const follow = records ? followUps(records, failures, date < todayDate()) : [];
  const followShown = follow.filter((f) => !q.trim() || (f.displayName + ' ' + f.department).toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <>
      <div className="report-tools">
        <DayPicker label="วันที่" value={date} max={todayDate()} onChange={setDate} />
        <label className="search">
          <Search size={18} aria-hidden />
          <input type="search" placeholder="ค้นหาชื่อหรือแผนก" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาพนักงาน" />
        </label>
        <div className="seg" role="tablist" aria-label="ตัวกรอง">
          <button role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
            ทั้งหมด {records ? records.length : ''}
          </button>
          <button role="tab" aria-selected={filter === 'review'} className={filter === 'review' ? 'active' : ''} onClick={() => setFilter('review')}>
            รอตรวจ {nReview || ''}
          </button>
          <button role="tab" aria-selected={filter === 'failed'} className={filter === 'failed' ? 'active' : ''} onClick={() => setFilter('failed')}>
            สแกนไม่ผ่าน {failures.length || ''}
          </button>
          <button role="tab" aria-selected={filter === 'follow'} className={(filter === 'follow' ? 'active' : '') + (follow.length ? ' doing' : '')} onClick={() => setFilter('follow')}>
            ต้องตาม {follow.length || ''}
          </button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {filter === 'follow' ? (
        !records ? (
          <p className="muted">กำลังโหลด…</p>
        ) : followShown.length === 0 ? (
          <div className="empty-state card">
            <CalendarX size={34} aria-hidden />
            <p>{date < todayDate() ? 'วันนี้ไม่มีใครต้องตามแก้เวลา' : 'ตอนนี้ยังไม่มีใครต้องตาม (คนที่ไม่ได้สแกนออกจะขึ้นเมื่อพ้นวัน)'}</p>
          </div>
        ) : (
          <div className="table-wrap card">
            <p className="muted small scan-fail-intro">
              คนที่เวลาของวันนี้ยังไม่ครบ: สแกนไม่ผ่านแล้วยังไม่มีเวลา หรือเข้างานแล้วไม่ได้สแกนออก กดชื่อเพื่อดูประวัติและเพิ่มเวลาให้ (ถามเวลาจริงจากพนักงานก่อน)
            </p>
            <table className="att-table att-log att-follow">
              <thead>
                <tr>
                  <th>เวลา</th>
                  <th>ชื่อ</th>
                  <th>ต้องตาม</th>
                </tr>
              </thead>
              <tbody>
                {followShown.map((f) => (
                  <tr key={f.userId + f.issue}>
                    <td className="att-time">{formatTime(f.at)}</td>
                    <td>
                      <button
                        type="button"
                        className="att-person link-like"
                        onClick={() => setHrdView({ userId: f.userId, tab: 'attendance' })}
                        title={`กดเพื่อดูประวัติและเพิ่มเวลาให้ ${f.displayName}`}
                      >
                        <Avatar name={f.displayName} userId={f.userId} size="sm" />
                        <span>
                          <strong>{f.displayName}</strong>
                          {f.department && <span className="muted small"> · {f.department}</span>}
                        </span>
                      </button>
                    </td>
                    <td>
                      <span className={'sbadge ' + (f.issue === 'no_out' ? 'wait' : 'off')}>{followUpLabel[f.issue]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : filter === 'failed' ? (
        failedShown.length === 0 ? (
          <div className="empty-state card">
            <CalendarX size={34} aria-hidden />
            <p>วันนี้ไม่มีการสแกนใบหน้าที่ไม่ผ่าน</p>
          </div>
        ) : (
          <div className="table-wrap card">
            <p className="muted small scan-fail-intro">สแกนใบหน้าแล้วระบบไม่ลงเวลาให้ (ไม่ผ่าน ปิดไปก่อน หรือหมดเวลา) ใช้ตรวจสอบเวลาจริงตอนมีคำขอแก้เวลา</p>
            <table className="att-table att-log">
              <thead>
                <tr>
                  <th>เวลา</th>
                  <th>ชื่อ · เหตุผล</th>
                  <th>รายการ</th>
                </tr>
              </thead>
              <tbody>
                {failedShown.map((f, i) => (
                  <tr key={i}>
                    <td className="att-time">{formatTime(f.at)}</td>
                    <td>
                      <button
                        type="button"
                        className="att-person link-like"
                        onClick={() => setHrdView({ userId: f.userId, tab: 'attendance' })}
                        title={`กดเพื่อดูประวัติลงเวลาของ ${f.displayName}`}
                      >
                        <Avatar name={f.displayName} userId={f.userId} size="sm" />
                        <span>
                          <strong>{f.displayName}</strong>
                          {f.department && <span className="muted small"> · {f.department}</span>}
                        </span>
                      </button>
                      <p className="small scan-fail-reason">
                        {f.reason}
                        {f.score != null && <span className="muted"> · เหมือน {f.score}%</span>}
                      </p>
                    </td>
                    <td>
                      <span className="sbadge off">{f.kind === 'in' ? 'สแกนเข้า' : 'สแกนออก'}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : records && shown.length === 0 ? (
        <div className="empty-state card">
          <CalendarX size={34} aria-hidden />
          <p>{records.length === 0 ? 'วันนี้ยังไม่มีใครลงเวลา' : 'ไม่พบรายการที่ค้นหา'}</p>
        </div>
      ) : (
        <div className="table-wrap card">
          <table className="att-table att-log">
            <thead>
              <tr>
                <th>เวลา</th>
                <th>ชื่อ</th>
                <th>รายการ</th>
                <th>รูป</th>
                <th>หมายเหตุ</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td className="att-time">{formatTime(r.at)}</td>
                  <td>
                    <button
                      type="button"
                      className="att-person link-like"
                      onClick={() => setHrdView({ userId: r.userId, tab: 'face' })}
                      title={`กดเพื่อดูโปรไฟล์และรูปสแกนของ ${r.displayName}`}
                    >
                      <Avatar name={r.displayName} userId={r.userId} size="sm" />
                      <span>
                        <strong>{r.displayName}</strong>
                        {r.department && <span className="muted small"> · {r.department}</span>}
                      </span>
                    </button>
                  </td>
                  <td>
                    <span className={'sbadge ' + (r.kind === 'in' ? 'ok' : 'info')}>{r.kind === 'in' ? 'เข้างาน' : 'ออกงาน'}</span>
                  </td>
                  <td>
                    <PhotoThumb orgId={orgId} entry={r} onOpen={(url) => setOpen({ url, entry: r })} />
                  </td>
                  <td className="small">
                    {r.faceStatus && (
                      <span className={'sbadge ' + faceBadge[r.faceStatus][0]}>
                        {faceBadge[r.faceStatus][1]}
                        {r.faceScore != null && ` ${r.faceScore}%`}
                      </span>
                    )}
                    {r.faceNote && <span className="muted"> {r.faceNote}</span>}
                    {r.faceStatus === 'review' && (
                      <button className="btn small" onClick={() => setReviewing(r)}>
                        ตรวจ
                      </button>
                    )}
                    {r.photoSkipReason && <span className="late-note">ไม่มีรูป: {r.photoSkipReason}</span>}
                    {r.outsideType && (
                      <span className="outside-note">
                        <span className="sbadge wait">นอกพื้นที่</span> {r.outsideLabel}: {r.outsideReason}
                        {r.outsideDistance != null && <span className="muted"> (ห่าง {(r.outsideDistance / 1000).toFixed(r.outsideDistance < 10000 ? 1 : 0)} กม.)</span>}
                      </span>
                    )}
                    {r.backoffice && (
                      <span className={'sbadge ' + boLabel[r.backoffice][0]} title={r.backofficeError || undefined}>
                        {boLabel[r.backoffice][1]}
                      </span>
                    )}
                    {r.corrected && <span className="muted"> แก้เวลาผ่านอนุมัติ</span>}
                    {r.lat != null && r.lng != null && (
                      <a className="att-map-link" href={`https://www.google.com/maps?q=${r.lat},${r.lng}`} target="_blank" rel="noreferrer noopener">
                        <MapPin size={13} aria-hidden /> ตำแหน่ง
                      </a>
                    )}
                  </td>
                </tr>
              ))}
              {!records && (
                <tr>
                  <td colSpan={5} className="muted">
                    กำลังโหลด…
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {reviewing && (
        <div className="dialog-backdrop" onClick={() => setReviewing(null)}>
          <div className="dialog card" role="dialog" aria-label="ตรวจการลงเวลา" onClick={(e) => e.stopPropagation()}>
            <h2>
              {reviewing.displayName} · {reviewing.kind === 'in' ? 'เข้างาน' : 'ออกงาน'} {formatTime(reviewing.at)} น.
            </h2>
            <p className="muted small">
              เหตุผลที่ส่งตรวจ: {reviewing.faceNote || '—'}
              {reviewing.faceScore != null && ` · ความเหมือน ${reviewing.faceScore}%`}
            </p>
            <div className="face-compare">
              <figure>
                <LoadedImg key={'reg' + reviewing.userId} load={() => attendance.registeredFace(orgId, reviewing.userId)} alt="ใบหน้าที่ลงทะเบียน" />
                <figcaption>ใบหน้าที่ลงทะเบียน</figcaption>
              </figure>
              <figure>
                {reviewing.photo === 'ok' ? (
                  <LoadedImg key={'rec' + reviewing.id} load={() => attendance.photoUrl(orgId, reviewing.id)} alt="รูปตอนลงเวลา" />
                ) : (
                  <span className="att-nophoto">ไม่มีรูป</span>
                )}
                <figcaption>รูปตอนลงเวลา</figcaption>
              </figure>
            </div>
            <p className="muted small">"ไม่ใช่คนนี้" = รายการนี้ไม่นับเป็นการลงเวลา</p>
            <div className="actions">
              <button className="btn" onClick={() => void settle(reviewing, false)}>
                ไม่ใช่คนนี้
              </button>
              <button className="btn primary" onClick={() => void settle(reviewing, true)}>
                ถูกต้อง
              </button>
            </div>
          </div>
        </div>
      )}
      {open && (
        <div className="dialog-backdrop" onClick={() => setOpen(null)}>
          <figure className="dialog card att-photo-view" onClick={(e) => e.stopPropagation()}>
            <img src={open.url} alt={`รูปลงเวลาของ ${open.entry.displayName}`} />
            <figcaption>
              <strong>{open.entry.displayName}</strong> · {open.entry.kind === 'in' ? 'เข้างาน' : 'ออกงาน'} {formatTime(open.entry.at)} น.
            </figcaption>
            <div className="actions">
              <button className="btn ghost" onClick={() => { const uid = open.entry.userId; setOpen(null); setHrdView({ userId: uid, tab: 'profile' }); }}>
                ดูโปรไฟล์
              </button>
              <button className="btn" onClick={() => setOpen(null)}>
                ปิด
              </button>
            </div>
          </figure>
        </div>
      )}
      {hrdView && (
        <HrdPersonModal
          orgId={orgId}
          userId={hrdView.userId}
          initialTab={hrdView.tab}
          onClose={() => setHrdView(null)}
          onChanged={reload}
        />
      )}
    </>
  );
}

/** Clocking in or out away from work: pick why, then say it in your own words. */
function OutsideDialog({ kind, distanceM, onClose, onDone }: { kind: 'in' | 'out'; distanceM?: number; onClose: () => void; onDone: (why: OutsideReason) => void }) {
  const label = kind === 'in' ? 'เข้างาน' : 'ออกงาน';
  const [type, setType] = useState('');
  const [reason, setReason] = useState('');
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form
        className="dialog card form"
        role="dialog"
        aria-modal="true"
        aria-label={`ลงเวลา${label}นอกพื้นที่`}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (type && reason.trim()) onDone({ outsideType: type, outsideReason: reason.trim() });
        }}
      >
        <h2>ลงเวลา{label}นอกพื้นที่</h2>
        <p className="muted small">
          คุณอยู่นอกพื้นที่ลงเวลา{distanceM != null && ` (ห่างประมาณ ${distanceM >= 1000 ? (distanceM / 1000).toFixed(1) + ' กม.' : Math.round(distanceM) + ' ม.'})`} กรุณาเลือกเหตุผลและระบุรายละเอียด HRD จะเห็นข้อมูลนี้
        </p>
        <fieldset className="outside-types">
          <legend>{label}นอกพื้นที่เพราะ</legend>
          {OUTSIDE_TYPES.map(([k, label]) => (
            <label key={k} className="check">
              <input type="radio" name="outside-type" checked={type === k} onChange={() => setType(k)} required />
              {label}
            </label>
          ))}
        </fieldset>
        <label>
          รายละเอียด
          <textarea required rows={3} maxLength={300} value={reason} placeholder={kind === 'in' ? 'เช่น ประชุมที่ สสจ. ตั้งแต่ 8.30 น.' : 'เช่น ประชุมที่ สสจ. เสร็จ 16.15 น.'} onChange={(e) => setReason(e.target.value)} />
        </label>
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={!type || !reason.trim()}>
            ลงเวลา{label}
          </button>
        </div>
      </form>
    </div>
  );
}
