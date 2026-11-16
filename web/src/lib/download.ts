// Saving a file the page has in memory (exports, attachments, Drive files).
// In a browser this is a normal download. Inside the SCP Talk app's web view a
// blob: link cannot reach the phone's storage, so the file goes to the app.

export interface AppBridge {
  callHandler(name: string, ...args: unknown[]): Promise<unknown>;
}

/** The SCP Talk app's bridge, present only inside its web view. */
function appBridge(): AppBridge | null {
  const b = (globalThis as { flutter_inappwebview?: Partial<AppBridge> }).flutter_inappwebview;
  return b && typeof b.callHandler === 'function' ? (b as AppBridge) : null;
}

export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 120);
  return clean || 'file';
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

export async function saveBlob(blob: Blob, name: string, bridge: AppBridge | null = appBridge()): Promise<void> {
  const file = safeFileName(name);
  if (bridge) {
    await bridge.callHandler('scpDownload', file, blob.type || 'application/octet-stream', await toBase64(blob));
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
