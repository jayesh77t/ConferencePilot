import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ConferenceProvider } from './context/ConferenceContext';
import { ToastProvider } from './context/ToastContext';
import WorkspaceLayout from './layouts/WorkspaceLayout';

const LandingPage = lazy(() => import('./pages/LandingPage'));
const OverviewPage = lazy(() => import('./pages/OverviewPage'));
const CreateConferencePage = lazy(() => import('./pages/CreateConferencePage'));
const AgentWorkspacePage = lazy(() => import('./pages/AgentWorkspacePage'));
const SchedulePage = lazy(() => import('./pages/SchedulePage'));
const TracksPage = lazy(() => import('./pages/TracksPage'));
const SpeakersPage = lazy(() => import('./pages/SpeakersPage'));
const RoomsPage = lazy(() => import('./pages/RoomsPage'));
const RegistrationPage = lazy(() => import('./pages/RegistrationPage'));
const WorkshopsPage = lazy(() => import('./pages/WorkshopsPage'));
const BudgetPage = lazy(() => import('./pages/BudgetPage'));
const TasksPage = lazy(() => import('./pages/TasksPage'));
const RisksPage = lazy(() => import('./pages/RisksPage'));
const ReportsPage = lazy(() => import('./pages/ReportsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="space-y-4 p-6 animate-pulse"
    >
      <span className="sr-only">Loading module...</span>
      <div className="h-7 w-56 rounded-lg bg-[#E6DFD3] dark:bg-[#312B26]" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="h-24 rounded-xl bg-[#F4EFE6] dark:bg-[#1E1B18] border border-[#E6DFD3] dark:border-[#312B26]" />
        <div className="h-24 rounded-xl bg-[#F4EFE6] dark:bg-[#1E1B18] border border-[#E6DFD3] dark:border-[#312B26]" />
        <div className="h-24 rounded-xl bg-[#F4EFE6] dark:bg-[#1E1B18] border border-[#E6DFD3] dark:border-[#312B26]" />
        <div className="h-24 rounded-xl bg-[#F4EFE6] dark:bg-[#1E1B18] border border-[#E6DFD3] dark:border-[#312B26]" />
      </div>
      <div className="h-64 rounded-xl bg-[#F4EFE6] dark:bg-[#1E1B18] border border-[#E6DFD3] dark:border-[#312B26]" />
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <ConferenceProvider>
        <BrowserRouter>
          <ErrorBoundary>
            <Suspense fallback={<RouteLoadingFallback />}>
              <Routes>
                <Route path="/" element={<LandingPage />} />
                <Route path="/app" element={<WorkspaceLayout />}>
                  <Route index element={<Navigate to="/app/overview" replace />} />
                  <Route path="overview" element={<OverviewPage />} />
                  <Route path="create" element={<CreateConferencePage />} />
                  <Route path="agents" element={<AgentWorkspacePage />} />
                  <Route path="schedule" element={<SchedulePage />} />
                  <Route path="tracks" element={<TracksPage />} />
                  <Route path="speakers" element={<SpeakersPage />} />
                  <Route path="rooms" element={<RoomsPage />} />
                  <Route path="registration" element={<RegistrationPage />} />
                  <Route path="workshops" element={<WorkshopsPage />} />
                  <Route path="budget" element={<BudgetPage />} />
                  <Route path="tasks" element={<TasksPage />} />
                  <Route path="risks" element={<RisksPage />} />
                  <Route path="reports" element={<ReportsPage />} />
                  <Route path="settings" element={<SettingsPage />} />
                </Route>
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </BrowserRouter>
      </ConferenceProvider>
    </ToastProvider>
  );
}
