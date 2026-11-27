// Control page entry: hash routes #/now, #/slides, #/videos, #/themes, #/sensors, #/settings.
import { html } from 'htm/preact';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Now } from './pages/Now.ts';
import { Settings } from './pages/Settings.ts';
import { Slides } from './pages/Slides.ts';
import { Sensors } from './pages/Sensors.ts';
import { Themes } from './pages/Themes.ts';
import { Videos } from './pages/Videos.ts';
import { Mark } from './icons.ts';

const PAGES: Record<string, { label: string; view: (props: {}) => unknown }> = {
  now: { label: 'Now', view: Now },
  slides: { label: 'Slides', view: Slides },
  videos: { label: 'Videos', view: Videos },
  themes: { label: 'Themes', view: Themes },
  sensors: { label: 'Sensors', view: Sensors },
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
  const View = (PAGES[page] ?? PAGES.now!).view;
  useEffect(() => { document.title = `${(PAGES[page] ?? PAGES.now!).label} · LCD Rotator`; }, [page]);
  return html`<div class="app">
    <header class="top">
      <div class="top-inner">
        <div class="brand"><${Mark} />LCD Rotator</div>
        <nav class="tabs" aria-label="Pages">${Object.entries(PAGES).map(([key, p]) =>
          html`<a href=${`#/${key}`} class=${key === page ? 'on' : ''} aria-current=${key === page ? 'page' : undefined}>${p.label}</a>`)}</nav>
      </div>
    </header>
    <main><${View} /></main>
  </div>`;
}

render(html`<${App} />`, document.getElementById('root')!);
