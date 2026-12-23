import React from 'react';
import ReactDOM from 'react-dom/client';
import { AgyCommandBar } from './components/AgyCommandBar';
import { EdgeHud } from './components/EdgeHud';
import { WorkbenchShell } from './components/WorkbenchShell';
import './index.css';

function resolveRoute(): 'main' | 'hud' | 'command' {
  const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (hash.startsWith('hud')) return 'hud';
  if (hash.startsWith('command')) return 'command';
  return 'main';
}

const route = resolveRoute();

if (route === 'hud' || route === 'command') {
  document.documentElement.style.background = 'transparent';
  document.body.style.background = 'transparent';
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {route === 'hud' ? (
      <EdgeHud />
    ) : route === 'command' ? (
      <AgyCommandBar />
    ) : (
      <WorkbenchShell />
    )}
  </React.StrictMode>
);
