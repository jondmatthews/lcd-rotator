import type { SlideModule } from '../../display/slide-api.ts';

// Camera: Jon's UniFi Protect cameras, through the server. One camera full screen, a cycle through chosen
// cameras, or a grid of up to four. Each tile refreshes its snapshot every 1–5 s (the next picture is loaded
// before it replaces the current one, so nothing flickers). A camera that stops answering dims with a note.
const CSS = `
.uc { position: absolute; inset: 0; background: #000; display: grid; gap: 4px; }
.uc[data-n="1"] { grid-template-columns: 1fr; }
.uc[data-n="2"] { grid-template-columns: 1fr 1fr; }
.uc[data-n="3"], .uc[data-n="4"] { grid-template-columns: 1fr 1fr; grid-template-rows: 1fr 1fr; }
.uc-tile { position: relative; overflow: hidden; background: #0a0c10; min-height: 0; }
.uc-tile img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transition: opacity 0.4s; }
.uc-tile[data-offline] img { opacity: 0.35; filter: grayscale(1); }
.uc-name { position: absolute; left: 18px; bottom: 14px; font-family: var(--font); font-size: 24px; color: #fff;
           text-shadow: 0 1px 6px rgba(0,0,0,0.9); letter-spacing: 0.04em; }
.uc[data-n="1"] .uc-name { font-size: 30px; left: 28px; bottom: 22px; }
.uc-off { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; font-family: var(--font); font-size: 26px; color: rgba(255,255,255,0.8); }
.uc-tile[data-offline] .uc-off { display: flex; }
.uc-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--font); font-size: 34px; color: var(--muted); text-align: center; padding: 0 80px; }
.uc-empty[hidden], .uc-name[hidden] { display: none; }
`;

/** The cameras on screen: the one camera, the chosen ones for a cycle, or up to four for a grid. */
export function camerasFor(s: Record<string, unknown>): string[] {
  const one = typeof s.camera === 'string' && s.camera ? [s.camera] : [];
  const chosen = Array.isArray(s.cameras) ? (s.cameras as unknown[]).filter((x): x is string => typeof x === 'string' && x !== '') : [];
  if (s.mode === 'grid') return (chosen.length ? chosen : one).slice(0, 4);
  if (s.mode === 'cycle') return chosen.length ? chosen : one;
  return one;
}

