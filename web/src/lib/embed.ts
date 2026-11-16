// "Embedded" mode: the SCP Talk app opens web modules (approvals, drive, …)
// inside its own screen, which already has a title bar and tabs. The app adds
// ?embed=1 (and org=<id>) to the first URL; the flag is kept for the browser
// tab so later in-page navigation stays embedded.

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const KEY = 'scp.embed';

export function initEmbed(search: string, store: Store | null, setOrg: (id: string) => void): boolean {
  const q = new URLSearchParams(search);
  if (q.get('embed') === '1') {
    try {
      store?.setItem(KEY, '1');
    } catch {
      /* still embedded for this page */
    }
    const org = q.get('org');
    if (org) setOrg(org);
    return true;
  }
  try {
    return store?.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** sessionStorage, or null where the browser blocks it. */
export function tabStore(): Store | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}
