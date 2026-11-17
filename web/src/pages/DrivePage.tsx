import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Download, File, FileImage, FilePen, FileSpreadsheet, FileText, Folder, FolderInput, FolderLock, FolderPlus, History, Link2, Lock, Pencil, Search, Send, ShieldCheck, Trash2, Upload, type LucideIcon } from 'lucide-react';
import { listTime } from '../lib/chatview';
import { api, chat, drive, errorMessage, type AclEntry, type DriveFile, type DriveFolder, type DriveListing, type Member } from '../lib/api';
import { formatDate, formatTime } from '../lib/time';
import { useOrg } from './Layout';
import { saveBlob } from '../lib/download';
import { canEditOnline } from '../lib/office';
import { useSession } from '../lib/session';
import { SendToDialog } from './SendToDialog';

const roleLabel = { viewer: 'ดูอย่างเดียว', editor: 'แก้ไขได้', manager: 'จัดการ' } as const;
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
/** Icon and colour per file type. */
function fileKind(mime: string): [LucideIcon, string] {
  if (mime.startsWith('image/')) return [FileImage, '#7c3aed'];
  if (mime === 'application/pdf') return [FileText, '#dc2626'];
  if (mime.includes('sheet') || mime.includes('excel') || mime.includes('csv')) return [FileSpreadsheet, '#15803d'];
  if (mime.includes('word') || mime.startsWith('text/')) return [FileText, '#2563eb'];
  return [File, '#64748b'];
}
function FileIcon({ mime }: { mime: string }) {
  const [Icon, c] = fileKind(mime);
  return (
    <span className="file-tile" style={{ '--c': c } as React.CSSProperties} aria-hidden>
      <Icon size={20} />
    </span>
  );
}

