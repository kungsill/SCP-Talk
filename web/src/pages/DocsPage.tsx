import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { BookOpen, ChevronLeft, ChevronRight, Eye, FilePlus2, FileSpreadsheet, FileText, GraduationCap, Lock, Plus, Presentation, Search, Settings2, Users, X, type LucideIcon } from 'lucide-react';
import { avatarColor, listTime } from '../lib/chatview';
import { api, drive, errorMessage, type DriveFolder, type Member } from '../lib/api';
import { docs, type DocumentInfo, type DocMember, type PageNode, type Space, type SpaceFile, type SpaceVisibility, type Visibility } from '../lib/docs';
import { useOrg } from './Layout';
import { officeFileName } from '../lib/office';
import { SpaceAudiencePicker, SpaceBadge, SpaceFiles } from './WikiAccess';
import { useTrainingEnabled } from '../lib/features';

export const visibilityNames: Record<Visibility, string> = {
  org_edit: 'สมาชิกองค์กรแก้ไขได้',
  org_view: 'สมาชิกองค์กรดูได้',
  private: 'เฉพาะคนที่เลือก',
};
const visibilityIcons: Record<Visibility, LucideIcon> = { org_edit: Users, org_view: Eye, private: Lock };

/** What "เอกสารใหม่" makes: a shared document here, or a blank Office file in Drive opened in SCP Office. */
type NewKind = 'doc' | 'word' | 'grid' | 'deck';
const NEW_KINDS: { kind: NewKind; label: string; hint: string; icon: LucideIcon; ext?: string }[] = [
  { kind: 'doc', label: 'เอกสารร่วมแก้ไข', hint: 'เขียนพร้อมกันหลายคน', icon: FileText },
  { kind: 'word', label: 'Word', hint: '.docx', icon: FileText, ext: 'docx' },
  { kind: 'grid', label: 'Excel', hint: '.xlsx', icon: FileSpreadsheet, ext: 'xlsx' },
  { kind: 'deck', label: 'PowerPoint', hint: '.pptx', icon: Presentation, ext: 'pptx' },
];
const canWrite = (role: string) => role === 'editor' || role === 'manager';

/** Small badge: who can see and edit. */
export function VisibilityBadge({ v }: { v: Visibility }) {
  const Icon = visibilityIcons[v];
  return (
    <span className={'vis-badge vis-' + v}>
      <Icon size={12} aria-hidden />
      {visibilityNames[v]}
    </span>
  );
}

