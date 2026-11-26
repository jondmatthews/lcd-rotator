// Control page entry: hash routes #/now, #/slides, #/sensors, #/settings.
import { html } from 'htm/preact';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Now } from './pages/Now.ts';
import { Settings } from './pages/Settings.ts';

const PAGES: Record<string, { label: string; view: () => unknown }> = {
  now: { label: 'Now', view: Now },
  slides: { label: 'Slides', view: () => html`<div class="card muted">Slides page arrives in the next task.</div>` },
  sensors: { label: 'Sensors', view: () => html`<div class="card muted">Sensors page arrives in a later task.</div>` },
  settings: { label: 'Settings', view: Settings },
};

const current = () => (location.hash.replace(/^#\/?/, '') || 'now').split('/')[0]!;

function App() {
  const [page, setPage] = useState(current());
  useEffect(() => {
    const on = () => setPage(current());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const View = (PAGES[page] ?? PAGES.now!).view as () => unknown;
  return html`<div class="app">
    <div class="top">
      <div class="brand">LCD Rotator<small>control</small></div>
      <nav>${Object.entries(PAGES).map(([key, p]) => html`<a href=${`#/${key}`} class=${key === page ? 'on' : ''}>${p.label}</a>`)}</nav>
    </div>
    <${View} />
  </div>`;
}

render(html`<${App} />`, document.getElementById('root')!);