async function save(id: string, name: string) {
  await saveBlob(await chat.fileBlob(id), name);
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog card" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <header>
          <h2>{title}</h2>
          <button className="btn ghost small" onClick={onClose} aria-label="ปิด">
            ✕
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

type Dialog =
  | { kind: 'none' }
  | { kind: 'acl'; folder: DriveFolder }
  | { kind: 'versions'; file: DriveFile }
  | { kind: 'share'; file: DriveFile }
  | { kind: 'send'; file: DriveFile }
  | { kind: 'move'; file: DriveFile }
  | { kind: 'preview'; file: DriveFile };

export function DrivePage() {
  const { org } = useOrg();
  const { user } = useSession();
  const [params] = useSearchParams();
  const folder = params.get('folder') ?? '';
  const view = params.get('view');
  const [data, setData] = useState<DriveListing | null>(null);
  const [q, setQ] = useState('');
  const [dialog, setDialog] = useState<Dialog>({ kind: 'none' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [officeApps, setOfficeApps] = useState<string[]>([]);
  useEffect(() => {
    api
      .serverInfo()
      .then((i) => setOfficeApps(i.officeApps ?? []))
      .catch(() => undefined);
  }, []);

  const load = useCallback(
    (query = '') => {
      if (!org) return;
      setError('');
      drive
        .list(org.id, folder, query)
        .then(setData)
        .catch((e) => setError(errorMessage(e)));
    },
    [org, folder],
  );
  useEffect(() => load(), [load]);

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    setError('');
    try {
      await fn();
      load(q);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }

  if (!org) return null;
  if (view === 'trash') return <Trash orgId={org.id} />;
  const canWrite = data && (data.role === 'editor' || data.role === 'manager');

  return (
    <>
      <div className="page-head">
        <div>
          <h1>ไฟล์</h1>
          <p className="muted small page-sub">ไฟล์ขององค์กร แยกโฟลเดอร์ กำหนดสิทธิ์ได้ เก็บทุกรุ่น</p>
        </div>
        <div className="actions wrap">
          <Link className="btn ghost" to="/drive?view=trash">
            <Trash2 size={16} aria-hidden /> ถังขยะ
          </Link>
          {canWrite && (
            <>
              <button
                className="btn"
                onClick={() => {
                  const name = window.prompt('ชื่อโฟลเดอร์ใหม่');
                  if (name?.trim()) void run('folder', () => drive.createFolder(org.id, name.trim(), folder));
                }}
              >
                <FolderPlus size={16} aria-hidden /> โฟลเดอร์ใหม่
              </button>
              <button className="btn primary" onClick={() => input.current?.click()} disabled={busy !== ''}>
                <Upload size={16} aria-hidden /> {busy === 'upload' ? 'กำลังอัปโหลด…' : 'อัปโหลด'}
              </button>
              <input
                ref={input}
                type="file"
                multiple
                hidden
                aria-label="อัปโหลดไฟล์"
                onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = '';
                  void run('upload', async () => {
                    for (const f of files) await drive.upload(`orgId=${encodeURIComponent(org.id)}&folderId=${encodeURIComponent(folder)}`, f);
                  });
                }}
              />
            </>
          )}
        </div>
      </div>
      <nav className="crumbs" aria-label="ตำแหน่งโฟลเดอร์">
        <Link to="/drive">ไฟล์องค์กร</Link>
        {data?.path.map((p) => (
          <span key={p.id}>
            {' / '}
            <Link to={`/drive?folder=${p.id}`}>{p.name}</Link>
          </span>
        ))}
        {data?.folder?.restricted && (
          <span className="vis-badge vis-private">
            <Lock size={12} aria-hidden /> จำกัดสิทธิ์
          </span>
        )}
        {data && data.role !== 'editor' && <span className="muted small"> · สิทธิ์ของคุณ: {roleLabel[data.role as keyof typeof roleLabel] ?? '—'}</span>}
      </nav>
      <form
        className="row-form drive-search"
        onSubmit={(e) => {
          e.preventDefault();
          load(q.trim());
        }}
      >
        <label className="search">
          <Search size={18} aria-hidden />
          <input type="search" placeholder="ค้นหาไฟล์ทั้งองค์กร แล้วกด Enter" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาไฟล์" />
        </label>
        {q && (
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              setQ('');
              load();
            }}
          >
            ล้าง
          </button>
        )}
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {data && data.folders.length + data.files.length === 0 && (
        <div className="empty-state card">
          <Folder size={34} aria-hidden />
          <p>{q ? 'ไม่พบไฟล์ที่ตรงกับคำค้น' : 'ยังไม่มีไฟล์ในโฟลเดอร์นี้'}</p>
        </div>
      )}
      <ul className={'drive-list card' + (data && data.folders.length + data.files.length === 0 ? ' empty' : '')}>
        {data?.folders.map((f) => (
          <li key={f.id} className="drive-row">
            <Link to={`/drive?folder=${f.id}`} className="drive-name" onClick={() => setQ('')}>
              <span className="file-tile folder" aria-hidden>
                {f.restricted ? <FolderLock size={20} /> : <Folder size={20} />}
              </span>
              <span className="drive-text">
                <strong>{f.name}</strong>
                <span className="muted small">
                  โฟลเดอร์{f.restricted && ' · จำกัดสิทธิ์'} · {roleLabel[f.role as keyof typeof roleLabel]}
                </span>
              </span>
            </Link>
            <span className="drive-actions">
              {(f.role === 'editor' || f.role === 'manager') && (
                <button
                  className="icon-btn"
                  aria-label="เปลี่ยนชื่อ"
                  title="เปลี่ยนชื่อ"
                  onClick={() => {
                    const name = window.prompt('ชื่อใหม่', f.name);
                    if (name?.trim()) void run('rename', () => drive.updateFolder(org.id, f.id, { name: name.trim() }));
                  }}
                >
                  <Pencil size={17} aria-hidden />
                </button>
              )}
              {f.role === 'manager' && (
                <>
                  <button className="icon-btn" aria-label="สิทธิ์" title="สิทธิ์การเข้าถึง" onClick={() => setDialog({ kind: 'acl', folder: f })}>
                    <ShieldCheck size={17} aria-hidden />
                  </button>
                  <button className="icon-btn danger-text" aria-label="ลบ" title="ย้ายไปถังขยะ" onClick={() => window.confirm(`ย้าย "${f.name}" ไปถังขยะ?`) && run('del', () => drive.deleteFolder(org.id, f.id))}>
                    <Trash2 size={17} aria-hidden />
                  </button>
                </>
              )}
            </span>
          </li>
        ))}
        {data?.files.map((f) => (
          <li key={f.id} className="drive-row">
            <button className="drive-name link-like" onClick={() => setDialog({ kind: 'preview', file: f })}>
              <FileIcon mime={f.mime} />
              <span className="drive-text">
                <strong>{f.name}</strong>
                <span className="muted small">
                  {size(f.size)} · {f.uploaderName} · {listTime(f.updatedAt)}
                  {f.versionNo > 1 && ` · รุ่น ${f.versionNo}`}
                </span>
              </span>
            </button>
            <span className="drive-actions">
              {canEditOnline(f.name, officeApps) && (
                <Link
                  className="icon-btn office-open"
                  to={`/edit/${f.id}?org=${encodeURIComponent(org.id)}&folder=${encodeURIComponent(folder)}`}
                  aria-label={f.role === 'viewer' ? 'เปิดดูออนไลน์' : 'แก้ไขออนไลน์'}
                  title={f.role === 'viewer' ? 'เปิดดูออนไลน์' : 'แก้ไขออนไลน์'}
                >
                  <FilePen size={17} aria-hidden />
                </Link>
              )}
              <button className="icon-btn" aria-label="ดาวน์โหลด" title="ดาวน์โหลด" onClick={() => save(f.id, f.name)}>
                <Download size={17} aria-hidden />
              </button>
              <button className="icon-btn" aria-label="ส่งในแชต" title="ส่งในแชต" onClick={() => setDialog({ kind: 'send', file: f })}>
                <Send size={17} aria-hidden />
              </button>
              {(f.role === 'editor' || f.role === 'manager') && (
                <>
                  <button className="icon-btn" aria-label="รุ่น" title="รุ่นของไฟล์" onClick={() => setDialog({ kind: 'versions', file: f })}>
                    <History size={17} aria-hidden />
                  </button>
                  <button className="icon-btn" aria-label="แชร์ลิงก์" title="แชร์ลิงก์" onClick={() => setDialog({ kind: 'share', file: f })}>
                    <Link2 size={17} aria-hidden />
                  </button>
                  <button
                    className="icon-btn"
                    aria-label="เปลี่ยนชื่อ"
                    title="เปลี่ยนชื่อ"
                    onClick={() => {
                      const name = window.prompt('ชื่อใหม่', f.name);
                      if (name?.trim()) void run('rename', () => drive.updateFile(f.id, { name: name.trim() }));
                    }}
                  >
                    <Pencil size={17} aria-hidden />
                  </button>
                </>
              )}
              {f.canDelete && (
                <>
                  <button className="icon-btn" aria-label="ย้าย" title="ย้ายไปโฟลเดอร์อื่น" onClick={() => setDialog({ kind: 'move', file: f })}>
                    <FolderInput size={17} aria-hidden />
                  </button>
                  <button className="icon-btn danger-text" aria-label="ลบ" title="ย้ายไปถังขยะ" onClick={() => window.confirm(`ย้าย "${f.name}" ไปถังขยะ?`) && run('del', () => drive.deleteFile(f.id))}>
                    <Trash2 size={17} aria-hidden />
                  </button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      {dialog.kind === 'acl' && <AclDialog orgId={org.id} folder={dialog.folder} onClose={() => setDialog({ kind: 'none' })} onSaved={() => load(q)} />}
      {dialog.kind === 'versions' && <VersionsDialog file={dialog.file} onClose={() => setDialog({ kind: 'none' })} onChanged={() => load(q)} />}
      {dialog.kind === 'share' && <ShareDialog file={dialog.file} onClose={() => setDialog({ kind: 'none' })} />}
      {dialog.kind === 'send' && (
        <SendToDialog
          title="ส่งไฟล์ในแชต"
          what={'📎 ' + dialog.file.name}
          orgId={org.id}
          me={user?.id ?? ''}
          onSend={(ids) => drive.sendToChats(dialog.file.id, ids)}
          onClose={() => setDialog({ kind: 'none' })}
          onError={setError}
        />
      )}
      {dialog.kind === 'move' && <MoveDialog orgId={org.id} file={dialog.file} onClose={() => setDialog({ kind: 'none' })} onMoved={() => load(q)} />}
      {dialog.kind === 'preview' && <Preview file={dialog.file} onClose={() => setDialog({ kind: 'none' })} />}
    </>
  );
}

function Preview({ file, onClose }: { file: DriveFile; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const viewable = file.mime.startsWith('image/') || file.mime === 'application/pdf';
  useEffect(() => {
    if (!viewable) return;
    let u = '';
    chat.fileBlob(file.id).then((b) => setUrl((u = URL.createObjectURL(new Blob([b], { type: file.mime })))));
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [file, viewable]);
  return (
    <Modal title={file.name} onClose={onClose}>
      {viewable ? (
        url ? (
          file.mime === 'application/pdf' ? (
            // CSP blocks embedding blobs; PDFs open in the browser's own viewer tab.
            <a className="btn" href={url} target="_blank" rel="noopener noreferrer">
              เปิด PDF ในแท็บใหม่
            </a>
          ) : (
            <img src={url} alt={file.name} className="preview-img" />
          )
        ) : (
          <p className="muted">กำลังโหลด…</p>
        )
      ) : (
        <p className="muted">ไฟล์ประเภทนี้ดูตัวอย่างไม่ได้</p>
      )}
      <div className="actions">
        <button className="btn primary" onClick={() => save(file.id, file.name)}>
          ดาวน์โหลด
        </button>
      </div>
    </Modal>
  );
}

function AclDialog({ orgId, folder, onClose, onSaved }: { orgId: string; folder: DriveFolder; onClose: () => void; onSaved: () => void }) {
  const [restricted, setRestricted] = useState(folder.restricted);
  const [entries, setEntries] = useState<AclEntry[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [depts, setDepts] = useState<{ id: string; name: string }[]>([]);
  const [add, setAdd] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    drive
      .acl(orgId, folder.id)
      .then((a) => {
        setRestricted(a.restricted);
        setEntries(a.entries);
      })
      .catch((e) => setError(errorMessage(e)));
    api.members(orgId).then(setMembers).catch(() => undefined);
    drive.departments(orgId).then(setDepts).catch(() => undefined);
  }, [orgId, folder.id]);

  const options = [
    { key: 'org:' + orgId, label: 'ทุกคนในองค์กร' },
    ...depts.map((d) => ({ key: 'department:' + d.id, label: 'แผนก ' + d.name })),
    ...members.map((m) => ({ key: 'user:' + m.userId, label: m.displayName })),
  ].filter((o) => !entries.some((e) => `${e.principalType}:${e.principalId}` === o.key));
  const labelOf = (e: AclEntry) =>
    e.name || (e.principalType === 'org' ? 'ทุกคนในองค์กร' : e.principalType === 'department' ? 'แผนก ' + (depts.find((d) => d.id === e.principalId)?.name ?? '') : members.find((m) => m.userId === e.principalId)?.displayName) || e.principalId;

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setError('');
    try {
      await drive.setAcl(orgId, folder.id, restricted, entries);
      onSaved();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <Modal title={`สิทธิ์ของ "${folder.name}"`} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="check">
          <input type="checkbox" checked={restricted} onChange={(e) => setRestricted(e.target.checked)} /> จำกัดสิทธิ์ (เฉพาะคนที่ระบุด้านล่าง ผู้สร้าง และผู้ดูแลองค์กร)
        </label>
        <p className="muted small">สิทธิ์มีผลกับโฟลเดอร์ย่อยทั้งหมด ถ้าไม่จำกัด ทุกคนในองค์กรแก้ไขได้</p>
        {restricted && (
          <>
            <ul className="people">
              {entries.map((e, i) => (
                <li key={`${e.principalType}:${e.principalId}`}>
                  <span className="grow">{labelOf(e)}</span>
                  <select aria-label={`สิทธิ์ของ ${labelOf(e)}`} value={e.role} onChange={(x) => setEntries(entries.map((y, j) => (j === i ? { ...y, role: x.target.value as AclEntry['role'] } : y)))}>
                    {Object.entries(roleLabel).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn ghost small" onClick={() => setEntries(entries.filter((_, j) => j !== i))}>
                    เอาออก
                  </button>
                </li>
              ))}
            </ul>
            <select
              aria-label="เพิ่มผู้มีสิทธิ์"
              value={add}
              onChange={(e) => {
                const [type, id] = e.target.value.split(':');
                if (type) setEntries([...entries, { principalType: type as AclEntry['principalType'], principalId: id, role: 'viewer' }]);
                setAdd('');
              }}
            >
              <option value="">+ เพิ่มผู้มีสิทธิ์</option>
              {options.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button className="btn primary">บันทึกสิทธิ์</button>
        </div>
      </form>
    </Modal>
  );
}

function VersionsDialog({ file, onClose, onChanged }: { file: DriveFile; onClose: () => void; onChanged: () => void }) {
  const [list, setList] = useState<Awaited<ReturnType<typeof drive.versions>> | null>(null);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const load = useCallback(() => drive.versions(file.id).then(setList).catch((e) => setError(errorMessage(e))), [file.id]);
  useEffect(() => {
    void load();
  }, [load]);
  async function run(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
      await load();
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <Modal title={`รุ่นของ "${file.name}"`} onClose={onClose}>
      <p className="muted small">รุ่นปัจจุบัน: {file.versionNo}</p>
      <button className="btn" onClick={() => input.current?.click()}>
        ⬆ อัปโหลดรุ่นใหม่
      </button>
      <input
        ref={input}
        type="file"
        hidden
        aria-label="อัปโหลดรุ่นใหม่"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void run(() => drive.upload(`replace=${encodeURIComponent(file.id)}`, f));
        }}
      />
      <ul className="people">
        {list?.map((v) => (
          <li key={v.id}>
            <span className="grow">
              รุ่น {v.versionNo} · {v.name} · {size(v.size)}
              <span className="muted small">
                {' '}
                {v.uploadedBy} {formatDate(v.createdAt)} {formatTime(v.createdAt)}
              </span>
            </span>
            <button className="btn ghost small" onClick={() => window.confirm(`กู้คืนรุ่น ${v.versionNo}? รุ่นปัจจุบันจะถูกเก็บในประวัติ`) && run(() => drive.restoreVersion(file.id, v.id))}>
              กู้คืน
            </button>
          </li>
        ))}
        {list?.length === 0 && <li className="muted small">ยังไม่มีรุ่นก่อนหน้า</li>}
      </ul>
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}

function ShareDialog({ file, onClose }: { file: DriveFile; onClose: () => void }) {
  const [days, setDays] = useState(7);
  const [links, setLinks] = useState<Awaited<ReturnType<typeof drive.links>>>([]);
  const [created, setCreated] = useState('');
  const [error, setError] = useState('');
  const load = useCallback(() => drive.links(file.id).then(setLinks).catch((e) => setError(errorMessage(e))), [file.id]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <Modal title={`แชร์ "${file.name}"`} onClose={onClose}>
      <p className="muted small">ใครก็ตามที่มีลิงก์ดาวน์โหลดไฟล์นี้ได้โดยไม่ต้องเข้าสู่ระบบ จนกว่าลิงก์จะหมดอายุหรือถูกยกเลิก</p>
      <div className="row-form">
        <select aria-label="อายุลิงก์" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {[1, 3, 7, 14, 30].map((d) => (
            <option key={d} value={d}>
              {d} วัน
            </option>
          ))}
        </select>
        <button
          className="btn primary small"
          onClick={async () => {
            setError('');
            try {
              const l = await drive.createLink(file.id, days);
              setCreated(l.url ?? location.origin + l.path);
              await load();
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
        >
          สร้างลิงก์
        </button>
      </div>
      {created && (
        <div className="row-form">
          <input readOnly value={created} aria-label="ลิงก์ที่สร้าง" onFocus={(e) => e.target.select()} />
          <button className="btn small" onClick={() => navigator.clipboard?.writeText(created)}>
            คัดลอก
          </button>
        </div>
      )}
      <ul className="people">
        {links.map((l) => (
          <li key={l.id}>
            <span className="grow">
              {l.createdBy} · หมดอายุ {formatDate(l.expiresAt)} · ดาวน์โหลด {l.downloads} ครั้ง
            </span>
            {l.active ? (
              <button className="btn ghost small danger" onClick={() => drive.revokeLink(file.id, l.id).then(load)}>
                ยกเลิก
              </button>
            ) : (
              <span className="chip small ended">ใช้ไม่ได้แล้ว</span>
            )}
          </li>
        ))}
      </ul>
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}

function MoveDialog({ orgId, file, onClose, onMoved }: { orgId: string; file: DriveFile; onClose: () => void; onMoved: () => void }) {
  const [here, setHere] = useState('');
  const [data, setData] = useState<DriveListing | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    drive.list(orgId, here).then(setData).catch((e) => setError(errorMessage(e)));
  }, [orgId, here]);
  const canDrop = data && (data.role === 'editor' || data.role === 'manager');
  return (
    <Modal title={`ย้าย "${file.name}"`} onClose={onClose}>
      <nav className="crumbs">
        <button className="link-like" onClick={() => setHere('')}>
          ไฟล์องค์กร
        </button>
        {data?.path.map((p) => (
          <span key={p.id}>
            {' / '}
            <button className="link-like" onClick={() => setHere(p.id)}>
              {p.name}
            </button>
          </span>
        ))}
      </nav>
      <ul className="people">
        {data?.folders.map((f) => (
          <li key={f.id}>
            <button className="link-like" onClick={() => setHere(f.id)}>
              {f.restricted ? '🔒' : '📁'} {f.name}
            </button>
          </li>
        ))}
        {data?.folders.length === 0 && <li className="muted small">ไม่มีโฟลเดอร์ย่อย</li>}
      </ul>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button
          className="btn primary"
          disabled={!canDrop || (file.folderId ?? '') === here}
          onClick={async () => {
            try {
              await drive.updateFile(file.id, { folderId: here });
              onMoved();
              onClose();
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
        >
          ย้ายมาที่นี่
        </button>
      </div>
    </Modal>
  );
}

function Trash({ orgId }: { orgId: string }) {
  const { org } = useOrg();
  const [items, setItems] = useState<Awaited<ReturnType<typeof drive.trash>> | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => drive.trash(orgId).then(setItems).catch((e) => setError(errorMessage(e))), [orgId]);
  useEffect(() => {
    void load();
  }, [load]);
  const admin = org && (org.myRole === 'owner' || org.myRole === 'admin');
  return (
    <>
      <div className="page-head">
        <h1>ถังขยะ</h1>
        <Link to="/drive">← กลับไปไฟล์</Link>
      </div>
      <p className="muted small">รายการจะถูกลบถาวรเมื่อครบ 30 วัน {admin ? '' : '(แสดงเฉพาะรายการที่คุณลบ)'}</p>
      {error && <p className="error">{error}</p>}
      {items?.length === 0 && <div className="card empty muted">ถังขยะว่าง</div>}
      <ul className="drive-list card">
        {items?.map((it) => (
          <li key={it.type + it.id} className="drive-row">
            <span className="drive-name">
              {it.type === 'folder' ? '📁' : '📄'} {it.name}
            </span>
            <span className="muted small">
              ลบโดย {it.deletedBy} {formatDate(it.deletedAt)}
            </span>
            <span className="drive-actions">
              <button className="btn ghost small" onClick={() => drive.restore(orgId, it.type, it.id).then(load).catch((e) => setError(errorMessage(e)))}>
                กู้คืน
              </button>
              {admin && (
                <button
                  className="btn ghost small danger"
                  onClick={() => window.confirm(`ลบ "${it.name}" ถาวร? กู้คืนไม่ได้อีก`) && drive.purge(orgId, it.type, it.id).then(load).catch((e) => setError(errorMessage(e)))}
                >
                  ลบถาวร
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
