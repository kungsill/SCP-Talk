import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import './styles.css';
import { App } from './App';
import { SessionProvider } from './lib/session';
import { leaveLineBrowser } from './lib/inapp';
import { detectSite, isMeetingSite } from './lib/site';
import { MeetingSiteApp } from './MeetingSiteApp';

// A meeting link opened inside LINE: ask LINE to open it in Chrome / Safari.
leaveLineBrowser();

// Which site this is (SCP Talk or the meetings-only site) decides the routes.
void detectSite().then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter>
        <SessionProvider>{isMeetingSite() ? <MeetingSiteApp /> : <App />}</SessionProvider>
      </BrowserRouter>
    </StrictMode>,
  ),
);
