import type { SlideModule } from '../../display/slide-api.ts';
import { toLocation } from '../../shared/protocol.ts';
import { themeTone } from '../../shared/themes.ts';

// Weather radar: a map around the Settings weather location (OpenStreetMap, darkened for dark themes) under the
// NWS radar mosaic, looping through the last hour (newest held longer). The display assembles the tiles; every
// tile comes through the slide's server part. A preview shows the newest frame only, still.
const CSS = `
.wr { position: absolute; inset: 0; overflow: hidden; background: var(--bg); font-family: var(--font); }
.wr-map, .wr-base, .wr-frames, .wr-frame { position: absolute; inset: 0; }
.wr img { position: absolute; width: 256px; height: 256px; }
.wr[data-tone="dark"] .wr-base { filter: invert(1) hue-rotate(180deg) brightness(0.85) contrast(0.9) saturate(0.4); }   /* a dark map from OSM's light one */
.wr[data-tone="light"] .wr-base { filter: saturate(0.5); }   /* calmer, so the radar colours stand out */
.wr-frame { opacity: 0; }
.wr-frame.on { opacity: 0.8; }
.wr[data-offline] .wr-frames { filter: grayscale(0.6); opacity: 0.5; }
.wr-dot { position: absolute; left: 628px; top: 348px; width: 16px; height: 16px; margin: -8px 0 0 -8px; border-radius: 50%;
          background: var(--accent); box-shadow: 0 0 0 4px rgba(0, 0, 0, 0.45), 0 0 14px var(--accent); }
.wr-chip { position: absolute; padding: 8px 16px; border-radius: 10px; background: color-mix(in srgb, var(--bg) 78%, transparent);
           color: var(--fg); font-size: 26px; font-variant-numeric: tabular-nums; }
.wr-time { left: 24px; top: 22px; }
.wr-place { right: 24px; top: 22px; color: var(--accent); font-size: 22px; letter-spacing: 0.14em; text-transform: uppercase; }
.wr-credit { right: 12px; bottom: 10px; padding: 4px 10px; font-size: 14px; color: var(--muted); }
.wr-offline { left: 50%; bottom: 28px; transform: translateX(-50%); color: var(--warm); }
.wr-offline[hidden] { display: none; }
.wr-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 34px; color: var(--muted); text-align: center; }
.wr[hidden], .wr-empty[hidden] { display: none; }
`;
const W = 1256;
const H = 696;
const ZOOM: Record<string, number> = { close: 11, wider: 10, region: 9 };
const FRAME_MS = 600;
const NEWEST_MS = 2400;
const REFRESH_MS = 5 * 60_000;
const RETRIES = 5;
/** A tile that fails to load is asked for again after retryMs, doubling each time (exported so tests can shorten it). */
export const timing = { retryMs: 45_000 };

/** A place's pixel in the Web Mercator world at zoom z (256 px tiles). */
export function worldPx(lat: number, lon: number, z: number): [number, number] {
  const n = 256 * 2 ** z;
  const s = Math.max(-85.05, Math.min(85.05, lat)) * (Math.PI / 180);
  return [((lon + 180) / 360) * n, ((1 - Math.asinh(Math.tan(s)) / Math.PI) / 2) * n];
}

/** The tiles covering a w×h view centred on a place, each with where it sits in the view. */
export function tileGrid(lat: number, lon: number, z: number, w: number, h: number): { tiles: { x: number; y: number; left: number; top: number }[] } {
  const [px, py] = worldPx(lat, lon, z);
  const ox = px - w / 2;
  const oy = py - h / 2;
  const n = 2 ** z;
  const tiles: { x: number; y: number; left: number; top: number }[] = [];
  for (let ty = Math.floor(oy / 256); ty <= Math.floor((oy + h - 1) / 256); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(ox / 256); tx <= Math.floor((ox + w - 1) / 256); tx++) {
      tiles.push({ x: ((tx % n) + n) % n, y: ty, left: tx * 256 - ox, top: ty * 256 - oy });
    }
  }
  return { tiles };
}

/** '202611281840' (UTC) → the LCD's local time, 12- or 24-hour. */
function frameTime(ts: string, h24: boolean): string {
  const d = new Date(Date.UTC(+ts.slice(0, 4), +ts.slice(4, 6) - 1, +ts.slice(6, 8), +ts.slice(8, 10), +ts.slice(10, 12)));
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: !h24 });
}

