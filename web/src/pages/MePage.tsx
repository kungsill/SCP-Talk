import { ROLE_LABEL } from '../lib/tabs';
import { useSession } from '../lib/session';
import { useOrg } from './Layout';

function standalone(): boolean {
  const ios = (navigator as { standalone?: boolean }).standalone === true;
  return ios || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches);
}

/** ฉัน: profile, organization and role, switching organization, home-screen install, sign out. */
export function MePage() {
  const { user } = useSession();
  const { orgs, org, pick, signOut } = useOrg();
  return (
    <>
      <section className="card me-card">
        <span className="avatar" aria-hidden>
          {(user?.displayName ?? '?').slice(0, 1)}
        </span>
        <div>
          <div className="row-title">{user?.displayName}</div>
          <div className="muted small">{user?.email}</div>
        </div>
      </section>
      {org && (
        <section className="card">
          <h2>องค์กร</h2>
          <p>
            {org.name}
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
      {!standalone() && (
        <section className="card">
          <h2>เพิ่มลงหน้าจอโฮม</h2>
          <p className="muted small">เปิดจากไอคอนบนหน้าจอได้เหมือนแอป</p>
          <ul className="small">
            <li>iPhone / iPad: ใน Safari แตะปุ่มแชร์ (สี่เหลี่ยมมีลูกศรขึ้น) แล้วเลือก “เพิ่มไปยังหน้าจอโฮม”</li>
            <li>Android: ใน Chrome แตะเมนู ⋮ แล้วเลือก “ติดตั้งแอป” หรือ “เพิ่มลงในหน้าจอหลัก”</li>
          </ul>
        </section>
      )}
      <button className="btn danger" onClick={signOut}>
        ออกจากระบบ
      </button>
    </>
  );
}
