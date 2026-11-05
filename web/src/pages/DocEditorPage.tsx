import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import { yDocToProsemirrorJSON } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { docs, type Comment, type DocumentInfo, type DocMember, type PageNode, type Version } from '../lib/docs';
import { DocSync, decode, encode } from '../lib/docSync';
import { errorMessage } from '../lib/api';
import { AccessForm, VisibilitySelect } from './DocsPage';

function download(name: string, text: string, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name.replace(/[<>:"/\\|?*]/g, '_').slice(0, 120);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DocEditorPage() {
  const { id = '' } = useParams();
  const [meta, setMeta] = useState<{ doc: DocumentInfo; members: DocMember[] } | null>(null);
  const [sync, setSync] = useState<DocSync | null>(null);
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    let stopped = false;
    let current: DocSync | undefined;
    setMeta(null);
    setSync(null);
    setError('');
    setBlocked(false);
    void (async () => {
      try {
        const info = await docs.get(id);
        if (stopped) return;
        current = new DocSync(id, info.doc.role !== 'viewer');
        await current.start();
        if (stopped) {
          current.stop();
          return;
        }
        setMeta(info);
        setSync(current);
      } catch (e) {
        if (!stopped) setError(errorMessage(e));
      }
    })();
    const interval = setInterval(() => {
      void docs
        .get(id)
        .then((info) => {
          if (!stopped) setMeta(info);
        })
        .catch((e) => {
          if (!stopped) {
            setBlocked(true);
            setError(errorMessage(e));
          }
        });
    }, 4000);
    const before = (e: BeforeUnloadEvent) => {
      if (current?.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', before);
    return () => {
      stopped = true;
      clearInterval(interval);
      window.removeEventListener('beforeunload', before);
      current?.stop();
    };
  }, [id]);
  if (blocked || !sync || !meta)
    return (
      <p className={error ? 'error' : 'muted'} role={error ? 'alert' : undefined}>
        {error || 'กำลังโหลดเอกสาร…'}
      </p>
    );
  return <DocumentEditor key={id} sync={sync} meta={meta} updateMeta={setMeta} />;
}

function DocumentEditor({
  sync,
  meta,
  updateMeta,
}: {
  sync: DocSync;
  meta: { doc: DocumentInfo; members: DocMember[] };
  updateMeta: (v: { doc: DocumentInfo; members: DocMember[] }) => void;
}) {
  const navigate = useNavigate();
  const { doc } = meta;
  const writable = doc.role !== 'viewer';
  const owner = doc.role === 'owner';
  const [title, setTitle] = useState(doc.title);
  const [status, setStatus] = useState(sync.status);
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<'comments' | 'versions' | 'sharing' | null>(null);
  const [people, setPeople] = useState<string[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [body, setBody] = useState('');
  const [quote, setQuote] = useState('');
  const [label, setLabel] = useState('');
  const [pages, setPages] = useState<PageNode[]>([]);
  const [parent, setParent] = useState(doc.parentId ?? '');
  const editor = useEditor(
    {
      extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: sync.document })],
      editable: writable,
      shouldRerenderOnTransaction: true,
      editorProps: { attributes: { 'aria-label': 'เนื้อหาเอกสาร', role: 'textbox', 'aria-multiline': 'true' } },
    },
    [sync],
  );
  useEffect(() => {
    sync.onStatus = setStatus;
    sync.text = () => editor?.getText() ?? '';
    editor?.setEditable(writable);
    return () => {
      sync.onStatus = () => {};
    };
  }, [sync, editor, writable]);
  useEffect(() => {
    let live = true;
    const pulse = () =>
      docs
        .presence(doc.id, sync.clientId)
        .then((p) => {
          if (live) setPeople(p.map((x) => x.displayName));
        })
        .catch(() => {});
    void pulse();
    const timer = setInterval(pulse, 10000);
    return () => {
      live = false;
      clearInterval(timer);
      void docs.presence(doc.id, sync.clientId, true).catch(() => {});
    };
  }, [doc.id, sync]);
  useEffect(() => {
    if (doc.spaceId)
      void docs
        .space(doc.spaceId)
        .then((s) => setPages(s.pages))
        .catch(() => {});
  }, [doc.spaceId]);
  useEffect(() => {
    if (!panel) return;
    let live = true;
    const load = async () => {
      try {
        if (panel === 'comments') {
          const result = await docs.comments(doc.id);
          if (live) setComments(result);
        }
        if (panel === 'versions') {
          const result = await docs.versions(doc.id);
          if (live) setVersions(result);
        }
      } catch (e) {
        if (live) setError(errorMessage(e));
      }
    };
    void load();
    const t = setInterval(load, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [panel, doc.id]);
  async function run(fn: () => Promise<unknown>) {
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function version() {
    await sync.flush();
    await sync.pull();
    await docs.saveVersion(doc.id, encode(Y.encodeStateAsUpdate(sync.document)), label || 'บันทึกรุ่น');
    setLabel('');
    setVersions(await docs.versions(doc.id));
  }
  async function restore(v: Version) {
    if (!editor || !confirm('กู้เนื้อหารุ่นนี้ให้ทุกคน? ระบบจะบันทึกเนื้อหาปัจจุบันไว้เป็นรุ่นก่อนกู้คืน')) return;
    await sync.flush();
    await sync.pull();
    await docs.saveVersion(doc.id, encode(Y.encodeStateAsUpdate(sync.document)), 'ก่อนกู้คืน ' + v.label);
    const saved = await docs.version(doc.id, v.id);
    const previous = new Y.Doc();
    try {
      Y.applyUpdate(previous, decode(saved.state));
      editor.commands.setContent(yDocToProsemirrorJSON(previous, 'default'));
      await sync.flush();
    } finally {
      previous.destroy();
    }
    setVersions(await docs.versions(doc.id));
  }
  return (
    <section className="document-page">
      <Link to={doc.spaceId ? '/wiki/' + doc.spaceId : '/docs'}>← {doc.spaceId ? 'กลับพื้นที่ความรู้' : 'เอกสารทั้งหมด'}</Link>
      <form
        className="doc-heading"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const r = await docs.update(doc.id, { title });
            updateMeta({ ...meta, doc: r.doc });
          });
        }}
      >
        <h1 className="sr-only">{doc.title}</h1>
        <label>
          ชื่อเอกสาร
          <input disabled={!writable} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        {writable && <button className="btn">บันทึกชื่อ</button>}
      </form>
      <div className="doc-actions">
        <span role="status">{status}</span>
        <span className="muted">
          {writable ? 'แก้ไขร่วมกัน' : 'ดูอย่างเดียว'} · {people.join(', ')}
        </span>
        <button className="btn small" onClick={() => download(title + '.txt', editor?.getText() ?? '')}>
          ส่งออกข้อความ
        </button>
        <button className="btn small" onClick={() => setPanel(panel === 'comments' ? null : 'comments')}>
          ความเห็น
        </button>
        <button className="btn small" onClick={() => setPanel(panel === 'versions' ? null : 'versions')}>
          ประวัติรุ่น
        </button>
        {owner && !doc.spaceId && (
          <button className="btn small" onClick={() => setPanel(panel === 'sharing' ? null : 'sharing')}>
            แชร์เอกสาร
          </button>
        )}
        {owner && (
          <button
            className="btn danger small"
            onClick={() => {
              if (confirm('ลบเอกสารนี้?'))
                void run(async () => {
                  await docs.remove(doc.id);
                  navigate(doc.spaceId ? '/wiki/' + doc.spaceId : '/docs');
                });
            }}
          >
            ลบเอกสาร
          </button>
        )}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="doc-workspace">
        <div className="doc-paper">
          {writable && editor && (
            <div className="doc-toolbar" role="toolbar" aria-label="จัดรูปแบบเอกสาร">
              <button
                className={'btn small ' + (editor.isActive('bold') ? 'primary' : '')}
                onClick={() => editor.chain().focus().toggleBold().run()}
              >
                ตัวหนา
              </button>
              <button className="btn small" onClick={() => editor.chain().focus().toggleItalic().run()}>
                ตัวเอียง
              </button>
              <button className="btn small" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>
                หัวข้อ
              </button>
              <button className="btn small" onClick={() => editor.chain().focus().toggleBulletList().run()}>
                รายการ
              </button>
              <button className="btn small" onClick={() => editor.chain().focus().undo().run()}>
                เลิกทำ
              </button>
              <button className="btn small" onClick={() => editor.chain().focus().redo().run()}>
                ทำซ้ำ
              </button>
            </div>
          )}
          <EditorContent editor={editor} />
        </div>
        {panel && (
          <aside className="doc-side card">
            <button className="btn small" onClick={() => setPanel(null)}>
              ปิดแผง
            </button>
            {panel === 'sharing' && (
              <>
                <h2>แชร์เอกสาร</h2>
                <VisibilitySelect
                  value={doc.visibility}
                  onChange={(v) => {
                    void run(async () => {
                      const r = await docs.update(doc.id, { visibility: v });
                      updateMeta({ ...meta, doc: r.doc });
                    });
                  }}
                />
                <AccessForm
                  orgId={doc.orgId}
                  initial={meta.members}
                  save={async (members) => {
                    await docs.members(doc.id, members);
                    updateMeta(await docs.get(doc.id));
                    setPanel(null);
                  }}
                />
              </>
            )}
            {panel === 'comments' && (
              <>
                <h2>ความเห็น</h2>
                <form
                  className="form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      setComments(await docs.comment(doc.id, body, quote));
                      setBody('');
                      setQuote('');
                    });
                  }}
                >
                  <button
                    className="btn small"
                    type="button"
                    onClick={() => {
                      if (editor)
                        setQuote(editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, ' '));
                    }}
                  >
                    อ้างข้อความที่เลือก
                  </button>
                  {quote && <blockquote>{quote}</blockquote>}
                  <label>
                    เพิ่มความเห็น
                    <textarea required maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} />
                  </label>
                  <button className="btn primary">ส่งความเห็น</button>
                </form>
                {comments.map((c) => (
                  <article className="doc-comment" key={c.id}>
                    <strong>{c.by}</strong>
                    {c.quote && <blockquote>{c.quote}</blockquote>}
                    <p>{c.body}</p>
                    <span>{c.resolved ? 'ปิดเรื่องแล้ว' : 'ยังไม่ปิดเรื่อง'}</span>
                    {writable && (
                      <button
                        className="btn small"
                        onClick={() => {
                          void run(async () => {
                            await docs.resolve(doc.id, c.id, !c.resolved);
                            setComments(await docs.comments(doc.id));
                          });
                        }}
                      >
                        {c.resolved ? 'เปิดเรื่องใหม่' : 'ปิดเรื่อง'}
                      </button>
                    )}
                  </article>
                ))}
              </>
            )}
            {panel === 'versions' && (
              <>
                <h2>ประวัติรุ่น</h2>
                {writable && (
                  <form
                    className="form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(version);
                    }}
                  >
                    <label>
                      ชื่อรุ่น
                      <input maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} />
                    </label>
                    <button className="btn primary">บันทึกรุ่น</button>
                  </form>
                )}
                {versions.map((v) => (
                  <article className="doc-comment" key={v.id}>
                    <strong>{v.label}</strong>
                    <p>
                      {v.createdBy} · {new Date(v.createdAt).toLocaleString('th-TH')}
                    </p>
                    {writable && (
                      <button
                        className="btn small"
                        onClick={() => {
                          void run(() => restore(v));
                        }}
                      >
                        กู้คืนรุ่นนี้
                      </button>
                    )}
                  </article>
                ))}
              </>
            )}
          </aside>
        )}
      </div>
      {doc.spaceId && writable && (
        <form
          className="row-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await docs.update(doc.id, { parentId: parent });
              updateMeta({ ...meta, doc: r.doc });
            });
          }}
        >
          <label>
            ย้ายใต้หน้า
            <select value={parent} onChange={(e) => setParent(e.target.value)}>
              <option value="">หน้าระดับบนสุด</option>
              {pages
                .filter((p) => p.id !== doc.id)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
            </select>
          </label>
          <button className="btn">ย้ายหน้า</button>
        </form>
      )}
    </section>
  );
}
