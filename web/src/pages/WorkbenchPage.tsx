import { Link } from 'react-router';
import { useSession } from '../lib/session';
import { isAdmin, workbenchItems } from '../lib/workbench';
import { useApprovalsEnabled } from '../lib/features';
import { useOrg } from './Layout';

/** พื้นที่ทำงาน: the same colored tiles as the Android app; admin tiles for admins only. */
export function WorkbenchPage() {
  const { org } = useOrg();
  const { user } = useSession();
  const approvals = useApprovalsEnabled();
  const items = workbenchItems(isAdmin(org?.myRole ?? ''), !!user?.superadmin).filter((i) => approvals || i.path !== '/approvals');
  const sections = [...new Set(items.map((i) => i.section))];
  return (
    <>
      <h1>พื้นที่ทำงาน</h1>
      {sections.map((s) => (
        <section key={s} className="card workbench">
          <h2>{s}</h2>
          <div className="tiles">
            {items
              .filter((i) => i.section === s)
              .map(({ label, path, color, icon: Icon }) => (
                <Link key={path} to={path} className="tile">
                  <span className="tile-icon" style={{ background: color }} aria-hidden>
                    <Icon size={24} color="#fff" />
                  </span>
                  {label}
                </Link>
              ))}
          </div>
        </section>
      ))}
    </>
  );
}
