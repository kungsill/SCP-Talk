// Bridge between an SCP Office web app (WordSCP, GridSCP, DeckSCP, PdfSCP) and
// the SCP Talk page that frames it. Loaded before the app (see boot.js).
//
// SCP Talk -> app:  {type: 'scp-office-open', name, bytes}       open this file
// app -> SCP Talk:  {type: 'scp-office-ready'}                   the app can take a file
//                   {type: 'scp-office-save', id, name, bytes}   the user saved
// SCP Talk -> app:  {type: 'scp-office-result', id, ok, error}  the save reached Drive (or not)
//
// The app never sees the user's token: SCP Talk reads and writes the file.
// Messages are accepted only from the framing page on the same origin.

const APP = location.pathname.split('/')[2];

// Thai fonts for the document text. WordSCP's web build embeds none (size budget)
// but keeps fonts the user added in IndexedDB and loads them at start, so the fonts
// in ../fonts/list.json are put there first (once; the browser keeps them). The
// other apps carry Sarabun themselves and keep no font store.
const FONT_DB = { word: 'wordcraft' }[APP];

function done(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function seedFonts() {
  if (!FONT_DB || !window.indexedDB) return;
  const list = await (await fetch('../fonts/list.json')).json();
  const open = indexedDB.open(FONT_DB, 1);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains('fonts')) open.result.createObjectStore('fonts');
  };
  const db = await done(open);
  try {
    const have = new Set(await done(db.transaction('fonts').objectStore('fonts').getAllKeys()));
    for (const file of list) {
      if (have.has(file)) continue;
      const res = await fetch('../fonts/' + encodeURIComponent(file));
      if (!res.ok) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      await done(db.transaction('fonts', 'readwrite').objectStore('fonts').put(bytes, file));
    }
  } finally {
    db.close();
  }
}

/** boot.js waits for this before starting the app (which reads the fonts once). */
export const prepared = seedFonts().catch((e) => console.warn('SCP Office: Thai fonts not added', e));

const host = window.parent !== window ? window.parent : null;
const origin = location.origin;
const waiting = new Map();
let nextId = 0;

function send(msg, transfer) {
  host.postMessage(msg, origin, transfer || []);
}

window.addEventListener('message', (e) => {
  if (!host || e.origin !== origin || e.source !== host) return;
  const m = e.data || {};
  if (m.type === 'scp-office-open' && m.bytes) {
    openFile(String(m.name || 'document'), m.bytes);
  } else if (m.type === 'scp-office-result' && waiting.has(m.id)) {
    const done = waiting.get(m.id);
    waiting.delete(m.id);
    done(m);
  }
});

/** Hands the file to the app as if it had been dropped on it. */
function openFile(name, bytes) {
  const canvas = document.querySelector('canvas');
  if (!canvas) return;
  const data = new DataTransfer();
  data.items.add(new File([bytes], name));
  for (const type of ['dragenter', 'dragover', 'drop']) {
    canvas.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  }
}

// PdfSCP has its own bridge (?host=parent, pdfcraft:* messages) that SCP Talk
// talks to directly; the others go through this one.
if (host && APP !== 'pdf') {
  // DeckSCP (and the others where the picker is missing) save by downloading a
  // blob: link; inside SCP Talk that download goes to Drive instead. The app
  // does not wait for it, so SCP Talk shows whether it was stored.
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download && this.href.startsWith('blob:')) {
      const name = this.download;
      fetch(this.href)
        .then((r) => r.arrayBuffer())
        .then((bytes) => {
          const id = ++nextId;
          waiting.set(id, () => undefined);
          send({ type: 'scp-office-save', id, name, bytes }, [bytes]);
        });
      return;
    }
    return click.call(this);
  };

  // The apps save through the browser's file picker; inside SCP Talk the
  // "file" is the Drive file, so saving sends the bytes to the framing page,
  // and counts as saved only when Drive has stored them.
  window.showSaveFilePicker = async (options) => {
    const name = (options && options.suggestedName) || 'document';
    return {
      kind: 'file',
      name,
      createWritable: async () => {
        const parts = [];
        return {
          write: async (chunk) => {
            parts.push(chunk);
          },
          abort: async () => {
            parts.length = 0;
          },
          close: async () => {
            const bytes = await new Blob(parts).arrayBuffer();
            const id = ++nextId;
            const result = await new Promise((resolve) => {
              waiting.set(id, resolve);
              send({ type: 'scp-office-save', id, name, bytes }, [bytes]);
            });
            if (!result.ok) throw new Error(result.error || 'บันทึกไม่สำเร็จ');
          },
        };
      },
    };
  };

  // Ready once the app has replaced its loading message.
  const ready = () => send({ type: 'scp-office-ready' });
  const loading = () => document.querySelector('[id$="_loading"]');
  const watch = new MutationObserver(() => {
    if (!loading()) {
      watch.disconnect();
      ready();
    }
  });
  window.addEventListener('DOMContentLoaded', () => {
    if (!loading()) ready();
    else watch.observe(document.body, { childList: true });
  });
}
