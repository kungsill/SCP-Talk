import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, chat, errorMessage, type Member } from '../lib/api';
import { useSession } from '../lib/session';
import { useOrg } from './Layout';

type DirMember = Member & { departmentName?: string | null; phone?: string };

/** Organization directory grouped by department; one click to chat. */
export function ContactsPage() {
  const { org } = useOrg();
  const { user } = useSession();
  const navigate = useNavigate();
  const [members, setMembers] = useState<DirMember[] | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!org) return;
    api
      .members(org.id)
      .then((m) => setMembers(m as DirMember[]))
      .catch((e) => setError(errorMessage(e)));
  }, [org]);

  const groups = useMemo(() => {
    const term = q.trim().toLowerCase();
    const map = new Map<string, DirMember[]>();
    for (const m of members ?? []) {
      if (term && !`${m.displayName} ${m.email} ${m.title} ${m.departmentName ?? ''}`.toLowerCase().includes(term)) continue;
      const key = m.departmentName || 'ยังไม่ระบุแผนก';
      map.set(key, [...(map.get(key) ?? []), m]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b, 'th'));
  }, [members, q]);

  async function open(uid: string) {
    try {
      const c = await chat.openDirect(uid);
      navigate(`/chats/${c.id}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>รายชื่อ</h1>
        <input className="search" placeholder="ค้นหาชื่อ อีเมล ตำแหน่ง แผนก" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหารายชื่อ" />
      </div>
      {error && <p className="error">{error}</p>}
      {members === null && !error && <p className="muted">กำลังโหลด…</p>}
      {groups.map(([dept, people]) => (
        <section key={dept}>
          <h2 className="section-title">
            {dept} ({people.length})
          </h2>
          <ul className="people card">
            {people.map((m) => (
              <li key={m.userId}>
                <span className="avatar" aria-hidden>
                  {m.displayName.slice(0, 1)}
                </span>
                <span className="grow">
                  {m.displayName}
                  <span className="muted small"> {[m.title, m.email].filter(Boolean).join(' · ')}</span>
                </span>
                {m.userId !== user?.id && (
                  <button className="btn small" onClick={() => open(m.userId)}>
                    แชต
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
