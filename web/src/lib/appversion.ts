// A tab left open (a phone keeps SCP Talk open for days) runs the web app it
// loaded. After an update it asks the server's page which build it loads now.

const BUILD = /\/assets\/(index-[\w-]+\.js)/;

/** The build a page loads ("index-BV8G_TM8.js"), or null (the dev server). */
export function buildOf(html: string): string | null {
  return BUILD.exec(html)?.[1] ?? null;
}

/** The server's page loads a different build than the running one. */
export function isNewer(running: string | null, html: string): boolean {
  const now = buildOf(html);
  return !!running && !!now && now !== running;
}

/** The build this tab is running. */
export function runningBuild(): string | null {
  const s = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  return s ? buildOf(s.src) : null;
}

/** Ask the server whether a newer build is out (false when it cannot tell). */
export async function newBuildOut(running = runningBuild()): Promise<boolean> {
  if (!running) return false;
  try {
    const r = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
    return r.ok && isNewer(running, await r.text());
  } catch {
    return false;
  }
}
