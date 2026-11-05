import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, errorMessage, type Member } from '../lib/api';
import { docs, type DocumentInfo, type DocMember, type PageNode, type Space, type Visibility } from '../lib/docs';
import { useOrg } from './Layout';

export const visibilityNames: Record<Visibility, string> = {
  org_edit: 'สมาชิกองค์กรแก้ไขได้',
  org_view: 'สมาชิกองค์กรดูได้',
  private: 'เฉพาะคนที่เลือก',
};
export function VisibilitySelect({ value, onChange }: { value: Visibility; onChange: (v: Visibility) => void }) {
  return (
    <label>
      การมองเห็น
      <select value={value} onChange={(e) => onChange(e.target.value as Visibility)}>
        {Object.entries(visibilityNames).map(([v, n]) => (
          <option key={v} value={v}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
}
export function AccessForm({
  orgId,
  initial,
  space = false,
  save,
}: {
  orgId: string;
  initial: DocMember[];
  space?: boolean;
  save: (m: { userId: string; role: string }[]) => Promise<unknown>;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Record<string, string>>(Object.fromEntries(initial.map((m) => [m.userId, m.role])));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api
      .members(orgId)
      .then(setMembers)
      .catch((e) => setError(errorMessage(e)));
  }, [orgId]);
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await save(
            Object.entries(roles)
              .filter(([, role]) => role)
              .map(([userId, role]) => ({ userId, role })),
          );
        } catch (e) {
          setError(errorMessage(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="muted">สิทธิ์ที่ระบุเพิ่มจากสิทธิ์องค์กร ผู้ดูแลองค์กรและเจ้าของยังจัดการได้เสมอ</p>
      {members.map((m) => (
        <label key={m.userId}>
          {m.displayName}
          <select
            aria-label={'สิทธิ์ ' + m.displayName}
            value={roles[m.userId] ?? ''}
            onChange={(e) => setRoles({ ...roles, [m.userId]: e.target.value })}
          >
            <option value="">ไม่เพิ่มสิทธิ์</option>
            <option value="viewer">ดูได้</option>
            <option value="editor">แก้ไขได้</option>
            {space && <option value="manager">จัดการพื้นที่</option>}
          </select>
        </label>
      ))}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button className="btn primary" disabled={busy}>
        บันทึกสิทธิ์
      </button>
    </form>
  );
}

export function DocsPage({ wiki = false }: { wiki?: boolean }) {
  const { org } = useOrg();
  const navigate = useNavigate();
  const [items, setItems] = useState<DocumentInfo[]>([]);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [visibility, setVisibility] = useState<Visibility>('private');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (!org) return;
    try {
      setError('');
      setItems(await docs.list(org.id, query));
      if (wiki) setSpaces(await docs.spaces(org.id));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [org, query, wiki]);
  useEffect(() => {
    void load();
  }, [load]);
  async function create(e: FormEvent) {
    e.preventDefault();
    if (!org) return;
    setBusy(true);
    try {
      if (wiki) {
        const r = await docs.createSpace(org.id, title, visibility);
        navigate('/wiki/' + r.space.id);
      } else {
        const r = await docs.create({ orgId: org.id, title, visibility });
        navigate('/docs/' + r.doc.id);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <header className="page-head">
        <h1>{wiki ? 'คลังความรู้' : 'เอกสารร่วมแก้ไข'}</h1>
      </header>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <form className="card row-form wrap" onSubmit={create}>
        <label>
          {wiki ? 'ชื่อพื้นที่' : 'ชื่อเอกสาร'}
          <input required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <VisibilitySelect value={visibility} onChange={setVisibility} />
        <button className="btn primary" disabled={busy}>
          {wiki ? 'สร้างพื้นที่' : 'สร้างเอกสาร'}
        </button>
      </form>
      <label>
        ค้นหาเอกสารและ Wiki ที่ฉันมีสิทธิ์
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {wiki && !query && (
        <div className="doc-cards">
          {spaces.map((s) => (
            <Link className="card" key={s.id} to={'/wiki/' + s.id}>
              <h2>{s.name}</h2>
              <p>
                {s.pages} หน้า · {visibilityNames[s.visibility]}
              </p>
            </Link>
          ))}
          {spaces.length === 0 && <p className="muted">ยังไม่มีพื้นที่ความรู้</p>}
        </div>
      )}
      {(!wiki || query) && (
        <div className="doc-cards">
          {items.map((d) => (
            <Link className="card doc-result" key={d.id} to={'/docs/' + d.id}>
              <h2>{d.title}</h2>
              <p className="muted">
                {d.spaceId ? 'หน้า Wiki' : visibilityNames[d.visibility]} · {d.creatorName}
              </p>
              <p>{d.snippet}</p>
            </Link>
          ))}
          {items.length === 0 && <p className="muted">ไม่พบเอกสาร</p>}
        </div>
      )}
    </section>
  );
}

export function WikiSpacePage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<{ space: Space; pages: PageNode[]; members: DocMember[] } | null>(null);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [parent, setParent] = useState('');
  const [settings, setSettings] = useState(false);
  const load = useCallback(
    () =>
      docs
        .space(id)
        .then(setData)
        .catch((e) => {
          setData(null);
          setError(errorMessage(e));
        }),
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return <p role={error ? 'alert' : undefined}>{error || 'กำลังโหลด…'}</p>;
  const { space, pages } = data;
  const canEdit = space.role !== 'viewer';
  const roots = pages.filter((p) => !p.parentId || !pages.some((n) => n.id === p.parentId));
  function tree(nodes: PageNode[], visited = new Set<string>()) {
    return (
      <ul className="wiki-tree">
        {nodes
          .filter((p) => !visited.has(p.id))
          .map((p) => (
            <li key={p.id}>
              <Link to={'/docs/' + p.id}>{p.title}</Link>
              {tree(
                pages.filter((n) => n.parentId === p.id),
                new Set([...visited, p.id]),
              )}
            </li>
          ))}
      </ul>
    );
  }
  return (
    <section>
      <Link to="/wiki">← คลังความรู้</Link>
      <h1>{space.name}</h1>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {tree(roots)}
      {!pages.length && <p className="muted">พื้นที่นี้ยังไม่มีหน้า</p>}
      {canEdit && (
        <form
          className="card row-form wrap"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const r = await docs.create({ orgId: space.orgId, title, spaceId: id, parentId: parent });
              navigate('/docs/' + r.doc.id);
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
        >
          <label>
            ชื่อหน้า
            <input required value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            หน้าแม่
            <select value={parent} onChange={(e) => setParent(e.target.value)}>
              <option value="">หน้าระดับบนสุด</option>
              {pages.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          </label>
          <button className="btn primary">สร้างหน้า</button>
        </form>
      )}
      {space.role === 'manager' && (
        <>
          <button className="btn" onClick={() => setSettings(!settings)}>
            จัดการพื้นที่
          </button>
          {settings && (
            <div className="card form">
              <label>
                ชื่อพื้นที่
                <input value={space.name} onChange={(e) => setData({ ...data, space: { ...space, name: e.target.value } })} />
              </label>
              <VisibilitySelect
                value={space.visibility}
                onChange={(value) => setData({ ...data, space: { ...space, visibility: value } })}
              />
              <button
                className="btn"
                onClick={() =>
                  docs
                    .updateSpace(id, { name: space.name, visibility: space.visibility })
                    .then(() => load())
                    .catch((e) => setError(errorMessage(e)))
                }
              >
                บันทึกพื้นที่
              </button>
              <AccessForm
                orgId={space.orgId}
                initial={data.members}
                space
                save={async (members) => {
                  await docs.updateSpace(id, { members });
                  await load();
                  setSettings(false);
                }}
              />
              <button
                className="btn danger"
                onClick={async () => {
                  if (!confirm('ลบพื้นที่และซ่อนหน้าทั้งหมด?')) return;
                  try {
                    await docs.removeSpace(id);
                    navigate('/wiki');
                  } catch (e) {
                    setError(errorMessage(e));
                  }
                }}
              >
                ลบพื้นที่
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
