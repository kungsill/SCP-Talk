import { serverInfoOnce } from './features';

// One web app, two addresses: SCP Talk (everything) and the meetings-only site
// (e.g. meeting.kpsnana.com) that people connect their own AI apps to. The
// server tells which address the page was opened on.

let site: 'talk' | 'meeting' = 'talk';
let meetingUrl = '';
let talkUrl = '';

/** Ask the server once, before the first render (gives up after a few seconds). */
export async function detectSite(): Promise<void> {
  const info = await Promise.race([serverInfoOnce(), new Promise<null>((r) => setTimeout(() => r(null), 4000))]);
  site = info?.site === 'meeting' ? 'meeting' : 'talk';
  meetingUrl = info?.meetingUrl ?? '';
  talkUrl = info?.webUrl ?? '';
  if (site === 'meeting') document.title = 'SCP Meeting';
}

export const isMeetingSite = () => site === 'meeting';
/** The meeting site's address, '' when the server has none. */
export const meetingSiteUrl = () => meetingUrl;
/** SCP Talk's own address (ThaID sign-in always goes through it). */
export const talkSiteUrl = () => talkUrl || (site === 'talk' ? location.origin : '');
