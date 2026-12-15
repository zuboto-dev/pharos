import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router';
import { AppShell } from './components/AppShell';
import { AppErrorBoundary } from './components/ErrorBoundary';
import { AgentsPage } from './pages/AgentsPage';
import { BookmarksPage } from './pages/BookmarksPage';
import { CalendarPage } from './pages/CalendarPage';
import { GuidesPage } from './pages/GuidesPage';
import { NeedsYouPage } from './pages/NeedsYouPage';
import { OnboardingPage } from './pages/OnboardingPage';
import { PortfolioPage } from './pages/PortfolioPage';
import { ProjectProgressPage } from './pages/ProjectProgressPage';
import { ReportReaderPage } from './pages/ReportReaderPage';
import { ReportsLibraryPage } from './pages/ReportsLibraryPage';
import { SettingsPage } from './pages/SettingsPage';
import { WorkspaceProvider } from './state/workspace';

/** The old Tasks tab is the project map's List view now; old links land there. */
export function TasksRedirect() {
  const { projectId } = useParams();
  return <Navigate to={`/projects/${projectId ?? ''}?view=list`} replace />;
}

export function App() {
  return (
    <AppErrorBoundary>
      <WorkspaceProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<PortfolioPage />} />
              <Route path="/inbox" element={<NeedsYouPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/guides" element={<GuidesPage />} />
              <Route path="/onboarding" element={<OnboardingPage />} />
              <Route path="/bookmarks" element={<BookmarksPage />} />
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/agents" element={<AgentsPage />} />
              <Route path="/projects/:projectId" element={<ProjectProgressPage />} />
              <Route path="/projects/:projectId/tasks" element={<TasksRedirect />} />
              <Route path="/projects/:projectId/docs" element={<ReportsLibraryPage />} />
              <Route path="/projects/:projectId/docs/:docId" element={<ReportReaderPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </WorkspaceProvider>
    </AppErrorBoundary>
  );
}
