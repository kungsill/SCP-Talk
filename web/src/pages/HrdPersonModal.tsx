import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlarmClock,
  Building2,
  CalendarCheck,
  Check,
  Clock,
  IdCard,
  ImageOff,
  KeyRound,
  LogIn,
  LogOut,
  Mail,
  MapPin,
  MessageCircle,
  Pencil,
  Phone,
  RotateCcw,
  ScanFace,
  ShieldCheck,
  Umbrella,
  UserRound,
  UserX,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router';
import {
  api,
  attendance,
  chat,
  errorMessage,
  type AttendanceLogEntry,
  type AttendanceSummary,
  type DayStatus,
  type FaceEnrollment,
  type FaceMe,
  type Member,
} from '../lib/api';
import { dayTone, lateText, monthStats, scanFailNote, shownDays } from '../lib/attview';
import { deptTree } from '../lib/orgview';
import { useSession } from '../lib/session';
import { formatDate, formatTime } from '../lib/time';
import { boLabel } from './AttendanceSettings';
import { Avatar } from './Avatar';
import { MonthPicker } from './ThaiDate';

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
const roleLabel: Record<string, string> = { owner: 'เจ้าขององค์กร (ผอ.)', admin: 'ผู้ดูแล / HRD', member: 'บุคลากร' };

const faceBadge: Record<string, [string, string]> = {
  pass: ['ok', 'สแกนผ่าน'],
  review: ['wait', 'รอ HRD ตรวจ'],
  approved: ['ok', 'HRD ยืนยันแล้ว'],
  rejected: ['off', 'HRD ปฏิเสธ'],
};

type DrawerTab = 'profile' | 'face' | 'attendance';

/** The time of the day's face scan that did not pass: the best guess of the real clock-in/out. */
function failedScan(d: DayStatus, kind: 'in' | 'out'): string | null {
  return d.scanFailedKind === kind && d.scanFailedAt ? formatTime(d.scanFailedAt) : null;
}

