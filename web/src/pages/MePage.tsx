import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Building2, Camera, Check, Globe, KeyRound, LogOut, Monitor, Pencil, ShieldCheck, Smartphone, Trash2, X } from 'lucide-react';
import { changePassword, errorMessage, me, removeAvatar, setAvatar, updateProfile, type DeviceSession } from '../lib/api';
import { listTime } from '../lib/chatview';
import { passwordChecks, platformLabel } from '../lib/password';
import { ROLE_LABEL } from '../lib/tabs';
import { useSession } from '../lib/session';
import { Avatar } from './Avatar';
import { AvatarCrop } from './AvatarCrop';
import { PasswordInput, PasswordRules } from './PasswordInput';
import { TwoStep } from './TwoStep';
import { isAdmin } from '../lib/workbench';
import { useOrg } from './Layout';
import { Link } from 'react-router';

function standalone(): boolean {
  const ios = (navigator as { standalone?: boolean }).standalone === true;
  return ios || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches);
}

/** ฉัน: profile, organization, password, signed-in devices, home-screen install, sign out. */
export function MePage() {
  const { user } = useSession();
  const { orgs, org, pick, signOut } = useOrg();
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');

  const [cropping, setCropping] = useState<File | null>(null);

  function pickPhoto(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) return setPhotoError('กรุณาเลือกไฟล์รูปภาพ');
    if (file.size > 10 * 1024 * 1024) return setPhotoError('รูปใหญ่เกิน 10 MB');
    setPhotoError('');
    setCropping(file);
  }

  async function savePhoto(jpeg: Blob) {
    setCropping(null);
    setPhotoBusy(true);
    setPhotoError('');
    try {
      await setAvatar(jpeg);
      setNotice('เปลี่ยนรูปโปรไฟล์แล้ว');
    } catch (e) {
      setPhotoError(errorMessage(e));
    } finally {
      setPhotoBusy(false);
    }
  }

  return (
    <div className="me-page">
      <Link className="card notify-card" to="/notify"><strong>SCP Notify</strong><span className="muted small">การแจ้งเตือนจากเว็บไซต์ · จัดการเว็บไซต์ที่เชื่อมต่อ</span></Link>
      {cropping && <AvatarCrop file={cropping} onCancel={() => setCropping(null)} onDone={(b) => void savePhoto(b)} />}
      <section className="card me-card">
        <div className={'me-photo' + (photoBusy ? ' busy' : '')}>
          <Avatar name={user?.displayName ?? '?'} userId={user?.id} fileId={user?.avatarFileId} />
          <label className="photo-btn" title="เปลี่ยนรูปโปรไฟล์">
            <Camera size={16} aria-hidden />
            <input
              type="file"
              accept="image/*"
              aria-label="เปลี่ยนรูปโปรไฟล์"
              disabled={photoBusy}
              onChange={(e) => {
                pickPhoto(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
        </div>
        <div className="grow me-text">
          <h1>{user?.displayName}</h1>
          <div className="muted small">{[user?.title, user?.email].filter(Boolean).join(' · ')}</div>
          {user?.phone && <div className="muted small">โทร {user.phone}</div>}
          {photoBusy && <div className="muted small">กำลังอัปโหลดรูป…</div>}
          {photoError && (
            <div className="error small" role="alert">
              {photoError}
            </div>
          )}
          {user?.avatarFileId && !photoBusy && (
            <button
              className="link-btn small remove-photo"
              onClick={() =>
                window.confirm('ลบรูปโปรไฟล์? จะกลับไปแสดงเป็นตัวอักษรแรกของชื่อ') &&
                removeAvatar()
                  .then(() => setNotice('ลบรูปโปรไฟล์แล้ว'))
                  .catch((e) => setPhotoError(errorMessage(e)))
              }
            >
              <Trash2 size={13} aria-hidden /> ลบรูป
            </button>
          )}
        </div>
        {!editing && (
          <button className="btn ghost small" onClick={() => setEditing(true)}>
            <Pencil size={16} aria-hidden /> แก้ไขโปรไฟล์
          </button>
        )}
      </section>
      {editing && user && (
        <ProfileForm
          initial={{ displayName: user.displayName, title: user.title ?? '', phone: user.phone ?? '' }}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            setNotice('บันทึกโปรไฟล์แล้ว');
          }}
        />
      )}
      {notice && (
        <p className="notice org-notice" role="status">
          <Check size={18} aria-hidden />
          <span className="grow">{notice}</span>
          <button className="icon-btn" aria-label="ปิดข้อความ" onClick={() => setNotice('')}>
            <X size={16} aria-hidden />
          </button>
        </p>
      )}

      {org && (
        <section className="card me-section">
          <h2>
            <Building2 size={18} aria-hidden /> องค์กร
          </h2>
          <p>
            <strong>{org.name}</strong>
            <br />
            <span className="muted small">
              {org.memberCount} สมาชิก · บทบาท: <span>{ROLE_LABEL[org.myRole] ?? org.myRole}</span>
            </span>
          </p>
          {orgs.length > 1 && (
            <label>
              สลับองค์กร
              <select value={org.id} onChange={(e) => pick(e.target.value)}>
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </section>
      )}

      <PasswordSection onDone={() => setNotice('เปลี่ยนรหัสผ่านแล้ว อุปกรณ์อื่นที่เคยเข้าสู่ระบบไว้ต้องเข้าสู่ระบบใหม่')} />
      <Devices />

      {!standalone() && (
        <section className="card me-section">
          <h2>
            <Smartphone size={18} aria-hidden /> เพิ่มลงหน้าจอโฮม
          </h2>
          <p className="muted small">เปิดจากไอคอนบนหน้าจอได้เหมือนแอป</p>
          <ul className="small">
            <li>iPhone / iPad: ใน Safari แตะปุ่มแชร์ (สี่เหลี่ยมมีลูกศรขึ้น) แล้วเลือก “เพิ่มไปยังหน้าจอโฮม”</li>
            <li>Android: ใน Chrome แตะเมนู ⋮ แล้วเลือก “ติดตั้งแอป” หรือ “เพิ่มลงในหน้าจอหลัก”</li>
          </ul>
        </section>
      )}
      <button className="btn danger sign-out" onClick={signOut}>
        <LogOut size={17} aria-hidden /> ออกจากระบบ
      </button>
    </div>
  );
}

function ProfileForm({ initial, onClose, onSaved }: { initial: { displayName: string; title: string; phone: string }; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await updateProfile({ displayName: v.displayName.trim(), title: v.title.trim(), phone: v.phone.trim() });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return (
    <form className="card form me-section" onSubmit={save} aria-label="แก้ไขโปรไฟล์">
      <h2>
        <Pencil size={18} aria-hidden /> แก้ไขโปรไฟล์
      </h2>
      <label>
        ชื่อที่แสดง
        <input required maxLength={80} value={v.displayName} onChange={(e) => setV({ ...v, displayName: e.target.value })} />
      </label>
      <label>
        ตำแหน่ง
        <input maxLength={80} value={v.title} placeholder="เช่น พยาบาลวิชาชีพ" onChange={(e) => setV({ ...v, title: e.target.value })} />
      </label>
      <label>
        เบอร์โทรติดต่อ
        <input type="tel" maxLength={30} value={v.phone} placeholder="เช่น 081-234-5678 หรือเบอร์ภายใน" onChange={(e) => setV({ ...v, phone: e.target.value })} />
      </label>
      <p className="muted small">เพื่อนร่วมงานเห็นตำแหน่งและเบอร์นี้ในหน้ารายชื่อ และกดโทรหาคุณได้</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn ghost" onClick={onClose}>
          ยกเลิก
        </button>
        <button className="btn primary" disabled={busy}>
          บันทึกโปรไฟล์
        </button>
      </div>
    </form>
  );
}

function PasswordSection({ onDone }: { onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const checks = passwordChecks(next);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!checks.ok) return setError('รหัสผ่านใหม่ยังไม่ครบตามเงื่อนไข');
    if (next !== confirm) return setError('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน');
    if (next === current) return setError('รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม');
    setBusy(true);
    try {
      await changePassword(current, next);
      setCurrent('');
      setNext('');
      setConfirm('');
      setOpen(false);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card me-section">
      <div className="me-section-head">
        <h2>
          <KeyRound size={18} aria-hidden /> รหัสผ่าน
        </h2>
        {!open && (
          <button className="btn ghost small" onClick={() => setOpen(true)}>
            เปลี่ยนรหัสผ่าน
          </button>
        )}
      </div>
      {open && (
        <form className="form" onSubmit={save}>
          <label>
            รหัสผ่านปัจจุบัน
            <PasswordInput required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </label>
          <label>
            รหัสผ่านใหม่
            <PasswordInput required autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          </label>
          <PasswordRules pw={next} />
          <label>
            ยืนยันรหัสผ่านใหม่
            <PasswordInput required autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
              ยกเลิก
            </button>
            <button className="btn primary" disabled={busy}>
              บันทึกรหัสผ่านใหม่
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function Devices() {
  const { org } = useOrg();
  const { user } = useSession();
  const important = isAdmin(org?.myRole ?? '') || !!user?.superadmin;
  const [list, setList] = useState<DeviceSession[] | null>(null);
  const [mfa, setMfa] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    me.sessions()
      .then((l) => setList([...l].sort((a, b) => Number(b.current) - Number(a.current) || b.lastUsedAt - a.lastUsedAt)))
      .catch((e) => setError(errorMessage(e)));
    me.security()
      .then((s) => setMfa(s.mfaEnabled))
      .catch(() => undefined);
  }, []);
  useEffect(load, [load]);

  const icon = (p: string) => (p === 'android' || p === 'ios' ? <Smartphone size={20} aria-hidden /> : p === 'web' ? <Globe size={20} aria-hidden /> : <Monitor size={20} aria-hidden />);
  return (
    <section className="card me-section">
      <div className="me-section-head">
        <h2>
          <ShieldCheck size={18} aria-hidden /> อุปกรณ์ที่เข้าสู่ระบบ
        </h2>
        {mfa !== null && <span className={'sbadge ' + (mfa ? 'ok' : 'mute')}>{mfa ? 'ยืนยันตัวตน 2 ขั้นตอน: เปิด' : 'ยืนยันตัวตน 2 ขั้นตอน: ปิด'}</span>}
      </div>
      <p className="muted small">ถ้าเห็นอุปกรณ์ที่ไม่ใช่ของคุณ กด "ตัดการเข้าใช้" แล้วเปลี่ยนรหัสผ่าน</p>
      {mfa !== null && <TwoStep enabled={mfa} important={important} onChange={load} />}
      {error && <p className="error">{error}</p>}
      <ul className="device-list">
        {list?.map((d) => (
          <li key={d.id} className={d.current ? 'current' : ''}>
            <span className="device-icon">{icon(d.platform)}</span>
            <span className="grow device-text">
              <strong>
                {d.deviceName || platformLabel(d.platform)}
                {d.current && <span className="sbadge ok">เครื่องนี้</span>}
              </strong>
              <span className="muted small">
                {platformLabel(d.platform)} · ใช้ล่าสุด {listTime(d.lastUsedAt)}
                {d.ip && ` · ${d.ip}`}
              </span>
            </span>
            {!d.current && (
              <button
                className="btn ghost small danger-text"
                onClick={() =>
                  window.confirm(`ตัดการเข้าใช้ของ ${d.deviceName || platformLabel(d.platform)}? เครื่องนั้นต้องเข้าสู่ระบบใหม่`) &&
                  me
                    .revokeSession(d.id)
                    .then(load)
                    .catch((e) => setError(errorMessage(e)))
                }
              >
                ตัดการเข้าใช้
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
