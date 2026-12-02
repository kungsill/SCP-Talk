import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { BookOpen, Check, ChevronLeft, CloudOff, Download, Loader2, PencilLine, Users } from 'lucide-react';
import { api, drive, errorMessage } from '../lib/api';
import { OFFICE_NAMES, editorsText, officeAppFor, saveTarget, type OfficeApp } from '../lib/office';
import { useSession } from '../lib/session';
import { phoneScreen, viewKindFor } from '../lib/officeview';
import { saveBlob } from '../lib/download';
import { OfficeReader } from './OfficeReader';
import { PdfViewer } from './PdfViewer';

type Status = { tone: 'busy' | 'ok' | 'off' | 'idle'; text: string };

/**
 * Edits a Drive file in an SCP Office web app (WordSCP, GridSCP, DeckSCP,
 * PdfSCP) framed from /office/<app>/. This page reads the file and stores each
 * save as a new version; the app gets the bytes through postMessage and never
 * sees the user's token (bridge: tools/office/scp-office.js).
 */
export function OfficeEditPage() {
  const { id = '' } = useParams();
  const { user } = useSession();
  const [params] = useSearchParams();
  const orgId = params.get('org') ?? '';
  const folderId = params.get('folder') ?? '';
  // Opened from "เอกสารใหม่" goes back there; otherwise to the Drive folder.
  const back = params.get('from') === 'docs' ? '/docs' : '/drive' + (folderId ? `?folder=${encodeURIComponent(folderId)}` : '');
  const [file, setFile] = useState<{ name: string; bytes: ArrayBuffer } | null>(null);
  const [installed, setInstalled] = useState<string[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<Status>({ tone: 'busy', text: 'กำลังเปิดไฟล์…' });
  const [dirty, setDirty] = useState(false);
  const [others, setOthers] = useState<{ name: string }[]>([]);
  const frame = useRef<HTMLIFrameElement>(null);
  const appReady = useRef(false);
  const sent = useRef(false);
  /** The version this copy is based on, to warn before saving over someone else's save. */
  const baseVersion = useRef(0);
  const navigate = useNavigate();
  // Phones open the reading view (fits the screen, no app download); the editor is one tap away.
  const [reading, setReading] = useState(phoneScreen);
  const readKind = file ? (/\.pdf$/i.test(file.name) ? 'pdf' : viewKindFor(file.name)) : null;
  const read = reading && (!file || !!readKind);

  useEffect(() => {
    drive
      .open(id)
      .then(setFile)
      .catch((e) => setStatus({ tone: 'off', text: errorMessage(e) }));
    api
      .serverInfo()
      .then((i) => setInstalled(i.officeApps ?? []))
      .catch(() => setInstalled([]));
  }, [id]);

  // Say we have the file open (every half minute while the editor is open) and see who else has.
  useEffect(() => {
    if (read) return;
    let live = true;
    const beat = () =>
      drive
        .editing(id)
        .then((r) => {
          if (!live) return;
          setOthers(r.editors);
          if (!baseVersion.current) baseVersion.current = r.versionNo;
        })
        .catch(() => undefined);
    void beat();
    const t = setInterval(beat, 30_000);
    return () => {
      live = false;
      clearInterval(t);
      drive.leaveEditing(id).catch(() => undefined);
    };
  }, [id, read]);

  // Closing the tab or reloading with unsaved work asks first.
  useEffect(() => {
    if (!dirty) return;
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

  const app: OfficeApp | null = file ? officeAppFor(file.name) : null;
  const usable = !!app && !!installed?.includes(app);
  useEffect(() => {
    if (file && installed && !usable) setStatus({ tone: 'off', text: 'ยังไม่มีโปรแกรมสำหรับเปิดไฟล์ชนิดนี้บนเซิร์ฟเวอร์' });
  }, [file, installed, usable]);

  const post = useCallback((msg: unknown, transfer: Transferable[] = []) => {
    frame.current?.contentWindow?.postMessage(msg, location.origin, transfer);
  }, []);

  const sendFile = useCallback(() => {
    if (!appReady.current || !file || sent.current) return;
    sent.current = true;
    const copy = file.bytes.slice(0);
    // PdfSCP has its own bridge (pdfcraft:*); the others use scp-office.js.
    post({ type: app === 'pdf' ? 'pdfcraft:open' : 'scp-office-open', name: file.name, bytes: copy }, [copy]);
    setLoaded(true);
    setStatus({ tone: 'idle', text: 'แก้ไขแล้วกด บันทึก (Ctrl+S) เพื่อเก็บเป็นรุ่นใหม่' });
  }, [file, post, app]);

  useEffect(sendFile, [sendFile]);

  useEffect(() => {
    async function save(id_: number | null, savedName: string, bytes: ArrayBuffer) {
      if (!file) return;
      const target = saveTarget(file.name, savedName);
      setStatus({ tone: 'busy', text: 'กำลังบันทึก…' });
      try {
        const out = new File([bytes], target.name);
        if (target.replace) {
          // Someone saved a newer version while this copy was open: ask before replacing it.
          const now = await drive.editing(id);
          setOthers(now.editors);
          if (
            baseVersion.current &&
            now.versionNo > baseVersion.current &&
            !window.confirm(
              `มีคนบันทึกรุ่นใหม่ของไฟล์นี้ระหว่างที่คุณแก้ (รุ่น ${now.versionNo}) ถ้าบันทึกต่อ งานของคุณจะเป็นรุ่นล่าสุดแทน — รุ่นของอีกคนยังเรียกคืนได้จากปุ่ม "รุ่น" บันทึกต่อหรือไม่?`,
            )
          ) {
            throw new Error('ยกเลิกแล้ว ยังไม่ได้บันทึกทับรุ่นใหม่');
          }
          await drive.upload(`replace=${encodeURIComponent(id)}`, out);
          baseVersion.current = (await drive.editing(id)).versionNo;
        } else {
          if (!orgId) throw new Error(`บันทึกเป็น ${target.name} ไม่ได้: เปิดไฟล์นี้จากหน้าไฟล์อีกครั้ง`);
          await drive.upload(`orgId=${encodeURIComponent(orgId)}&folderId=${encodeURIComponent(folderId)}`, out);
        }
        if (id_ !== null) post({ type: 'scp-office-result', id: id_, ok: true });
        setDirty(false);
        const time = new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
        setStatus({ tone: 'ok', text: target.replace ? `บันทึกเป็นรุ่นใหม่แล้ว ${time} น.` : `บันทึกเป็นไฟล์ใหม่ ${target.name} แล้ว` });
      } catch (e) {
        const msg = errorMessage(e);
        if (id_ !== null) post({ type: 'scp-office-result', id: id_, ok: false, error: msg });
        setStatus({ tone: 'off', text: 'บันทึกไม่สำเร็จ: ' + msg });
      }
    }
    function onMessage(e: MessageEvent) {
      if (e.origin !== location.origin || !frame.current || e.source !== frame.current.contentWindow) return;
      const m = e.data ?? {};
      const pdf = app === 'pdf';
      if (m.type === (pdf ? 'pdfcraft:ready' : 'scp-office-ready')) {
        appReady.current = true;
        sendFile();
      } else if (m.type === 'scp-office-save' && m.bytes instanceof ArrayBuffer) {
        void save(Number(m.id), String(m.name ?? ''), m.bytes);
      } else if (m.type === 'pdfcraft:save' && m.bytes instanceof ArrayBuffer) {
        void save(null, String(m.name ?? ''), m.bytes);
      } else if (m.type === 'scp-office-dirty' || m.type === 'pdfcraft:dirty') {
        setDirty(!!m.dirty);
      } else if (m.type === 'pdfcraft:failed') {
        setStatus({ tone: 'off', text: 'เปิดโปรแกรมไม่สำเร็จ: ' + String(m.error ?? '') });
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [file, id, orgId, folderId, post, sendFile, app]);

  // Unsaved work shows unless a save is under way or something failed.
  const shown: Status & { warn?: boolean } = dirty && status.tone !== 'busy' && status.tone !== 'off' ? { tone: 'idle', text: 'มีการแก้ไขที่ยังไม่ได้บันทึก (Ctrl+S)', warn: true } : status;
  const download = () => file && void saveBlob(new Blob([file.bytes]), file.name);
  const Icon = shown.warn ? PencilLine : shown.tone === 'busy' ? Loader2 : shown.tone === 'ok' ? Check : shown.tone === 'off' ? CloudOff : null;
  return (
    <div className="office-edit">
      <header className="office-bar">
        <Link
          to={back}
          className="icon-btn"
          aria-label={params.get('from') === 'docs' ? 'กลับไปหน้าเอกสาร' : 'กลับไปหน้าไฟล์'}
          onClick={(e) => {
            if (dirty && !window.confirm('มีการแก้ไขที่ยังไม่ได้บันทึก ออกจากหน้านี้หรือไม่? งานที่ยังไม่บันทึกจะหายไป')) e.preventDefault();
          }}
        >
          <ChevronLeft size={22} aria-hidden />
        </Link>
        <div className="office-title">
          <strong>{file?.name ?? 'กำลังเปิด…'}</strong>
          {app && <span className="sbadge brand">{OFFICE_NAMES[app]}</span>}
        </div>
        {read ? (
          <>
            {status.tone === 'off' && (
              <span role="status" className="office-status off">
                <CloudOff size={15} aria-hidden /> {status.text}
              </span>
            )}
            {file && (
              <button type="button" className="icon-btn" aria-label="ดาวน์โหลด" title="ดาวน์โหลด" onClick={download}>
                <Download size={18} aria-hidden />
              </button>
            )}
            {usable && readKind !== 'pdf' && (
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  if (window.confirm(`เปิดใน ${OFFICE_NAMES[app!]} เพื่อแก้ไข?\n\nโปรแกรมแก้ไขออกแบบสำหรับคอมพิวเตอร์และแท็บเล็ต บนมือถือปุ่มจะเล็ก ครั้งแรกดาวน์โหลดประมาณ 10-18 MB`)) setReading(false);
                }}
              >
                <PencilLine size={15} aria-hidden /> แก้ไข
              </button>
            )}
          </>
        ) : (
          <>
            <span role="status" className={'office-status ' + (shown.warn ? 'warn' : shown.tone)}>
              {Icon && <Icon size={15} aria-hidden className={shown.tone === 'busy' ? 'spin' : undefined} />}
              {shown.text}
            </span>
            {phoneScreen() && readKind && readKind !== 'pdf' && (
              <button
                type="button"
                className="icon-btn"
                aria-label="กลับไปโหมดอ่าน"
                title="โหมดอ่าน"
                onClick={() => {
                  if (dirty && !window.confirm('มีการแก้ไขที่ยังไม่ได้บันทึก กลับไปโหมดอ่านหรือไม่? งานที่ยังไม่บันทึกจะหายไป')) return;
                  setDirty(false);
                  sent.current = false;
                  appReady.current = false;
                  setLoaded(false);
                  setReading(true);
                }}
              >
                <BookOpen size={18} aria-hidden />
              </button>
            )}
          </>
        )}
      </header>
      {!read && others.length > 0 && (
        <div className="office-others" role="note">
          <Users size={16} aria-hidden />
          <span>
            <strong>{editorsText(others)}</strong> กำลังเปิดไฟล์นี้อยู่ — ถ้าบันทึกทั้งคู่ งานที่บันทึกทีหลังจะเป็นรุ่นล่าสุด (รุ่นก่อนหน้าเรียกคืนได้)
          </span>
        </div>
      )}
      <div className={'office-stage' + (read ? ' reading' : '')}>
        {read && file && readKind && readKind !== 'pdf' && <OfficeReader name={file.name} bytes={file.bytes} />}
        {read && file && readKind === 'pdf' && <PdfViewer name={file.name} load={async () => new Blob([file.bytes], { type: 'application/pdf' })} onClose={() => navigate(back)} onDownload={download} />}
        {read && !file && status.tone !== 'off' && (
          <div className="office-loading">
            <Loader2 size={28} className="spin" aria-hidden />
            <p>กำลังเปิดไฟล์…</p>
          </div>
        )}
        {usable && !read && <iframe ref={frame} src={`/office/${app}/${app === 'pdf' ? '?host=parent&author=' + encodeURIComponent(user?.displayName ?? '') : ''}`} title={OFFICE_NAMES[app!]} allow="clipboard-read; clipboard-write; fullscreen; local-fonts" />}
        {usable && !read && !loaded && (
          <div className="office-loading">
            <Loader2 size={28} className="spin" aria-hidden />
            <p>กำลังโหลด {OFFICE_NAMES[app!]}…</p>
            <p className="muted small">ครั้งแรกดาวน์โหลดประมาณ 18 MB ครั้งต่อไปเปิดได้ทันที</p>
          </div>
        )}
      </div>
    </div>
  );
}
