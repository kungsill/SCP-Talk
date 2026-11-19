import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Download, ExternalLink, FileText, ImagePlus, Plus, Search, Trash2, X } from 'lucide-react';
import { chat, errorMessage, type AlbumPhoto, type ChatAlbum, type ChatMedia, type ChatNote, type Conversation, type Message } from '../lib/api';
import { saveBlob } from '../lib/download';
import { formatDate, formatTime } from '../lib/time';
import { useSession } from '../lib/session';
import { Avatar } from './Avatar';

export type BoardTab = 'notes' | 'albums' | 'image' | 'file' | 'link' | 'search';

const tabs: [BoardTab, string][] = [
  ['notes', 'โน้ต'],
  ['albums', 'อัลบั้ม'],
  ['image', 'รูป & วิดีโอ'],
  ['file', 'ไฟล์'],
  ['link', 'ลิงก์'],
  ['search', 'ค้นหา'],
];

const when = (ms: number) => `${formatDate(ms)} ${formatTime(ms)} น.`;

/** A picture of this chat (fetched with the access token), cached per page. */
const picCache = new Map<string, Promise<string>>();
function usePic(id: string | null) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (!id) return;
    let live = true;
    let p = picCache.get(id);
    if (!p) {
      p = chat.fileBlob(id).then((b) => URL.createObjectURL(b));
      p.catch(() => picCache.delete(id));
      picCache.set(id, p);
    }
    p.then((u) => live && setUrl(u)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [id]);
  return url;
}

function Pic({ id, onOpen, className = 'board-pic' }: { id: string; onOpen?: (url: string) => void; className?: string }) {
  const url = usePic(id);
  return url ? (
    <button type="button" className={className} onClick={() => onOpen?.(url)}>
      <img src={url} alt="" loading="lazy" />
    </button>
  ) : (
    <span className={className + ' loading'} aria-hidden />
  );
}

async function uploadPictures(convId: string, files: FileList | null): Promise<string[]> {
  const ids: string[] = [];
  for (const f of Array.from(files ?? [])) {
    if (!f.type.startsWith('image/') && !f.type.startsWith('video/')) continue;
    ids.push((await chat.upload(convId, f)).id);
  }
  return ids;
}

/**
 * The panel beside a chat: notes, albums, the chat's pictures, files and
 * links, and search inside the chat. Works for groups and direct chats.
 */
export function ChatBoard({
  conv,
  tab,
  onTab,
  onClose,
  onJump,
}: {
  conv: Conversation;
  tab: BoardTab;
  onTab: (t: BoardTab) => void;
  onClose: () => void;
  onJump: (seq: number) => void;
}) {
  const [viewer, setViewer] = useState('');
  return (
    <aside className="chat-board card" aria-label="โน้ตและอัลบั้ม">
      <header className="chat-board-head">
        <strong className="grow">{conv.name}</strong>
        <button className="icon-btn" aria-label="ปิด" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>
      <nav className="chat-board-tabs" role="tablist">
        {tabs.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => onTab(k)}>
            {label}
          </button>
        ))}
      </nav>
      <div className="chat-board-body">
        {tab === 'notes' && <Notes conv={conv} onOpen={setViewer} />}
        {tab === 'albums' && <Albums conv={conv} onOpen={setViewer} />}
        {(tab === 'image' || tab === 'file' || tab === 'link') && <MediaList conv={conv} kind={tab} onOpen={setViewer} onJump={onJump} />}
        {tab === 'search' && <SearchIn conv={conv} onJump={onJump} />}
      </div>
      {viewer && (
        <div className="dialog-backdrop" onClick={() => setViewer('')}>
          <img className="board-viewer" src={viewer} alt="" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </aside>
  );
}