export function HrdPersonModal({
  orgId,
  userId,
  initialTab = 'profile',
  initialMonth,
  onClose,
  onChanged,
}: {
  orgId: string;
  userId: string;
  initialTab?: DrawerTab;
  initialMonth?: string;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { user: currentUser } = useSession();
  const navigate = useNavigate();
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const [month, setMonth] = useState(initialMonth || thisMonth());
  const [member, setMember] = useState<Member | null>(null);
  const [depts, setDepts] = useState<{ id: string; name: string; parentId: string | null; memberCount: number }[]>([]);
  const [days, setDays] = useState<DayStatus[]>([]);
  const [summaryFallback, setSummaryFallback] = useState<AttendanceSummary | null>(null);
  const [records, setRecords] = useState<AttendanceLogEntry[]>([]);
  const [face, setFace] = useState<FaceMe | null>(null);
  const [enrollment, setEnrollment] = useState<FaceEnrollment | null>(null);
  const [facePhotoUrl, setFacePhotoUrl] = useState('');
  const [zoomPhoto, setZoomPhoto] = useState<{ url: string; title: string } | null>(null);
  const [editingTime, setEditingTime] = useState<{ date: string; kind: 'in' | 'out'; time: string; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Editable profile fields
  const [editName, setEditName] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editDept, setEditDept] = useState('');
  const [editBo, setEditBo] = useState('');
  const [editRole, setEditRole] = useState('member');

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const [mList, dList, enrolls] = await Promise.all([
        api.members(orgId),
        api.departments(orgId).catch(() => []),
        attendance.faceEnrollments(orgId).catch(() => []),
      ]);
      const found = mList.find((m) => m.userId === userId) ?? null;
      setMember(found);
      if (found) {
        setEditName(found.displayName);
        setEditTitle(found.title ?? '');
        setEditDept(found.departmentId ?? '');
        setEditBo(found.backofficeId ?? '');
        setEditRole(found.role ?? 'member');
      }
      setDepts(dList);

      const enr = enrolls.find((e) => e.userId === userId) ?? null;
      setEnrollment(enr);

      const detail = await attendance.userDetail(orgId, userId, month).catch(() => null);
      if (detail) {
        setDays(detail.days);
        setRecords(detail.records);
        setFace(detail.face);
        setSummaryFallback(null);
      } else {
        setFace({
          status: enr ? enr.status : 'none',
          activeSince: enr?.status === 'active' ? (enr.decidedAt ?? enr.createdAt) : null,
          pendingSince: enr?.status === 'pending' ? enr.createdAt : null,
          ready: true,
          faceRequired: true,
          faceThreshold: 80,
        });
        const todayStr = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
        const [rep, todayLog] = await Promise.all([
          attendance.report(orgId, month).catch(() => null),
          attendance.log(orgId, todayStr).catch(() => null),
        ]);
        setSummaryFallback(rep?.people.find((p) => p.userId === userId) ?? null);
        setRecords((todayLog?.records ?? []).filter((r) => r.userId === userId));
      }

      if (enr) {
        attendance
          .enrollmentPhoto(orgId, enr.id)
          .then(setFacePhotoUrl)
          .catch(() => setFacePhotoUrl(''));
      } else {
        attendance
          .registeredFace(orgId, userId)
          .then(setFacePhotoUrl)
          .catch(() => setFacePhotoUrl(''));
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [orgId, userId, month]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const tree = deptTree(depts);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    if (!member) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api.updateMember(orgId, userId, {
        displayName: editName.trim(),
        title: editTitle.trim(),
        departmentId: editDept,
        backofficeId: editBo.trim(),
        ...(editRole !== member.role ? { role: editRole } : {}),
      });
      setNotice('บันทึกข้อมูลโปรไฟล์เรียบร้อยแล้ว');
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function resetPassword() {
    if (!member) return;
    if (!window.confirm(`รีเซ็ตรหัสผ่านของ ${member.displayName} กลับเป็นรหัสผ่านเริ่มต้น (Scp.10999)?`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api.resetStaffPassword(orgId, userId);
      setNotice(`รีเซ็ตรหัสผ่านของ ${member.displayName} เรียบร้อยแล้ว`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function decideEnrollment(approve: boolean) {
    if (!enrollment) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await attendance.decideFace(orgId, enrollment.id, approve);
      setNotice(approve ? 'อนุมัติใบหน้าสำหรับสแกนลงเวลาแล้ว' : 'ปฏิเสธคำขอลงทะเบียนใบหน้าแล้ว');
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function resetFace() {
    if (!window.confirm(`ล้างข้อมูลใบหน้าของ ${member?.displayName ?? 'บุคลากรนี้'} เพื่อให้สแกนลงทะเบียนใบหน้าใหม่หรือไม่?`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await attendance.resetUserFace(orgId, userId).catch(async () => {
        if (enrollment?.status === 'pending') await attendance.decideFace(orgId, enrollment.id, false);
        else throw new Error('กรุณารันคำสั่ง restart.ps1 (Run as Administrator) 1 ครั้งเพื่อเปิดใช้ปุ่มล้างใบหน้าที่อนุมัติแล้ว');
      });
      setFacePhotoUrl('');
      setNotice('ล้างข้อมูลใบหน้าแล้ว บุคลากรสามารถกดสแกนลงทะเบียนใบหน้าใหม่ได้ทันที');
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function reviewClockRecord(rec: AttendanceLogEntry, approve: boolean) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await attendance.review(orgId, rec.id, approve);
      setNotice(approve ? 'ยืนยันรูปสแกนลงเวลาเรียบร้อยแล้ว' : 'ปฏิเสธรูปสแกนลงเวลาแล้ว');
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveManualTime(e: FormEvent) {
    e.preventDefault();
    if (!editingTime) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await attendance.setUserRecord(orgId, userId, editingTime);
      setEditingTime(null);
      setNotice('ปรับเวลาลงเวลาเรียบร้อยแล้ว');
      await loadAll();
      onChanged?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function openDirectChat() {
    try {
      const c = await chat.openDirect(userId);
      onClose();
      navigate(`/chats/${c.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const rawStats = monthStats(days);
  const stats = summaryFallback
    ? {
        worked: summaryFallback.present,
        late: summaryFallback.late,
        lateMinutes: summaryFallback.lateMinutes,
        absent: summaryFallback.absent,
        leave: summaryFallback.leave,
      }
    : rawStats;
  const rows = shownDays(days);
  const reviewCount = records.filter((r) => r.faceStatus === 'review').length;

  return (
    <div className="dialog-backdrop hrd-backdrop" onClick={onClose}>
      <div className="dialog card hrd-person-modal" role="dialog" aria-label={member?.displayName ?? 'ข้อมูลบุคลากร'} onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <header className="hrd-modal-head">
          <Avatar name={member?.displayName ?? '?'} userId={userId} fileId={member?.avatarFileId} />
          <div className="grow">
            <div className="hrd-name-row">
              <h2>{member?.displayName ?? 'กำลังโหลด…'}</h2>
              {member && <span className="sbadge brand">{roleLabel[member.role] ?? member.role}</span>}
              {face?.status === 'active' && <span className="sbadge ok">สแกนหน้าพร้อม</span>}
              {face?.status === 'pending' && <span className="sbadge wait">รออนุมัติใบหน้า</span>}
            </div>
            <p className="muted small">
              {[member?.title, member?.departmentName || 'ยังไม่ระบุหน่วยงาน', member?.backofficeId ? `BACKoffice #${member.backofficeId}` : 'ยังไม่มี BACKoffice ID']
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          {userId !== currentUser?.id && (
            <button type="button" className="btn small" onClick={() => void openDirectChat()} title="ส่งข้อความแชต">
              <MessageCircle size={16} aria-hidden /> แชต
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="ปิด" onClick={onClose}>
            <X size={20} aria-hidden />
          </button>
        </header>

        {/* Sub-navigation Tabs */}
        <div className="seg hrd-modal-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'profile'} className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>
            <UserRound size={16} aria-hidden /> ข้อมูลโปรไฟล์ & แก้ไขสิทธิ์
          </button>
          <button role="tab" aria-selected={tab === 'face'} className={tab === 'face' ? 'active' : ''} onClick={() => setTab('face')}>
            <ScanFace size={16} aria-hidden /> ใบหน้า & รูปสแกน
            {(face?.status === 'pending' || reviewCount > 0) && (
              <span className="nav-badge tone-warn" style={{ marginLeft: 4 }}>
                {face?.status === 'pending' ? 'รออนุมัติ' : `${reviewCount} รอตรวจ`}
              </span>
            )}
          </button>
          <button role="tab" aria-selected={tab === 'attendance'} className={tab === 'attendance' ? 'active' : ''} onClick={() => setTab('attendance')}>
            <Clock size={16} aria-hidden /> ตารางลงเวลา & ปรับเวลา
          </button>
        </div>

        {notice && (
          <p className="notice org-notice" role="status">
            <span className="grow">{notice}</span>
            <button type="button" className="icon-btn" onClick={() => setNotice('')}>
              <X size={15} />
            </button>
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {/* TAB 1: PROFILE & EDIT */}
        {tab === 'profile' && member && (
          <form className="form hrd-tab-body" onSubmit={saveProfile}>
            <div className="hrd-info-strip">
              <div>
                <Mail size={15} aria-hidden /> <span>ชื่อผู้ใช้ / รหัสเข้าใช้งาน:</span> <strong>{member.email}</strong>
              </div>
              {member.phone && (
                <div>
                  <Phone size={15} aria-hidden /> <span>โทรศัพท์:</span>{' '}
                  <a href={`tel:${member.phone}`}>
                    <strong>{member.phone}</strong>
                  </a>
                </div>
              )}
              <div>
                <IdCard size={15} aria-hidden /> <span>สแกนใบหน้า:</span>{' '}
                <strong>{face?.status === 'active' ? 'ลงทะเบียนแล้ว' : face?.status === 'pending' ? 'รอ HRD อนุมัติ' : 'ยังไม่ลงทะเบียน'}</strong>
                <button type="button" className="btn ghost small" onClick={() => setTab('face')}>
                  เปิดดูรูปใบหน้า →
                </button>
              </div>
            </div>

            <div className="grid2">
              <label>
                ชื่อ-นามสกุล
                <input required maxLength={80} value={editName} onChange={(e) => setEditName(e.target.value)} />
              </label>
              <label>
                ตำแหน่ง
                <input maxLength={100} value={editTitle} placeholder="เช่น พยาบาลวิชาชีพชำนาญการ" onChange={(e) => setEditTitle(e.target.value)} />
              </label>
            </div>

            <div className="grid2">
              <label>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <Building2 size={15} /> หน่วยงาน / แผนก
                </span>
                <select value={editDept} onChange={(e) => setEditDept(e.target.value)}>
                  <option value="">— ยังไม่ระบุหน่วยงาน —</option>
                  {tree.map((d) => (
                    <option key={d.id} value={d.id}>
                      {'\u00A0\u00A0'.repeat(d.depth) + d.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                BACKoffice ID (เลขเครื่องสแกนนิ้ว)
                <input
                  inputMode="numeric"
                  maxLength={10}
                  value={editBo}
                  placeholder="เช่น 305"
                  onChange={(e) => setEditBo(e.target.value.replace(/\D/g, ''))}
                />
              </label>
            </div>

            <label>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <ShieldCheck size={15} /> สิทธิ์ในระบบ
              </span>
              <select value={editRole} onChange={(e) => setEditRole(e.target.value)}>
                <option value="member">สมาชิกทั่วไป (บุคลากร)</option>
                <option value="admin">ผู้ดูแล / HRD (จัดการบุคลากร ลงเวลา ประกาศ อนุมัติ)</option>
                <option value="owner">ผู้บริหารสูงสุด / ผอ. (เจ้าขององค์กร)</option>
              </select>
            </label>

            <div className="hrd-profile-actions">
              {member.managed && userId !== currentUser?.id && (
                <button type="button" className="btn" disabled={busy} onClick={() => void resetPassword()}>
                  <KeyRound size={16} aria-hidden /> รีเซ็ตรหัสผ่านเป็นค่าเริ่มต้น
                </button>
              )}
              <button type="button" className="btn" onClick={() => setTab('attendance')}>
                <Clock size={16} aria-hidden /> ดูประวัติลงเวลา
              </button>
              <span className="grow" />
              <button type="submit" className="btn primary" disabled={busy}>
                <Check size={16} aria-hidden /> บันทึกการเปลี่ยนแปลง
              </button>
            </div>
          </form>
        )}

        {/* TAB 2: FACE ENROLLMENT & SCAN PHOTOS */}
        {tab === 'face' && (
          <div className="hrd-tab-body">
            <section className="card hrd-face-box">
              <div className="hrd-face-preview">
                {facePhotoUrl ? (
                  <button
                    type="button"
                    className="hrd-face-img-btn"
                    onClick={() => setZoomPhoto({ url: facePhotoUrl, title: `ใบหน้าลงทะเบียนของ ${member?.displayName ?? ''}` })}
                    title="กดเพื่อขยายดูรูปใบหน้า"
                  >
                    <img src={facePhotoUrl} alt={`ใบหน้าของ ${member?.displayName ?? ''}`} />
                  </button>
                ) : (
                  <div className="hrd-face-empty">
                    <ScanFace size={42} aria-hidden />
                    <span>ยังไม่มีรูปใบหน้า</span>
                  </div>
                )}
              </div>
              <div className="grow hrd-face-meta">
                <h3>ใบหน้าต้นฉบับสำหรับสแกนลงเวลา</h3>
                <p className="muted small">
                  {face?.status === 'active' && `✅ อนุมัติและใช้งานอยู่ (ตั้งแต่ ${formatDate(face.activeSince ?? 0)})`}
                  {face?.status === 'pending' && `⏳ ส่งคำขอลงทะเบียนไว้เมื่อ ${formatDate(face.pendingSince ?? 0)} รอ HRD ตรวจสอบ`}
                  {(!face || face.status === 'none') && 'บุคลากรนี้ยังไม่ได้สแกนใบหน้าลงทะเบียนในระบบ'}
                </p>
                <div className="actions wrap" style={{ justifyContent: 'flex-start', marginTop: '0.6rem' }}>
                  {enrollment?.status === 'pending' && (
                    <>
                      <button type="button" className="btn primary small" disabled={busy} onClick={() => void decideEnrollment(true)}>
                        <Check size={15} aria-hidden /> อนุมัติใบหน้านี้
                      </button>
                      <button type="button" className="btn danger small" disabled={busy} onClick={() => void decideEnrollment(false)}>
                        <X size={15} aria-hidden /> ไม่อนุมัติ (ให้สแกนใหม่)
                      </button>
                    </>
                  )}
                  {(face?.status === 'active' || face?.status === 'pending' || enrollment) && (
                    <button type="button" className="btn small" disabled={busy} onClick={() => void resetFace()}>
                      <RotateCcw size={15} aria-hidden /> ล้างข้อมูลใบหน้า (ให้เจ้าตัวสแกนลงทะเบียนใหม่)
                    </button>
                  )}
                </div>
              </div>
            </section>

            <div className="page-head" style={{ marginTop: '0.5rem' }}>
              <h3>ประวัติรูปถ่ายสแกนลงเวลา ({records.length} รายการในเดือนนี้)</h3>
              <MonthPicker label="เดือน" value={month} max={thisMonth()} onChange={setMonth} />
            </div>

            {records.length === 0 ? (
              <div className="empty-state card">
                <ScanFace size={32} aria-hidden />
                <p>ยังไม่มีประวัติการสแกนลงเวลาในเดือนที่เลือก</p>
              </div>
            ) : (
              <div className="hrd-scan-grid">
                {records.map((r) => (
                  <article key={r.id} className={'card hrd-scan-card' + (r.faceStatus === 'review' ? ' needs-review' : '')}>
                    <div className="hrd-scan-thumb">
                      <RecordPhoto
                        orgId={orgId}
                        entry={r}
                        onZoom={(url) =>
                          setZoomPhoto({
                            url,
                            title: `${member?.displayName ?? ''} · ${r.kind === 'in' ? 'เข้างาน' : 'ออกงาน'} ${formatDate(r.at)} ${formatTime(r.at)} น.`,
                          })
                        }
                      />
                    </div>
                    <div className="hrd-scan-info">
                      <div className="hrd-scan-top">
                        <span className={'sbadge ' + (r.kind === 'in' ? 'ok' : 'info')}>{r.kind === 'in' ? 'เข้างาน' : 'ออกงาน'}</span>
                        <strong>{formatTime(r.at)} น.</strong>
                        <span className="muted small">{formatDate(r.at)}</span>
                      </div>
                      <div className="hrd-scan-badges">
                        {r.faceStatus && faceBadge[r.faceStatus] && (
                          <span className={'sbadge ' + faceBadge[r.faceStatus][0]}>
                            {faceBadge[r.faceStatus][1]}
                            {r.faceScore != null ? ` (${r.faceScore}%)` : ''}
                          </span>
                        )}
                        {r.backoffice && boLabel[r.backoffice] && (
                          <span className={'sbadge ' + boLabel[r.backoffice][0]}>{boLabel[r.backoffice][1]}</span>
                        )}
                        {r.outsideType && (
                          <span className="sbadge wait" title={r.outsideReason}>
                            นอกพื้นที่: {r.outsideLabel}
                          </span>
                        )}
                      </div>
                      {r.faceNote && <p className="muted small" style={{ margin: '0.2rem 0' }}>{r.faceNote}</p>}
                      {r.note && <p className="muted small" style={{ margin: '0.2rem 0' }}>หมายเหตุ: {r.note}</p>}
                      {r.lat != null && r.lng != null && (
                        <a className="att-map-link small" href={`https://www.google.com/maps?q=${r.lat},${r.lng}`} target="_blank" rel="noreferrer noopener">
                          <MapPin size={13} aria-hidden /> ดูพิกัดบนแผนที่
                        </a>
                      )}
                      {r.faceStatus === 'review' && (
                        <div className="actions" style={{ marginTop: '0.4rem', justifyContent: 'flex-start' }}>
                          <button type="button" className="btn primary small" disabled={busy} onClick={() => void reviewClockRecord(r, true)}>
                            <Check size={14} /> ยืนยันถูกต้อง
                          </button>
                          <button type="button" className="btn danger small" disabled={busy} onClick={() => void reviewClockRecord(r, false)}>
                            <X size={14} /> ปฏิเสธ
                          </button>
                        </div>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: MONTHLY ATTENDANCE & DIRECT HRD TIME ADJUSTMENT */}
        {tab === 'attendance' && (
          <div className="hrd-tab-body">
            <div className="page-head">
              <h3>สรุปการลงเวลารายเดือน</h3>
              <div className="actions">
                <MonthPicker label="เลือกเดือน" value={month} max={thisMonth()} onChange={setMonth} />
                <button
                  type="button"
                  className="btn primary small"
                  onClick={() =>
                    setEditingTime({
                      date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' }),
                      kind: 'in',
                      time: '08:00',
                      note: 'HRD บันทึก/ปรับเวลาให้',
                    })
                  }
                >
                  <Pencil size={15} aria-hidden /> เพิ่ม/ปรับเวลาลงเวลา
                </button>
              </div>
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

            {editingTime && (
              <form className="card form hrd-adjust-box" onSubmit={saveManualTime}>
                <h4>ปรับหรือบันทึกเวลาเข้า-ออกงานโดย HRD</h4>
                <div className="grid3">
                  <label>
                    วันที่
                    <input type="date" required value={editingTime.date} onChange={(e) => setEditingTime({ ...editingTime, date: e.target.value })} />
                  </label>
                  <label>
                    รายการ
                    <select value={editingTime.kind} onChange={(e) => setEditingTime({ ...editingTime, kind: e.target.value as 'in' | 'out' })}>
                      <option value="in">เข้างาน</option>
                      <option value="out">ออกงาน</option>
                    </select>
                  </label>
                  <label>
                    เวลา (HH:MM)
                    <input type="time" required value={editingTime.time} onChange={(e) => setEditingTime({ ...editingTime, time: e.target.value })} />
                  </label>
                </div>
                <label>
                  หมายเหตุ
                  <input
                    maxLength={200}
                    value={editingTime.note}
                    placeholder="เช่น ลืมลงเวลาออก / ปฏิบัติงานราชการ"
                    onChange={(e) => setEditingTime({ ...editingTime, note: e.target.value })}
                  />
                </label>
                <div className="actions">
                  <button type="button" className="btn ghost small" onClick={() => setEditingTime(null)}>
                    ยกเลิก
                  </button>
                  <button type="submit" className="btn primary small" disabled={busy}>
                    บันทึกเวลา
                  </button>
                </div>
              </form>
            )}

            <div className="table-wrap card">
              <table className="att-table">
                <thead>
                  <tr>
                    <th>วันที่</th>
                    <th>สถานะ</th>
                    <th>เข้า</th>
                    <th>ออก</th>
                    <th>ปรับเวลา</th>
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
                          {scanFailNote(d) && <span className="scan-fail-note small">{scanFailNote(d)}</span>}
                        </td>
                        <td className="att-time">{t(d.in)}</td>
                        <td className="att-time">{t(d.out)}</td>
                        <td className="att-fix">
                          <div className="actions" style={{ justifyContent: 'flex-end', gap: '0.25rem' }}>
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() =>
                                setEditingTime({
                                  date: d.date,
                                  kind: 'in',
                                  time: d.in ? formatTime(d.in) : (failedScan(d, 'in') ?? '08:00'),
                                  note: !d.in && failedScan(d, 'in') ? `สแกนใบหน้าเข้างานตอน ${failedScan(d, 'in')} น. แต่ระบบไม่ผ่าน HRD เพิ่มให้` : 'HRD ปรับเวลาเข้างาน',
                                })
                              }
                            >
                              <LogIn size={13} aria-hidden /> แก้เวลาเข้า
                            </button>
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() =>
                                setEditingTime({
                                  date: d.date,
                                  kind: 'out',
                                  time: d.out ? formatTime(d.out) : (failedScan(d, 'out') ?? '16:30'),
                                  note: !d.out && failedScan(d, 'out') ? `สแกนใบหน้าออกงานตอน ${failedScan(d, 'out')} น. แต่ระบบไม่ผ่าน HRD เพิ่มให้` : 'HRD ปรับเวลาออกงาน',
                                })
                              }
                            >
                              <LogOut size={13} aria-hidden /> แก้เวลาออก
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="muted">
                        ยังไม่มีข้อมูลในเดือนนี้
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {zoomPhoto && (
        <div className="dialog-backdrop" style={{ zIndex: 120 }} onClick={() => setZoomPhoto(null)}>
          <figure className="dialog card att-photo-view" onClick={(e) => e.stopPropagation()}>
            <img src={zoomPhoto.url} alt={zoomPhoto.title} />
            <figcaption>
              <strong>{zoomPhoto.title}</strong>
            </figcaption>
            <button type="button" className="btn" onClick={() => setZoomPhoto(null)}>
              ปิดหน้าต่างรูป
            </button>
          </figure>
        </div>
      )}
    </div>
  );
}

function RecordPhoto({ orgId, entry, onZoom }: { orgId: string; entry: AttendanceLogEntry; onZoom: (url: string) => void }) {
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

  if (entry.photo !== 'ok' || failed) {
    return (
      <div className="hrd-scan-nophoto" title={entry.photoSkipReason || 'ไม่มีรูปถ่าย'}>
        <ImageOff size={22} aria-hidden />
        <span className="muted small">{entry.source === 'hrd' ? 'HRD บันทึก' : 'ไม่มีรูป'}</span>
      </div>
    );
  }
  return url ? (
    <button type="button" className="hrd-scan-img-btn" onClick={() => onZoom(url)} title="กดเพื่อดูรูปขยาย">
      <img src={url} alt="" />
    </button>
  ) : (
    <div className="hrd-scan-nophoto">กำลังโหลด…</div>
  );
}
