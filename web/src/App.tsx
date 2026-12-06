import { Spinner } from '@radix-ui/themes';
import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { WorkspaceShell } from './components/WorkspaceShell';
import { ImportsPage } from './pages/imports/ImportsPage';

const ImportDetailPage = lazy(() =>
  import('./pages/import-detail/ImportDetailPage').then(
    ({ ImportDetailPage }) => ({ default: ImportDetailPage }),
  ),
);

export function App() {
  return (
    <BrowserRouter>
      <WorkspaceShell>
        <Routes>
          <Route path="/" element={<ImportsPage />} />
          <Route
            path="/imports/:id"
            element={
              <Suspense
                fallback={<Spinner aria-label="Loading import details" />}
              >
                <ImportDetailPage />
              </Suspense>
            }
          />
        </Routes>
      </WorkspaceShell>
    </BrowserRouter>
  );
}