/** Three choices as cards instead of a dropdown. */
function VisibilityPicker({ value, onChange }: { value: Visibility; onChange: (v: Visibility) => void }) {
  const hint: Record<Visibility, string> = {
    org_edit: 'ทุกคนในองค์กรเปิดและแก้ไขได้',
    org_view: 'ทุกคนอ่านได้ แก้ไขได้เฉพาะคนที่เลือก',
    private: 'เห็นเฉพาะคุณและคนที่แชร์ให้',
  };
  return (
    <fieldset className="vis-picker">
      <legend>ใครเห็นได้บ้าง</legend>
      {(Object.keys(visibilityNames) as Visibility[]).map((v) => {
        const Icon = visibilityIcons[v];
        return (
          <label key={v} className={'vis-option' + (value === v ? ' on' : '')}>
            <input type="radio" name="visibility" checked={value === v} onChange={() => onChange(v)} />
            <Icon size={18} aria-hidden />
            <span>
              <strong>{visibilityNames[v]}</strong>
              <span className="muted small">{hint[v]}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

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
  const [spaceVis, setSpaceVis] = useState<SpaceVisibility>('org_view');
  const [spaceDepts, setSpaceDepts] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<NewKind>('doc');
  const [officeApps, setOfficeApps] = useState<string[]>([]);
  const [folders, setFolders] = useState<DriveFolder[]>([]);
  const [rootWritable, setRootWritable] = useState(false);
  const [folder, setFolder] = useState('');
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
  // Word/Excel/PowerPoint are offered only when the server has SCP Office.
  useEffect(() => {
    if (wiki) return;
    api
      .serverInfo()
      .then((i) => setOfficeApps(i.officeApps ?? []))
      .catch(() => setOfficeApps([]));
  }, [wiki]);
  // Office files live in Drive: offer the top-level folders I can add files to.
  useEffect(() => {
    if (!org || kind === 'doc') return;
    drive
      .list(org.id)
      .then((l) => {
        const writable = l.folders.filter((f) => canWrite(f.role));
        setRootWritable(canWrite(l.role));
        setFolders(writable);
        setFolder((cur) => (cur && writable.some((f) => f.id === cur) ? cur : canWrite(l.role) ? '' : (writable[0]?.id ?? '')));
      })
      .catch((e) => setError(errorMessage(e)));
  }, [org, kind]);
  async function createOffice(orgId: string) {
    const ext = NEW_KINDS.find((x) => x.kind === kind)?.ext ?? 'docx';
    if (!rootWritable && !folder) throw new Error('ไม่มีโฟลเดอร์ในเมนูไฟล์ที่คุณเพิ่มไฟล์ได้ กรุณาติดต่อผู้ดูแล');
    const blank = await fetch(`/office-templates/blank.${ext}`);
    if (!blank.ok) throw new Error('ไม่พบไฟล์ต้นแบบ กรุณาลองใหม่');
    const file = new File([await blank.blob()], officeFileName(title, ext), { type: blank.headers.get('Content-Type') ?? '' });
    const f = await drive.upload(`orgId=${encodeURIComponent(orgId)}&folderId=${encodeURIComponent(folder)}`, file);
    navigate(`/edit/${encodeURIComponent(f.id)}?org=${encodeURIComponent(orgId)}&folder=${encodeURIComponent(folder)}&from=docs`);
  }
  async function create(e: FormEvent) {
    e.preventDefault();
    if (!org) return;
    if (wiki && spaceVis === 'departments' && spaceDepts.size === 0) return setError('เลือกหน่วยงานที่ดูได้อย่างน้อย 1 หน่วย');
    setBusy(true);
    try {
      if (!wiki && kind !== 'doc') {
        await createOffice(org.id);
      } else if (wiki) {
        const r = await docs.createSpace(org.id, title, spaceVis, spaceVis === 'departments' ? [...spaceDepts] : []);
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
  const [creating, setCreating] = useState(false);
  const training = useTrainingEnabled();
  const shownDocs = [...items].sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <section className="docs-page">
      <header className="page-head">
        <div>
          <h1>{wiki ? 'คลังความรู้' : 'เอกสาร'}</h1>
          <p className="muted small page-sub">{wiki ? 'คู่มือ ระเบียบ และความรู้ของหน่วยงาน จัดเป็นพื้นที่และหน้า' : 'เขียนร่วมกันได้พร้อมกันหลายคน บันทึกอัตโนมัติ'}</p>
        </div>
        <button className="btn primary" onClick={() => setCreating(true)}>
          <Plus size={16} aria-hidden /> {wiki ? 'พื้นที่ใหม่' : 'เอกสารใหม่'}
        </button>
      </header>
      {error && !creating && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <label className="search">
        <Search size={18} aria-hidden />
        <input type="search" aria-label="ค้นหาเอกสารและ Wiki ที่ฉันมีสิทธิ์" placeholder="ค้นหาชื่อหรือเนื้อหาในเอกสารและคลังความรู้" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {wiki && !query && training && (
        <Link className="card training-entry" to="/wiki/training">
          <span className="training-entry-icon" aria-hidden>
            <GraduationCap size={22} />
          </span>
          <span className="grow">
            <strong>อบรมออนไลน์</strong>
            <span className="muted small">ส่งหลักฐานการอบรม (PDF) · ดูหลักสูตรที่ต้องส่ง · ติดตามความก้าวหน้า</span>
          </span>
          <ChevronRight size={18} aria-hidden />
        </Link>
      )}
      {wiki && !query && (
        <div className="space-grid">
          {spaces.map((s) => (
            <Link className="card space-card" key={s.id} to={'/wiki/' + s.id}>
              <span className="space-icon" style={{ '--c': avatarColor(s.name) } as React.CSSProperties} aria-hidden>
                <BookOpen size={22} />
              </span>
              <span className="space-text">
                <strong>{s.name}</strong>
                <span className="muted small">
                  {s.pages} หน้า{s.files ? ` · ${s.files} ไฟล์` : ''}
                </span>
                <SpaceBadge space={s} />
              </span>
            </Link>
          ))}
          {spaces.length === 0 && (
            <div className="empty-state card">
              <BookOpen size={34} aria-hidden />
              <p>ยังไม่มีพื้นที่ความรู้ เริ่มจากคู่มือของหน่วยงานคุณ</p>
            </div>
          )}
        </div>
      )}
      {(!wiki || query) && (
        <ul className="doc-list">
          {shownDocs.map((d) => (
            <li key={d.id}>
              <Link className="card doc-row doc-result" to={'/docs/' + d.id}>
                <span className={'doc-icon' + (d.spaceId ? ' wiki' : '')} aria-hidden>
                  {d.spaceId ? <BookOpen size={20} /> : <FileText size={20} />}
                </span>
                <span className="doc-main">
                  <strong className="doc-title">{d.title}</strong>
                  {d.snippet && <span className="muted small doc-snippet">{d.snippet}</span>}
                  <span className="doc-meta muted small">
                    แก้ไข {listTime(d.updatedAt)} · {d.creatorName}
                  </span>
                </span>
                {d.spaceId ? <span className="vis-badge">หน้าในคลังความรู้</span> : <VisibilityBadge v={d.visibility} />}
              </Link>
            </li>
          ))}
          {items.length === 0 && (
            <li className="empty-state card">
              <FileText size={34} aria-hidden />
              <p>{query ? 'ไม่พบเอกสารที่ตรงกับคำค้น' : 'ยังไม่มีเอกสาร กด "เอกสารใหม่" เพื่อเริ่มเขียน'}</p>
            </li>
          )}
        </ul>
      )}
      {creating && (
        <div className="dialog-backdrop" onClick={() => setCreating(false)}>
          <form className="dialog card form new-doc" role="dialog" aria-label={wiki ? 'พื้นที่ใหม่' : 'เอกสารใหม่'} onClick={(e) => e.stopPropagation()} onSubmit={create}>
            <header>
              <h2>
                {wiki ? <BookOpen size={20} aria-hidden /> : <FilePlus2 size={20} aria-hidden />} {wiki ? 'พื้นที่ความรู้ใหม่' : 'เอกสารใหม่'}
              </h2>
              <button type="button" className="icon-btn" aria-label="ปิด" onClick={() => setCreating(false)}>
                <X size={18} aria-hidden />
              </button>
            </header>
            {!wiki && officeApps.length > 0 && (
              <fieldset className="new-kind">
                <legend>ชนิด</legend>
                {NEW_KINDS.filter((k) => k.kind === 'doc' || officeApps.includes(k.kind)).map((k) => (
                  <label key={k.kind} className={'new-kind-option k-' + k.kind + (kind === k.kind ? ' on' : '')}>
                    <input type="radio" name="kind" checked={kind === k.kind} onChange={() => setKind(k.kind)} />
                    <k.icon size={20} aria-hidden />
                    <strong>{k.label}</strong>
                    <span className="muted small">{k.hint}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <label>
              {wiki ? 'ชื่อพื้นที่' : 'ชื่อเอกสาร'}
              <input required autoFocus maxLength={200} value={title} placeholder={wiki ? 'เช่น คู่มืองานพยาบาล' : 'เช่น แผนงานเดือนธันวาคม'} onChange={(e) => setTitle(e.target.value)} />
            </label>
            {wiki && org ? (
              <SpaceAudiencePicker
                orgId={org.id}
                value={spaceVis}
                chosen={spaceDepts}
                onChange={(v, c) => {
                  setSpaceVis(v);
                  setSpaceDepts(c);
                  setError('');
                }}
              />
            ) : kind !== 'doc' ? (
              <label>
                เก็บไว้ที่ (เมนูไฟล์)
                <select value={folder} onChange={(e) => setFolder(e.target.value)}>
                  {rootWritable && <option value="">ไฟล์ขององค์กร (หน้าแรก)</option>}
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      📁 {f.name}
                      {f.restricted ? ' (จำกัดสิทธิ์)' : ''}
                    </option>
                  ))}
                </select>
                <span className="muted small">ใครเห็นและแก้ได้เป็นไปตามสิทธิ์ของโฟลเดอร์ · สร้างแล้วเปิดในโปรแกรม SCP Office ทันที</span>
              </label>
            ) : (
              <VisibilityPicker value={visibility} onChange={setVisibility} />
            )}
            {error && creating && (
              <p className="error small" role="alert">
                {error}
              </p>
            )}
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => setCreating(false)}>
                ยกเลิก
              </button>
              <button className="btn primary" disabled={busy}>
                {wiki ? 'สร้างพื้นที่' : busy && kind !== 'doc' ? 'กำลังเปิด…' : 'สร้างเอกสาร'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

export function WikiSpacePage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<{ space: Space; pages: PageNode[]; members: DocMember[]; files: SpaceFile[] } | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  const [parent, setParent] = useState('');
  const [settings, setSettings] = useState(false);
  const load = useCallback(
    () =>
      docs
        .space(id)
        .then((d) => {
          setData(d);
          setChosen(new Set(d.space.departments.map((x) => x.id)));
        })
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
    if (!nodes.length) return null;
    return (
      <ul className="wiki-tree">
        {nodes
          .filter((p) => !visited.has(p.id))
          .map((p) => (
            <li key={p.id}>
              <Link to={'/docs/' + p.id} className="wiki-page">
                <FileText size={17} aria-hidden />
                <span className="grow">{p.title}</span>
                <span className="muted small">{listTime(p.updatedAt)}</span>
              </Link>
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
    <section className="docs-page">
      <Link to="/wiki" className="back-link">
        <ChevronLeft size={16} aria-hidden /> คลังความรู้
      </Link>
      <header className="page-head space-head">
        <div className="space-head-main">
          <span className="space-icon" style={{ '--c': avatarColor(space.name) } as React.CSSProperties} aria-hidden>
            <BookOpen size={24} />
          </span>
          <div>
            <h1>{space.name}</h1>
            <p className="muted small page-sub">
              {pages.length} หน้า{data.files.length ? ` · ${data.files.length} ไฟล์` : ''} · <SpaceBadge space={space} />
            </p>
          </div>
        </div>
        {space.role === 'manager' && (
          <button className="btn ghost" onClick={() => setSettings(!settings)} aria-expanded={settings}>
            <Settings2 size={16} aria-hidden /> จัดการพื้นที่
          </button>
        )}
      </header>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <SpaceFiles spaceId={id} files={data.files} canEdit={canEdit} onChange={() => void load()} />
      {pages.length > 0 && <div className="card wiki-card">{tree(roots)}</div>}
      {!pages.length && (canEdit || !data.files.length) && (
        <div className="empty-state card">
          <FileText size={34} aria-hidden />
          <p>พื้นที่นี้ยังไม่มีหน้า{canEdit ? ' เพิ่มหน้าแรกได้ด้านล่าง' : ''}</p>
        </div>
      )}
      {canEdit && (
        <form
          className="card row-form wrap wiki-add"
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
          <button className="btn primary">
            <Plus size={16} aria-hidden />
            สร้างหน้า
          </button>
        </form>
      )}
      {space.role === 'manager' && (
        <>
          {settings && (
            <div className="card form">
              <label>
                ชื่อพื้นที่
                <input value={space.name} onChange={(e) => setData({ ...data, space: { ...space, name: e.target.value } })} />
              </label>
              <SpaceAudiencePicker
                orgId={space.orgId}
                value={space.visibility}
                chosen={chosen}
                onChange={(value, c) => {
                  setData({ ...data, space: { ...space, visibility: value } });
                  setChosen(c);
                  setError('');
                }}
              />
              <button
                className="btn primary"
                onClick={() => {
                  if (space.visibility === 'departments' && chosen.size === 0) return setError('เลือกหน่วยงานที่ดูได้อย่างน้อย 1 หน่วย');
                  setError('');
                  docs
                    .updateSpace(id, { name: space.name, visibility: space.visibility, ...(space.visibility === 'departments' ? { departmentIds: [...chosen] } : {}) })
                    .then(() => load())
                    .catch((e) => setError(errorMessage(e)));
                }}
              >
                บันทึกชื่อและสิทธิ์การดู
              </button>
              <h3 className="space-settings-sub">เพิ่มสิทธิ์รายคน</h3>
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
