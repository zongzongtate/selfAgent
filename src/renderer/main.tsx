import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { ensureWorkbenchBridge } from './bridge';
import './index.css';

ensureWorkbenchBridge();

// Route-level code splitting: HUD & CommandBar only load their own lightweight chunks
// instead of parsing react-grid-layout and all main-workbench widgets (~90% smaller HUD JS!)
const WorkbenchShell = lazy(() =>
  import('./components/WorkbenchShell').then((m) => ({ default: m.WorkbenchShell }))
);
const EdgeHud = lazy(() =>
  import('./components/EdgeHud').then((m) => ({ default: m.EdgeHud }))
);
const AgyCommandBar = lazy(() =>
  import('./components/AgyCommandBar').then((m) => ({ default: m.AgyCommandBar }))
);

function resolveRoute(): 'main' | 'hud' | 'command' {
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash.startsWith('hud')) return 'hud';
  if (hash.startsWith('command')) return 'command';
  return 'main';
}

const route = resolveRoute();

if (route === 'hud' || route === 'command') {
  document.title = '';
  document.documentElement.style.background = 'transparent';
  document.documentElement.style.overflow = 'hidden';
  document.body.style.background = 'transparent';
  document.body.style.overflow = 'hidden';
  document.body.classList.remove('bg-[var(--bg-canvas)]');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Suspense fallback={null}>
      {route === 'hud' ? (
        <EdgeHud />
      ) : route === 'command' ? (
        <AgyCommandBar />
      ) : (
        <WorkbenchShell />
      )}
    </Suspense>
  </React.StrictMode>
);
