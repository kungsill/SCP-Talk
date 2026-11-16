import { useEffect, useState } from 'react';
import { api, errorMessage, type Member, type Org } from '../lib/api';
import { useOrg } from './Layout';

const roleLabel: Record<string, string> = { owner: 'เจ้าของ', admin: 'ผู้ดูแล', member: 'สมาชิก' };

/** Organization overview: invite code for admins, and the member list. */
export function OrgPage() {
  const { org: current } = useOrg();
  const [org, setOrg] = useState<Org | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!current) return;
    setError('');
    Promise.all([api.org(current.id), api.members(current.id)])
      .then(([o, m]) => {
        setOrg(o);
        setMembers(m);
      })
      .catch((e) => setError(errorMessage(e)));
  }, [current]);

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      setError('คัดลอกไม่สำเร็จ');
    }
  }

  async function rotate() {
    if (!org || !window.confirm('สร้างรหัสเชิญใหม่? รหัสเดิมจะใช้ไม่ได้ทันที')) return;
    try {
      setOrg(await api.rotateInvite(org.id));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function resetPassword(m: Member) {
    if (!org || !window.confirm(`รีเซ็ตรหัสผ่านของ ${m.displayName} กลับเป็นรหัสผ่านเริ่มต้น? เขาจะถูกออกจากระบบทุกอุปกรณ์ และต้องตั้งรหัสใหม่ภายใน 14 วัน`)) return;
    setError('');
    try {
      await api.resetStaffPassword(org.id, m.userId);
      setNotice(`รีเซ็ตแล้ว: ${m.displayName} เข้าสู่ระบบด้วยเลขบัตรประชาชนและรหัสผ่านเริ่มต้นได้อีก 14 วัน`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const isAdmin = org?.myRole === 'owner' || org?.myRole === 'admin';
  if (!org) return error ? <p className="error">{error}</p> : <p className="muted">กำลังโหลด…</p>;
  const signUpLink = `${location.origin}/login?mode=register`;

  return (
    <>
      <div className="page-head">
        <h1>{org.name}</h1>
        <span className="chip">{roleLabel[org.myRole] ?? org.myRole}</span>
      </div>
      {org.inviteCode ? (
        <section className="card invite">
          <h2>ชวนเพื่อนร่วมงาน</h2>
          <p className="muted small">ส่งรหัสเชิญนี้ให้เพื่อนร่วมงาน ให้สมัครที่หน้าเว็บนี้หรือในแอป แล้วกรอกรหัสในช่อง "รหัสเชิญองค์กร"</p>
          <div className="invite-code" aria-label="รหัสเชิญ">
            {org.inviteCode}
          </div>
          <div className="actions wrap">
            <button className="btn primary" onClick={() => copy(org.inviteCode!, 'code')}>
              {copied === 'code' ? 'คัดลอกแล้ว' : 'คัดลอกรหัสเชิญ'}
            </button>
            <button className="btn" onClick={() => copy(`สมัคร SCP Talk ที่ ${signUpLink} แล้วใช้รหัสเชิญ ${org.inviteCode}`, 'msg')}>
              {copied === 'msg' ? 'คัดลอกแล้ว' : 'คัดลอกข้อความเชิญพร้อมลิงก์'}
            </button>
            <button className="btn ghost" onClick={rotate}>
              สร้างรหัสใหม่
            </button>
          </div>
        </section>
      ) : (
        <p className="notice">ขอรหัสเชิญจากผู้ดูแลองค์กรเพื่อชวนเพื่อนร่วมงาน</p>
      )}
      <section>
        <h2 className="section-title">สมาชิก ({members.length})</h2>
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        <ul className="people card">
          {members.map((m) => (
            <li key={m.userId}>
              <span className="avatar" aria-hidden>
                {m.displayName.slice(0, 1)}
              </span>
              <span className="grow">
                {m.displayName}
                <span className="muted small"> {[m.title || m.email, m.departmentName].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="chip small">{roleLabel[m.role] ?? m.role}</span>
              {isAdmin && m.managed && (
                <button className="btn ghost small" onClick={() => resetPassword(m)}>
                  รีเซ็ตรหัสผ่าน
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