const weatherRadar: SlideModule = {
  type: 'weather-radar',
  name: 'Weather radar',
  description: 'Rain and storms on a map around your weather location, looping the last hour (US).',
  version: '1.0.0',
  settings: [
    { key: 'zoom', label: 'Map', kind: 'select', default: 'close', options: [
      { value: 'close', label: 'Close up (about 50 miles)' }, { value: 'wider', label: 'Wider (about 100 miles)' },
      { value: 'region', label: 'Region (about 200 miles)' }] },
    { key: 'loop', label: 'Loop the last hour', kind: 'boolean', default: true },
  ],
  mount(root, ctx) {
    const win = root.ownerDocument.defaultView ?? window;
    let settings = ctx.settings;
    let prefs = ctx.prefs;
    let frames: string[] = [];
    let shown = false;
    let step: number | undefined;
    let refresh: number | undefined;
    let at = 0;
    root.innerHTML = `<style>${CSS}</style><div class="wr" hidden>
        <div class="wr-map"><div class="wr-base"></div><div class="wr-frames"></div><div class="wr-dot"></div></div>
        <div class="wr-chip wr-time"></div><div class="wr-chip wr-place"></div>
        <div class="wr-chip wr-offline" hidden>Radar offline</div>
        <div class="wr-chip wr-credit">Radar: NWS via IEM · Map © OpenStreetMap contributors</div>
      </div><div class="wr-empty" hidden></div>`;
    const box = root.querySelector('.wr') as HTMLElement;
    const base = root.querySelector('.wr-base') as HTMLElement;
    const layers = root.querySelector('.wr-frames') as HTMLElement;
    const timeEl = root.querySelector('.wr-time') as HTMLElement;
    const offline = root.querySelector('.wr-offline') as HTMLElement;
    const empty = root.querySelector('.wr-empty') as HTMLElement;

    // A tile that fails (a hiccup upstream) would otherwise leave a hole until the map is rebuilt: ask again later.
    const retries = new Set<number>();
    root.addEventListener('error', (e) => {
      const img = e.target as HTMLImageElement;
      if (img.tagName !== 'IMG' || !img.isConnected) return;
      const tries = Number(img.dataset.tries ?? 0);
      if (tries >= RETRIES) return;
      const t = win.setTimeout(() => {
        retries.delete(t);
        if (!img.isConnected) return;
        img.dataset.tries = String(tries + 1);
        img.src = `${img.src.split('?')[0]}?retry=${tries + 1}`;
      }, timing.retryMs * 2 ** tries);
      retries.add(t);
    }, true);   // error events don't bubble: listen while capturing
    const zoom = () => ZOOM[String(settings.zoom)] ?? 11;
    const looping = () => settings.loop !== false && !ctx.thumb;
    const grid = () => { const p = toLocation(prefs.location); return p ? tileGrid(p.lat, p.lon, zoom(), W, H).tiles : []; };
    const imgs = (urlOf: (x: number, y: number) => string) => grid()
      .map((t) => `<img alt="" src="${urlOf(t.x, t.y)}" style="left:${t.left.toFixed(1)}px;top:${t.top.toFixed(1)}px">`).join('');

    /** The map for the current place, zoom and theme; radar layers rebuilt to match. */
    const drawMap = () => {
      const place = toLocation(prefs.location);
      if (!place) { box.hidden = true; empty.hidden = false; empty.textContent = 'Set a weather location in Settings'; base.innerHTML = ''; layers.innerHTML = ''; return; }
      box.hidden = false;
      empty.hidden = true;
      (root.querySelector('.wr-place') as HTMLElement).textContent = place.name;
      box.dataset.tone = themeTone(prefs.theme);
      base.innerHTML = imgs((x, y) => ctx.apiUrl(`/base/${zoom()}/${x}/${y}.png`));
      layers.innerHTML = '';
      syncLayers();
    };
    /** One layer per frame (the newest only in a preview); old ones dropped, new ones added. */
    const syncLayers = () => {
      const want = ctx.thumb ? frames.slice(-1) : frames;
      for (const el of [...layers.children] as HTMLElement[]) if (!want.includes(el.dataset.ts!)) el.remove();
      for (const ts of want) {
        if (layers.querySelector(`[data-ts="${ts}"]`)) continue;
        const layer = root.ownerDocument.createElement('div');
        layer.className = 'wr-frame';
        layer.dataset.ts = ts;
        layer.innerHTML = imgs((x, y) => ctx.apiUrl(`/radar/${ts}/${zoom()}/${x}/${y}.png`));
        layers.appendChild(layer);
      }
      showFrame(looping() ? Math.min(at, want.length - 1) : want.length - 1);
    };
    const showFrame = (i: number) => {
      const all = [...layers.children] as HTMLElement[];
      if (!all.length) { timeEl.textContent = ''; return; }
      at = Math.max(0, Math.min(i, all.length - 1));
      all.forEach((el, j) => el.classList.toggle('on', j === at));
      timeEl.textContent = frameTime(all[at]!.dataset.ts!, prefs.clock24h === true);
    };
    const tick = () => {
      win.clearTimeout(step);
      if (!shown || !looping()) return;
      const n = layers.children.length;
      if (n > 1) showFrame((at + 1) % n);
      step = win.setTimeout(tick, at === n - 1 ? NEWEST_MS : FRAME_MS);
    };
    const load = async () => {
      if (!toLocation(prefs.location)) return;
      try {
        const r = await ctx.api('/frames');
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const f = await r.json() as { frames?: string[]; stale?: boolean };
        frames = Array.isArray(f.frames) ? f.frames.filter((t) => /^\d{12}$/.test(t)) : frames;
        offline.hidden = f.stale !== true;
      } catch (e) {
        offline.hidden = false;
        ctx.log.warn('weather-radar: no frames', { error: e instanceof Error ? e.message : String(e) });
      }
      if (offline.hidden) delete box.dataset.offline; else box.dataset.offline = '';
      syncLayers();
    };

    drawMap();
    return {
      show() {
        shown = true;
        void load().then(() => { if (shown && looping()) { at = 0; showFrame(0); tick(); } });
        win.clearInterval(refresh);
        if (!ctx.thumb) refresh = win.setInterval(() => { void load(); }, REFRESH_MS);
      },
      hide() { shown = false; win.clearTimeout(step); win.clearInterval(refresh); },
      update(s, p) {
        const before = JSON.stringify([settings.zoom, prefs.location]);
        settings = s; prefs = p;
        box.dataset.tone = themeTone(p.theme);   // a theme change only refilters the map
        if (JSON.stringify([s.zoom, p.location]) !== before) { drawMap(); if (shown) void load(); }
        else { showFrame(looping() ? at : layers.children.length - 1); tick(); }
      },
      destroy() { shown = false; win.clearTimeout(step); win.clearInterval(refresh); for (const t of retries) win.clearTimeout(t); retries.clear(); },
    };
  },
};
export default weatherRadar;
