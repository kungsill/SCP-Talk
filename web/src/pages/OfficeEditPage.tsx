import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { Check, ChevronLeft, CloudOff, Loader2 } from 'lucide-react';
import { api, drive, errorMessage } from '../lib/api';
import { OFFICE_NAMES, officeAppFor, saveTarget, type OfficeApp } from '../lib/office';
import { useSession } from '../lib/session';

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
  const back = '/drive' + (folderId ? `?folder=${encodeURIComponent(folderId)}` : '');
  const [file, setFile] = useState<{ name: string; bytes: ArrayBuffer } | null>(null);
  const [installed, setInstalled] = useState<string[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<Status>({ tone: 'busy', text: 'กำลังเปิดไฟล์…' });
  const frame = useRef<HTMLIFrameElement>(null);
  const appReady = useRef(false);
  const sent = useRef(false);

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
          await drive.upload(`replace=${encodeURIComponent(id)}`, out);
        } else {
          if (!orgId) throw new Error(`บันทึกเป็น ${target.name} ไม่ได้: เปิดไฟล์นี้จากหน้าไฟล์อีกครั้ง`);
          await drive.upload(`orgId=${encodeURIComponent(orgId)}&folderId=${encodeURIComponent(folderId)}`, out);
        }
        if (id_ !== null) post({ type: 'scp-office-result', id: id_, ok: true });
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
      } else if (m.type === 'pdfcraft:failed') {
        setStatus({ tone: 'off', text: 'เปิดโปรแกรมไม่สำเร็จ: ' + String(m.error ?? '') });
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [file, id, orgId, folderId, post, sendFile, app]);

  const Icon = status.tone === 'busy' ? Loader2 : status.tone === 'ok' ? Check : status.tone === 'off' ? CloudOff : null;
  return (
    <div className="office-edit">
      <header className="office-bar">
        <Link to={back} className="icon-btn" aria-label="กลับไปหน้าไฟล์">
          <ChevronLeft size={22} aria-hidden />
        </Link>
        <div className="office-title">
          <strong>{file?.name ?? 'กำลังเปิด…'}</strong>
          {app && <span className="sbadge brand">{OFFICE_NAMES[app]}</span>}
        </div>
        <span role="status" className={'office-status ' + status.tone}>
          {Icon && <Icon size={15} aria-hidden className={status.tone === 'busy' ? 'spin' : undefined} />}
          {status.text}
        </span>
      </header>
      <div className="office-stage">
        {usable && <iframe ref={frame} src={`/office/${app}/${app === 'pdf' ? '?host=parent&author=' + encodeURIComponent(user?.displayName ?? '') : ''}`} title={OFFICE_NAMES[app!]} allow="clipboard-read; clipboard-write; fullscreen; local-fonts" />}
        {usable && !loaded && (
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
