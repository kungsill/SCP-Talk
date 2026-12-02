import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { readSheets, readSlides, releaseSlides, safeHref, viewKindFor, type Sheet, type Slide } from '../lib/officeview';

/**
 * The reading view of a Word / Excel / PowerPoint file on a phone: text that
 * fits the screen, scrolls and zooms like a web page, and opens in a moment
 * (no SCP Office app to download).
 */
export function OfficeReader({ name, bytes }: { name: string; bytes: ArrayBuffer }) {
  const kind = viewKindFor(name);
  if (kind === 'docx') return <WordReader bytes={bytes} />;
  if (kind === 'sheet') return <SheetReader bytes={bytes} />;
  if (kind === 'slides') return <SlideReader bytes={bytes} />;
  if (kind === 'text') return <pre className="oread-text">{new TextDecoder().decode(bytes)}</pre>;
  return <p className="oread-msg">เปิดอ่านไฟล์ชนิดนี้บนมือถือไม่ได้ เปิดบนคอมพิวเตอร์ หรือดาวน์โหลดไปเปิดด้วยแอปในเครื่อง</p>;
}

function Opening({ error }: { error: string }) {
  return error ? (
    <p className="oread-msg error">อ่านไฟล์ไม่สำเร็จ: {error}</p>
  ) : (
    <p className="oread-msg">
      <Loader2 size={18} className="spin" aria-hidden /> กำลังเปิดไฟล์…
    </p>
  );
}

function WordReader({ bytes }: { bytes: ArrayBuffer }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'busy' | 'ok' | string>('busy');
  useEffect(() => {
    let live = true;
    const el = box.current;
    if (!el) return;
    void import('docx-preview')
      .then(({ renderAsync }) =>
        renderAsync(new Blob([bytes]), el, undefined, {
          className: 'docx',
          inWrapper: false,
          ignoreWidth: true, // text flows to the phone's width instead of an A4 page
          ignoreHeight: true,
          breakPages: false,
          ignoreLastRenderedPageBreak: true,
          renderFooters: false,
          renderFootnotes: true,
          useBase64URL: true,
        }),
      )
      .then(() => {
        if (!live) return;
        fitIndents(el);
        // Only web, mail and in-document links stay clickable.
        el.querySelectorAll('a').forEach((a) => {
          const href = a.getAttribute('href');
          if (!safeHref(href)) a.removeAttribute('href');
          else if (!href!.startsWith('#')) {
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
          }
        });
        setState('ok');
      })
      .catch((e) => live && setState(e instanceof Error ? e.message : 'ไฟล์เสียหรือไม่ใช่ .docx'));
    return () => {
      live = false;
      el.replaceChildren();
    };
  }, [bytes]);
  return (
    <>
      {state !== 'ok' && <Opening error={state === 'busy' ? '' : state} />}
      <div ref={box} className="oread-word" data-testid="office-reader-word" />
    </>
  );
}

/**
 * Indents made for an A4 page (a signature block 9 cm in) would leave one
 * letter per line on a phone: deep ones shrink to a share of the screen.
 */
function fitIndents(root: HTMLElement) {
  const width = root.clientWidth || window.innerWidth;
  const most = width * 0.35;
  root.querySelectorAll<HTMLElement>('p, div, li, td').forEach((e) => {
    const cs = getComputedStyle(e);
    for (const side of ['marginLeft', 'paddingLeft', 'marginRight', 'paddingRight'] as const) {
      if (parseFloat(cs[side]) > most) e.style[side] = '35%';
    }
    if (Math.abs(parseFloat(cs.textIndent)) > width * 0.25) e.style.textIndent = '2em';
  });
}

const colName = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

function SheetReader({ bytes }: { bytes: ArrayBuffer }) {
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [error, setError] = useState('');
  const [at, setAt] = useState(0);
  useEffect(() => {
    let live = true;
    readSheets(bytes)
      .then((s) => live && setSheets(s))
      .catch((e) => live && setError(e instanceof Error ? e.message : 'อ่านไฟล์ไม่ได้'));
    return () => {
      live = false;
    };
  }, [bytes]);
  if (!sheets) return <Opening error={error} />;
  const sheet = sheets[at];
  return (
    <div className="oread-sheet">
      {sheets.length > 1 && (
        <div className="oread-tabs" role="tablist" aria-label="ชีต">
          {sheets.map((s, i) => (
            <button key={i} role="tab" aria-selected={i === at} className={i === at ? 'on' : ''} onClick={() => setAt(i)}>
              {s.name}
            </button>
          ))}
        </div>
      )}
      {!sheet || sheet.rows.length === 0 ? (
        <p className="oread-msg">ชีตนี้ว่าง</p>
      ) : (
        <div className="oread-grid">
          <table aria-label={sheet.name}>
            <thead>
              <tr>
                <th />
                {sheet.rows[0].map((_, i) => (
                  <th key={i}>{colName(i)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((r, n) => (
                <tr key={n}>
                  <th>{n + 1}</th>
                  {r.map((c, i) => (
                    <td key={i} className={/^-?[\d,]+(\.\d+)?%?$/.test(c) ? 'num' : undefined}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sheet?.cut && <p className="muted small oread-note">แสดง {sheet.rows.length.toLocaleString()} แถวแรก ดูทั้งหมดบนคอมพิวเตอร์</p>}
    </div>
  );
}

function SlideReader({ bytes }: { bytes: ArrayBuffer }) {
  const [slides, setSlides] = useState<Slide[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    let got: Slide[] = [];
    readSlides(bytes)
      .then((s) => {
        got = s;
        if (live) setSlides(s);
        else releaseSlides(s);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : 'อ่านไฟล์ไม่ได้'));
    return () => {
      live = false;
      releaseSlides(got);
    };
  }, [bytes]);
  if (!slides) return <Opening error={error} />;
  if (!slides.length) return <p className="oread-msg">ไฟล์นี้ไม่มีสไลด์</p>;
  return (
    <div className="oread-slides">
      <p className="muted small oread-note">แสดงข้อความและรูปของแต่ละสไลด์ (หน้าตาจริงดูบนคอมพิวเตอร์)</p>
      {slides.map((s, i) => (
        <section key={i} className="oread-slide" aria-label={`สไลด์ ${i + 1}`}>
          <span className="oread-slide-no">
            สไลด์ {i + 1} / {slides.length}
          </span>
          {s.title && <h3>{s.title}</h3>}
          {s.lines.length > 0 && (
            <ul>
              {s.lines.map((l, n) => (
                <li key={n}>{l}</li>
              ))}
            </ul>
          )}
          {s.images.map((src, n) => (
            <img key={n} src={src} alt={`รูปในสไลด์ ${i + 1}`} loading="lazy" />
          ))}
          {!s.title && !s.lines.length && !s.images.length && <p className="muted small">(สไลด์ไม่มีข้อความ)</p>}
        </section>
      ))}
    </div>
  );
}