function Notes({ conv, onOpen }: { conv: Conversation; onOpen: (u: string) => void }) {
  const { user } = useSession();
  const [notes, setNotes] = useState<ChatNote[] | null>(null);
  const [q, setQ] = useState('');
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState('');
  const admin = conv.myRole === 'owner' || conv.myRole === 'admin';
  const load = useCallback(() => {
    chat
      .notes(conv.id)
      .then(setNotes)
      .catch((e) => setError(errorMessage(e)));
  }, [conv.id]);
  useEffect(load, [load]);
  const replace = (n: ChatNote) => setNotes((list) => (list ?? []).map((x) => (x.id === n.id ? n : x)));
  const shown = (notes ?? []).filter((n) => !q.trim() || (n.body + ' ' + n.author.name).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <label className="search board-search">
        <Search size={16} aria-hidden />
        <input type="search" placeholder="ค้นหาโน้ต" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาโน้ต" />
      </label>
      {error && <p className="error">{error}</p>}
      {notes && shown.length === 0 && (
        <div className="board-empty">
          <strong>ยังไม่มีโน้ต</strong>
          <span className="muted small">บันทึกข้อมูลสำคัญและแชร์กับเพื่อนๆ ได้ที่โน้ต</span>
        </div>
      )}
      {shown.map((n) => (
        <NoteCard key={n.id} conv={conv} note={n} mine={n.author.id === user?.id} admin={admin} onChange={replace} onDeleted={() => setNotes((l) => (l ?? []).filter((x) => x.id !== n.id))} onOpen={onOpen} />
      ))}
      <button className="board-fab" aria-label="สร้างโน้ต" onClick={() => setWriting(true)}>
        <Plus size={26} aria-hidden />
      </button>
      {writing && (
        <NoteComposer
          conv={conv}
          onClose={() => setWriting(false)}
          onDone={(n) => {
            setWriting(false);
            setNotes((l) => [n, ...(l ?? [])]);
          }}
        />
      )}
    </>
  );
}

function NoteComposer({ conv, onClose, onDone }: { conv: Conversation; onClose: () => void; onDone: (n: ChatNote) => void }) {
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onDone(await chat.addNote(conv.id, body.trim(), files));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog card form" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label="สร้างโน้ต">
        <h2>สร้างโน้ต</h2>
        <textarea rows={6} maxLength={5000} value={body} placeholder="เขียนเรื่องที่อยากให้ทุกคนเห็น…" onChange={(e) => setBody(e.target.value)} autoFocus />
        {files.length > 0 && (
          <div className="board-grid">
            {files.map((f) => (
              <Pic key={f} id={f} />
            ))}
          </div>
        )}
        <label className="btn small board-attach">
          <ImagePlus size={16} aria-hidden /> เพิ่มรูป
          <input
            type="file"
            accept="image/*,video/*"
            multiple
            hidden
            onChange={(e) => {
              const list = e.target.files;
              setBusy(true);
              uploadPictures(conv.id, list)
                .then((ids) => setFiles((f) => [...f, ...ids].slice(0, 20)))
                .catch((err) => setError(errorMessage(err)))
                .finally(() => setBusy(false));
            }}
          />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            ยกเลิก
          </button>
          <button className="btn primary" disabled={busy || (!body.trim() && files.length === 0)}>
            {busy ? 'กำลังส่ง…' : 'โพสต์'}
          </button>
        </div>
      </form>
    </div>
  );
}

function NoteCard({
  conv,
  note,
  mine,
  admin,
  onChange,
  onDeleted,
  onOpen,
}: {
  conv: Conversation;
  note: ChatNote;
  mine: boolean;
  admin: boolean;
  onChange: (n: ChatNote) => void;
  onDeleted: () => void;
  onOpen: (u: string) => void;
}) {
  const { user } = useSession();
  const [comment, setComment] = useState('');
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  async function run(fn: () => Promise<void>) {
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <article className="note-card">
      <header>
        <Avatar name={note.author.name} userId={note.author.id} size="sm" />
        <span className="grow">
          <strong>{note.author.name}</strong>
          <span className="muted small"> · {when(note.createdAt)}</span>
        </span>
        {(mine || admin) && (
          <button className="icon-btn" aria-label="ลบโน้ต" onClick={() => window.confirm('ลบโน้ตนี้?') && run(async () => (await chat.deleteNote(conv.id, note.id), onDeleted()))}>
            <Trash2 size={16} aria-hidden />
          </button>
        )}
      </header>
      {note.body && <p className="note-body">{note.body}</p>}
      {note.files.length > 0 && (
        <div className={'board-grid' + (note.files.length === 1 ? ' one' : '')}>
          {note.files.map((f) => (
            <Pic key={f} id={f} onOpen={onOpen} />
          ))}
        </div>
      )}
      <button className="btn ghost small" onClick={() => setOpen(!open)}>
        ความเห็น {note.comments.length || ''}
      </button>
      {open && (
        <div className="note-comments">
          {note.comments.map((c) => (
            <div key={c.id} className="note-comment">
              <strong>{c.author.name}</strong> {c.body}
              <span className="muted small"> · {when(c.createdAt)}</span>
              {(c.author.id === user?.id || admin) && (
                <button className="btn ghost small" onClick={() => run(async () => (await chat.deleteComment(conv.id, note.id, c.id), onChange({ ...note, comments: note.comments.filter((x) => x.id !== c.id) })))}>
                  ลบ
                </button>
              )}
            </div>
          ))}
          <form
            className="row-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (comment.trim()) void run(async () => (onChange(await chat.addComment(conv.id, note.id, comment.trim())), setComment('')));
            }}
          >
            <input value={comment} maxLength={1000} placeholder="เขียนความเห็น…" onChange={(e) => setComment(e.target.value)} aria-label="เขียนความเห็น" />
            <button className="btn small" disabled={!comment.trim()}>
              ส่ง
            </button>
          </form>
        </div>
      )}
      {error && <p className="error small">{error}</p>}
    </article>
  );
}

