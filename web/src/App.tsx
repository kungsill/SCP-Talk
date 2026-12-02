import { Navigate, Route, Routes, useLocation } from 'react-router';
import { lazy, Suspense, type ReactNode } from 'react';
import { useSession } from './lib/session';
import { Layout } from './pages/Layout';
import { LoginPage } from './pages/LoginPage';
import { HandoffPage } from './pages/HandoffPage';
import { PublicTermsPage } from './pages/PublicTermsPage';
import { MeetingsPage } from './pages/MeetingsPage';
import { MeetingFormPage } from './pages/MeetingFormPage';
import { MeetingDetailPage } from './pages/MeetingDetailPage';
import { OrgPage } from './pages/OrgPage';
import { StatsPage } from './pages/StatsPage';
import { ChatsPage } from './pages/ChatsPage';
import { ContactsPage } from './pages/ContactsPage';
import { AttendancePage } from './pages/AttendancePage';
import { TasksPage } from './pages/TasksPage';
import { DrivePage } from './pages/DrivePage';
import { OfficeEditPage } from './pages/OfficeEditPage';
import { DocsPage, WikiSpacePage } from './pages/DocsPage';
import { TrainingPage } from './pages/TrainingPage';
import { FormsPage, FormBuilderPage, FormDetailPage } from './pages/FormsPage';
import { MePage } from './pages/MePage';
import { NotifyConsentPage, NotifyPage } from './pages/NotifyPage';
import { NotifyAdminPage } from './pages/NotifyAdminPage';
import { AssistantAdminPage } from './pages/AssistantAdminPage';
import { BotsPage } from './pages/BotsPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { ForcedPasswordPage } from './pages/ForcedPasswordPage';
import { AdminPage } from './pages/AdminPage';
import { AnnouncementsPage } from './pages/AnnouncementsPage';
import { Loading } from './pages/Loading';
const DocEditorPage = lazy(() => import('./pages/DocEditorPage').then(m => ({default:m.DocEditorPage})));
import { ApprovalDetailPage, ApprovalsPage, ApprovalTemplatesPage, NewApprovalPage } from './pages/ApprovalsPage';
// The media SDK is large; load it only when entering a room.
const MeetPage = lazy(() => import('./pages/MeetPage').then((m) => ({ default: m.MeetPage })));
const GuestMeetPage = lazy(() => import('./pages/GuestMeetPage').then((m) => ({ default: m.GuestMeetPage })));
const CallPage = lazy(() => import('./pages/CallPage').then((m) => ({ default: m.CallPage })));

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready } = useSession();
  const loc = useLocation();
  if (!ready) return <Loading />;
  if (!user) return <Navigate to={'/login?next=' + encodeURIComponent(loc.pathname + loc.search)} replace />;
  // Imported staff set their own password before anything else.
  if (user.mustChangePassword) return <ForcedPasswordPage />;
  return <>{children}</>;
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/handoff" element={<HandoffPage />} />
      {/* Public: no sign-in (linked from ThaID registration and the login page). */}
      <Route path="/terms" element={<PublicTermsPage focus="terms" />} />
      <Route path="/privacy" element={<PublicTermsPage focus="privacy" />} />
      {/* Guests from outside: no sign-in. */}
      <Route
        path="/g/:token"
        element={
          <Suspense fallback={<div className="center muted">กำลังเตรียมห้องประชุม…</div>}>
            <GuestMeetPage />
          </Suspense>
        }
      />
      <Route
        path="/call/:id"
        element={
          <RequireAuth>
            <Suspense fallback={<div className="call-page" />}>
              <CallPage />
            </Suspense>
          </RequireAuth>
        }
      />
      <Route
        path="/edit/:id"
        element={
          <RequireAuth>
            <OfficeEditPage />
          </RequireAuth>
        }
      />
      <Route
        path="/meet/:id"
        element={
          <RequireAuth>
            <Suspense fallback={<div className="center muted">กำลังเตรียมห้องประชุม…</div>}>
              <MeetPage />
            </Suspense>
          </RequireAuth>
        }
      />
      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/chats" replace />} />
        <Route path="/chats" element={<ChatsPage />} />
        <Route path="/chats/:id" element={<ChatsPage />} />
        <Route path="/contacts" element={<ContactsPage />} />
        <Route path="/approvals" element={<ApprovalsPage />} />
        <Route path="/attendance" element={<AttendancePage />} />
        <Route path="/attendance/admin" element={<AttendancePage manage />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/drive" element={<DrivePage />} />
        <Route path="/docs" element={<DocsPage />} />
        <Route path="/docs/:id" element={<Suspense fallback={<p>กำลังโหลดเอกสาร…</p>}><DocEditorPage /></Suspense>} />
        <Route path="/wiki" element={<DocsPage wiki />} />
        <Route path="/wiki/training" element={<TrainingPage />} />
        <Route path="/wiki/:id" element={<WikiSpacePage />} />
        <Route path="/forms" element={<FormsPage />} />
        <Route path="/forms/new" element={<FormBuilderPage />} />
        <Route path="/forms/:id/edit" element={<FormBuilderPage />} />
        <Route path="/forms/:id" element={<FormDetailPage />} />
        <Route path="/approvals/templates" element={<ApprovalTemplatesPage />} />
        <Route path="/approvals/new/:tid" element={<NewApprovalPage />} />
        <Route path="/approvals/:id" element={<ApprovalDetailPage />} />
        <Route path="/meetings" element={<MeetingsPage />} />
        <Route path="/meetings/new" element={<MeetingFormPage />} />
        <Route path="/meetings/:id" element={<MeetingDetailPage />} />
        <Route path="/meetings/:id/edit" element={<MeetingFormPage />} />
        <Route path="/org" element={<OrgPage />} />
        <Route path="/stats" element={<StatsPage />} />
        <Route path="/work" element={<WorkbenchPage />} />
        <Route path="/me" element={<MePage />} />
        <Route path="/notify" element={<NotifyPage />} />
        <Route path="/notify/admin" element={<NotifyAdminPage />} />
        <Route path="/assistant/admin" element={<AssistantAdminPage />} />
        <Route path="/bots" element={<BotsPage />} />
        <Route path="/bots/admin" element={<BotsPage manage />} />
        <Route path="/notify/connect/:code" element={<NotifyConsentPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/announcements" element={<AnnouncementsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
