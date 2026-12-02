import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { RequireAuth } from './App';
import { LoginPage } from './pages/LoginPage';
import { HandoffPage } from './pages/HandoffPage';
import { PublicTermsPage } from './pages/PublicTermsPage';
import { MeetingsPage } from './pages/MeetingsPage';
import { MeetingFormPage } from './pages/MeetingFormPage';
import { MeetingDetailPage } from './pages/MeetingDetailPage';
import { MeetingSiteLayout } from './pages/MeetingSiteLayout';
import { AIConnectPage, AIConsentPage } from './pages/AIConnectPage';

const MeetPage = lazy(() => import('./pages/MeetPage').then((m) => ({ default: m.MeetPage })));
const GuestMeetPage = lazy(() => import('./pages/GuestMeetPage').then((m) => ({ default: m.GuestMeetPage })));

/** The meetings-only site: the same accounts and meetings as SCP Talk, nothing else. */
export function MeetingSiteApp() {
  const preparing = <div className="center muted">กำลังเตรียมห้องประชุม…</div>;
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/handoff" element={<HandoffPage />} />
      <Route path="/terms" element={<PublicTermsPage focus="terms" />} />
      <Route path="/privacy" element={<PublicTermsPage focus="privacy" />} />
      <Route
        path="/g/:token"
        element={
          <Suspense fallback={preparing}>
            <GuestMeetPage />
          </Suspense>
        }
      />
      <Route
        path="/meet/:id"
        element={
          <RequireAuth>
            <Suspense fallback={preparing}>
              <MeetPage />
            </Suspense>
          </RequireAuth>
        }
      />
      {/* An AI app asks to read this person's meetings (OAuth consent). */}
      <Route
        path="/connect"
        element={
          <RequireAuth>
            <AIConsentPage />
          </RequireAuth>
        }
      />
      <Route
        element={
          <RequireAuth>
            <MeetingSiteLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/meetings" replace />} />
        <Route path="/meetings" element={<MeetingsPage />} />
        <Route path="/meetings/new" element={<MeetingFormPage />} />
        <Route path="/meetings/:id" element={<MeetingDetailPage />} />
        <Route path="/meetings/:id/edit" element={<MeetingFormPage />} />
        <Route path="/ai" element={<AIConnectPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/meetings" replace />} />
    </Routes>
  );
}