const unifiCamera: SlideModule = {
  type: 'unifi-camera',
  name: 'Camera',
  description: 'Your UniFi Protect cameras: one, a cycle, or a grid of four.',
  version: '1.0.0',
  settings: [
    { key: 'mode', label: 'Show', kind: 'select', default: 'one', options: [{ value: 'one', label: 'One camera' }, { value: 'cycle', label: 'Cycle through cameras' }, { value: 'grid', label: 'A grid of up to 4' }] },
    { key: 'camera', label: 'Camera (for one camera)', kind: 'select', default: '', source: '/cameras' },
    { key: 'cameras', label: 'Cameras (for a cycle or the grid)', kind: 'multi', default: [], source: '/cameras' },
    { key: 'seconds', label: 'Seconds per camera (cycle)', kind: 'number', default: 10, min: 3, max: 300 },
    { key: 'refresh', label: 'Refresh every', kind: 'select', default: '2', options: [{ value: '1', label: '1 second' }, { value: '2', label: '2 seconds' }, { value: '5', label: '5 seconds' }] },
    { key: 'names', label: 'Show camera names', kind: 'boolean', default: true },
  ],
  mount(root, ctx) {
    let settings = ctx.settings;
    const win = root.ownerDocument.defaultView!;
    let visible = false;
    let refreshTimer: number | undefined;
    let cycleTimer: number | undefined;
    let cycleAt = 0;
    let names = new Map<string, string>();
    root.innerHTML = `<style>${CSS}</style><div class="uc"></div><div class="uc-empty" hidden></div>`;
    const grid = root.querySelector('.uc') as HTMLElement;
    const empty = root.querySelector('.uc-empty') as HTMLElement;

    const onScreen = (): string[] => {
      const cams = camerasFor(settings);
      return settings.mode === 'cycle' && cams.length ? [cams[cycleAt % cams.length]!] : cams;
    };
    const label = (tile: HTMLElement) => {
      const name = tile.querySelector('.uc-name') as HTMLElement;
      name.textContent = names.get(tile.dataset.camera ?? '') ?? '';
      name.hidden = settings.names === false;
    };
    /**
     * Load camera `id`'s next snapshot off-screen and swap it into the tile once it has arrived (the tile keeps
     * its current picture meanwhile). A tile still waiting for one is left alone, so slow answers don't pile up.
     */
    const load = (tile: HTMLElement, id: string) => {
      if (tile.dataset.pending) return;
      tile.dataset.pending = '1';
      const next = new win.Image();
      next.onload = () => {
        delete tile.dataset.pending;
        (tile.querySelector('img') as HTMLImageElement).src = next.src;
        tile.dataset.camera = id;
        tile.removeAttribute('data-offline');
        label(tile);
      };
      next.onerror = () => {
        delete tile.dataset.pending;
        if (tile.dataset.camera === id) tile.setAttribute('data-offline', '');
      };
      next.src = ctx.apiUrl(`/snapshot/${encodeURIComponent(id)}?t=${Date.now()}`);
    };
    /** Lay out a tile per camera on screen (after a settings change), and start loading their pictures. */
    const build = () => {
      const cams = onScreen();
      empty.hidden = cams.length > 0;
      if (!cams.length) { grid.innerHTML = ''; empty.textContent = 'Pick a camera for this slide on the Slides page'; return; }
      grid.dataset.n = String(cams.length);
      grid.innerHTML = cams.map(() => '<div class="uc-tile"><img alt=""><span class="uc-name"></span><span class="uc-off">Camera offline</span></div>').join('');
      [...grid.querySelectorAll('.uc-tile')].forEach((t, i) => {
        const tile = t as HTMLElement;
        tile.dataset.camera = cams[i]!;
        label(tile);
        load(tile, cams[i]!);
      });
    };
    const refresh = () => {
      for (const t of grid.querySelectorAll('.uc-tile')) { const tile = t as HTMLElement; load(tile, tile.dataset.camera!); }
    };
    /** Cycle: the next camera's picture replaces the current one only once it has loaded. */
    const step = () => {
      const cams = camerasFor(settings);
      const tile = grid.querySelector('.uc-tile') as HTMLElement | null;
      if (!cams.length || !tile) return;
      cycleAt++;
      delete tile.dataset.pending;
      load(tile, cams[cycleAt % cams.length]!);
    };
    const start = () => {
      win.clearInterval(refreshTimer);
      win.clearInterval(cycleTimer);
      build();
      if (ctx.thumb) return;   // a preview on the control page: one picture, no polling
      refreshTimer = win.setInterval(refresh, (Number(settings.refresh) || 2) * 1000);
      if (settings.mode === 'cycle') cycleTimer = win.setInterval(step, Math.max(3, Number(settings.seconds) || 10) * 1000);
    };
    const loadNames = async () => {
      try {
        const r = await ctx.api('/cameras');
        if (!r.ok) return;
        names = new Map((await r.json() as { value: string; label: string }[]).map((c) => [c.value, c.label.replace(/ \(offline\)$/, '')]));
        for (const t of grid.querySelectorAll('.uc-tile')) label(t as HTMLElement);
      } catch { /* names are a nicety */ }
    };
    const stop = () => { visible = false; win.clearInterval(refreshTimer); win.clearInterval(cycleTimer); };
    return {
      show() { visible = true; start(); void loadNames(); },
      hide: stop,
      update(s) { settings = s; if (visible) start(); },
      destroy: stop,
      skip() { if (visible && settings.mode === 'cycle') step(); },
    };
  },
};
export default unifiCamera;
