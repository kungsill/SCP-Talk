// Meetings opened inside the LINE app: LINE's own browser often cannot use the
// microphone or camera, so meeting pages are sent on to the phone's browser
// (Chrome / Safari). LINE opens a link with openExternalBrowser=1 outside.

/** The browser inside the LINE app ("... Line/13.20.0" in its user agent). */
export const isLineBrowser = (ua: string) => /\bLine\/\d/.test(ua);

/** The same address, marked for LINE to open in the phone's own browser. */
export function externalBrowserUrl(href: string): string {
  const u = new URL(href);
  u.searchParams.set('openExternalBrowser', '1');
  return u.toString();
}

const meetingPage = (path: string) => /^\/(meet|g)\//.test(path);

/**
 * Before the app starts: a meeting page opened in LINE asks LINE (once per
 * page and tab) to open it in the phone's browser instead. If LINE does not,
 * the page shows how to do it by hand.
 */
export function leaveLineBrowser() {
  try {
    if (!isLineBrowser(navigator.userAgent) || !meetingPage(location.pathname)) return;
    if (new URLSearchParams(location.search).has('openExternalBrowser')) return;
    const key = 'scp.leftLine:' + location.pathname;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    location.replace(externalBrowserUrl(location.href));
  } catch {
    /* stay: the page explains */
  }
}
