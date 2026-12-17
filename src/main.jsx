import React from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import {
  applyAnalyticsExclusionFromUrl,
  scheduleAnalyticsInitialization,
} from './analytics.js';
import './styles/global.css';

applyAnalyticsExclusionFromUrl();

const rootElement = document.getElementById('root');
const projectDetailSnapshotPaths = new Set([
  '/ai-chat',
  '/resume',
  '/projects',
  '/projects/instagram-automation',
  '/projects/neuroscience-research',
  '/projects/personal-website-ai-assistant',
  '/projects/product-management-data-ai',
  '/projects/twitter-automation',
]);
function saveProjectDetailSnapshot() {
  const normalizedPathname =
    window.location.pathname.replace(/\/+$/, '') || '/';

  if (!rootElement || !projectDetailSnapshotPaths.has(normalizedPathname)) {
    return;
  }

  try {
    sessionStorage.setItem(
      `project-detail-snapshot:${normalizedPathname}`,
      JSON.stringify({
        html: rootElement.innerHTML,
        version: 'project-detail-refresh-v118',
      }),
    );
  } catch {
    // If session storage is unavailable or full, fall back to normal rendering.
  }
}

const app = (
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);

// The server only ships pre-rendered markup matching the client's first
// render for these paths; every other path (home's own pre-render included
// as a fallback shell) must do a plain client render instead of hydrating,
// or React throws a hydration mismatch when the matched route differs.
const prerenderedPaths = new Set([
  '/',
  '/ai-chat',
  '/resume',
  '/projects',
  '/projects/instagram-automation',
  '/projects/neuroscience-research',
  '/projects/personal-website-ai-assistant',
  '/projects/product-management-data-ai',
  '/projects/twitter-automation',
]);
const entryPathname = window.location.pathname.replace(/\/+$/, '') || '/';

if (rootElement.hasChildNodes() && prerenderedPaths.has(entryPathname)) {
  hydrateRoot(rootElement, app);
} else {
  rootElement.innerHTML = '';
  createRoot(rootElement).render(app);
}

window.addEventListener('pagehide', saveProjectDetailSnapshot);
scheduleAnalyticsInitialization();