function Albums({ conv, onOpen }: { conv: Conversation; onOpen: (u: string) => void }) {
  const { user } = useSession();
  const [albums, setAlbums] = useState<ChatAlbum[] | null>(null);
  const [open, setOpen] = useState<ChatAlbum | null>(null);
  const [photos, setPhotos] = useState<AlbumPhoto[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const admin = conv.myRole === 'owner' || conv.myRole === 'admin';
  const load = useCallback(() => {
    chat
      .albums(conv.id)
      .then(setAlbums)
      .catch((e) => setError(errorMessage(e)));
  }, [conv.id]);
  useEffect(load, [load]);
  useEffect(() => {
    if (open) chat.albumPhotos(conv.id, open.id).then(setPhotos).catch((e) => setError(errorMessage(e)));
  }, [conv.id, open]);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const picker = (label: string, onPick: (ids: string[]) => Promise<void>) => (
    <label className="btn small board-attach">
      <ImagePlus size={16} aria-hidden /> {busy ? 'กำลังอัปโหลด…' : label}
      <input type="file" accept="image/*" multiple hidden disabled={busy} onChange={(e) => void run(async () => onPick(await uploadPictures(conv.id, e.target.files)))} />
    </label>
  );

  if (open) {
    return (
      <>
        <div className="row-form wrap">
          <button className="btn ghost small" onClick={() => (setOpen(null), load())}>
            <ArrowLeft size={16} aria-hidden /> อัลบั้มทั้งหมด
          </button>
          <strong className="grow">{open.name}</strong>
          {picker('เพิ่มรูป', async (ids) => setPhotos(await chat.addAlbumPhotos(conv.id, open.id, ids)))}
        </div>
        {error && <p className="error">{error}</p>}
        {photos.length === 0 ? (
          <p className="muted">ยังไม่มีรูปในอัลบั้มนี้</p>
        ) : (
          <div className="board-grid">
            {photos.map((p) => (
              <div key={p.fileId} className="album-photo">
                <Pic id={p.fileId} onOpen={onOpen} />
                {(p.addedBy.id === user?.id || admin) && (
                  <button className="icon-btn album-remove" aria-label="นำรูปออก" onClick={() => window.confirm('นำรูปนี้ออกจากอัลบั้ม?') && run(async () => setPhotos(await chat.removeAlbumPhoto(conv.id, open.id, p.fileId)))}>
                    <X size={14} aria-hidden />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <div className="row-form wrap">
        {picker('สร้างอัลบั้ม', async (ids) => {
          if (!ids.length) return;
          const name = window.prompt('ชื่ออัลบั้ม', 'อัลบั้ม ' + formatDate(Date.now()))?.trim();
          if (name) setAlbums(await chat.addAlbum(conv.id, name, ids));
        })}
      </div>
      {error && <p className="error">{error}</p>}
      {albums && albums.length === 0 && (
        <div className="board-empty">
          <strong>ยังไม่มีอัลบั้ม</strong>
          <span className="muted small">เก็บรูปของกลุ่มไว้เป็นอัลบั้ม ไม่หายไปกับข้อความ</span>
        </div>
      )}
      <div className="album-grid">
        {(albums ?? []).map((a) => (
          <div key={a.id} className="album-card">
            <button type="button" className="album-cover" onClick={() => setOpen(a)}>
              {a.cover ? <AlbumCover id={a.cover} /> : <span className="album-empty">ไม่มีรูป</span>}
            </button>
            <strong>{a.name}</strong>
            <span className="muted small">
              {a.count} รูป
              {(a.createdBy.id === user?.id || admin) && (
                <button className="btn ghost small" onClick={() => window.confirm(`ลบอัลบั้ม "${a.name}"? (รูปในแชตยังอยู่)`) && run(async () => setAlbums(await chat.deleteAlbum(conv.id, a.id)))}>
                  ลบ
                </button>
              )}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

function AlbumCover({ id }: { id: string }) {
  const url = usePic(id);
  return url ? <img src={url} alt="" /> : <span className="album-empty" />;
}

function MediaList({ conv, kind, onOpen, onJump }: { conv: Conversation; kind: 'image' | 'file' | 'link'; onOpen: (u: string) => void; onJump: (seq: number) => void }) {
  const [items, setItems] = useState<ChatMedia[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setItems(null);
    chat
      .media(conv.id, kind)
      .then(setItems)
      .catch((e) => setError(errorMessage(e)));
  }, [conv.id, kind]);
  if (error) return <p className="error">{error}</p>;
  if (!items) return <p className="muted">กำลังโหลด…</p>;
  if (items.length === 0) return <p className="muted">ยังไม่มี{kind === 'image' ? 'รูปหรือวิดีโอ' : kind === 'file' ? 'ไฟล์' : 'ลิงก์'}ในแชตนี้</p>;
  if (kind === 'image')
    return (
      <div className="board-grid">
        {items.map((m) => (m.mime?.startsWith('video/') ? <VideoTile key={m.messageId} m={m} /> : <Pic key={m.messageId} id={m.fileId!} onOpen={onOpen} />))}
      </div>
    );
  return (
    <ul className="board-list">
      {items.map((m, i) => (
        <li key={m.messageId + i}>
          {kind === 'file' ? (
            <button type="button" className="file-link" onClick={() => void chat.fileBlob(m.fileId!).then((b) => saveBlob(b, m.name ?? 'file'))}>
              <FileText size={18} aria-hidden />
              <span className="grow">{m.name}</span>
              <Download size={16} aria-hidden />
            </button>
          ) : (
            <a href={m.url} target="_blank" rel="noreferrer noopener" className="board-link">
              <ExternalLink size={16} aria-hidden /> {m.url}
            </a>
          )}
          <button className="btn ghost small" onClick={() => onJump(m.seq)}>
            {m.sender} · {when(m.at)}
          </button>
        </li>
      ))}
    </ul>
  );
}

function VideoTile({ m }: { m: ChatMedia }) {
  return (
    <button type="button" className="board-pic video" onClick={() => void chat.fileBlob(m.fileId!).then((b) => saveBlob(b, m.name ?? 'video'))} title={m.name}>
      ▶ {m.name}
    </button>
  );
}

function SearchIn({ conv, onJump }: { conv: Conversation; onJump: (seq: number) => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Message[] | null>(null);
  const [error, setError] = useState('');
  return (
    <>
      <form
        className="search board-search"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim())
            chat
              .searchIn(conv.id, q.trim())
              .then(setFound)
              .catch((err) => setError(errorMessage(err)));
        }}
      >
        <Search size={16} aria-hidden />
        <input type="search" autoFocus placeholder="ค้นหาข้อความในแชตนี้ แล้วกด Enter" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหาข้อความในแชตนี้" />
      </form>
      {error && <p className="error">{error}</p>}
      {found && found.length === 0 && <p className="muted">ไม่พบข้อความ</p>}
      <ul className="board-list">
        {(found ?? []).map((m) => (
          <li key={m.id}>
            <button className="board-hit" onClick={() => onJump(m.seq)}>
              <strong>{m.senderName}</strong> <span className="muted small">{when(m.createdAt)}</span>
              <span>{m.body}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
