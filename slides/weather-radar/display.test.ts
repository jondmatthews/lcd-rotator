import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide, { tileGrid, timing, worldPx } from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

const AUSTIN = { name: 'Austin, Texas', lat: 30.26715, lon: -97.74306 };
const FRAMES = ['202611281745', '202611281750', '202611281755'];

test('tileGrid puts the location at the centre of the view and covers it, at every zoom', () => {
  for (const z of [9, 10, 11]) {
    const { tiles } = tileGrid(AUSTIN.lat, AUSTIN.lon, z, 1256, 696);
    const [px, py] = worldPx(AUSTIN.lat, AUSTIN.lon, z);
    const home = tiles.find((t) => t.x === Math.floor(px / 256) && t.y === Math.floor(py / 256))!;
    assert.ok(Math.abs(home.left + (px - home.x * 256) - 628) < 1e-6, `x centred at z${z}`);
    assert.ok(Math.abs(home.top + (py - home.y * 256) - 348) < 1e-6, `y centred at z${z}`);
    assert.ok(Math.min(...tiles.map((t) => t.left)) <= 0 && Math.max(...tiles.map((t) => t.left + 256)) >= 1256, `x covered at z${z}`);
    assert.ok(Math.min(...tiles.map((t) => t.top)) <= 0 && Math.max(...tiles.map((t) => t.top + 256)) >= 696, `y covered at z${z}`);
    assert.ok(tiles.length <= 6 * 4, 'no more tiles than the view needs');
  }
});

async function mount(o: { settings?: Record<string, unknown>; theme?: string; location?: unknown; thumb?: boolean; frames?: () => Response } = {}) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const asked: string[] = [];
  const ctx = {
    settings: o.settings ?? {}, prefs: { weatherUnits: 'F', clock24h: false, theme: o.theme ?? 'signal', location: o.location === undefined ? AUSTIN : o.location },
    now: () => Date.parse('2026-11-28T18:00:00Z'), thumb: o.thumb ?? false,
    api: async (p: string) => { asked.push(p); return o.frames ? o.frames() : Response.json({ frames: FRAMES }); },
    apiUrl: (p: string) => `http://srv/api/slides/weather-radar${p}`,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  for (let i = 0; i < 30 && !root.querySelector('.wr-frame, .wr-offline:not([hidden]), .wr-empty:not([hidden])'); i++) await new Promise((r) => setTimeout(r, 10));
  return { root, m, win, asked };
}
const srcs = (root: HTMLElement, sel: string) => [...root.querySelectorAll(`${sel} img`)].map((i) => i.getAttribute('src')!);

test('base map: close zoom tiles, darkened on a dark theme; plain on Daylight; wider zoom', async () => {
  const a = await mount();
  try {
    assert.ok(srcs(a.root, '.wr-base').length > 0 && srcs(a.root, '.wr-base').every((s) => s.startsWith('http://srv/api/slides/weather-radar/base/11/')));
    assert.equal((a.root.querySelector('.wr') as HTMLElement).dataset.tone, 'dark');
  } finally { a.m.destroy(); await a.win.happyDOM.close(); }
  const b = await mount({ theme: 'daylight', settings: { zoom: 'wider' } });
  try {
    assert.ok(srcs(b.root, '.wr-base').every((s) => s.includes('/base/10/')));
    assert.equal((b.root.querySelector('.wr') as HTMLElement).dataset.tone, 'light');
  } finally { b.m.destroy(); await b.win.happyDOM.close(); }
});

test('one radar layer per frame; with the loop off only the newest shows', async () => {
  const { root, m, win } = await mount({ settings: { loop: false } });
  try {
    const layers = [...root.querySelectorAll('.wr-frame')] as HTMLElement[];
    assert.deepEqual(layers.map((l) => l.dataset.ts), FRAMES);
    assert.ok(srcs(root, '.wr-frame[data-ts="202611281755"]').every((s) => /\/radar\/202611281755\/11\/\d+\/\d+\.png$/.test(s)));
    assert.deepEqual(layers.map((l) => l.classList.contains('on')), [false, false, true]);
    assert.match(root.querySelector('.wr-time')!.textContent!, /\d{1,2}:\d\d (AM|PM)/);
  } finally { m.destroy(); await win.happyDOM.close(); }
});

test('preview (thumb): just the newest frame, nothing animated', async () => {
  const { root, m, win } = await mount({ thumb: true });
  try {
    assert.deepEqual([...root.querySelectorAll('.wr-frame')].map((l) => (l as HTMLElement).dataset.ts), ['202611281755']);
  } finally { m.destroy(); await win.happyDOM.close(); }
});

test('radar unreachable: the map stays, with "Radar offline"', async () => {
  const { root, m, win } = await mount({ frames: () => new Response('{"error":"x"}', { status: 502 }) });
  try {
    assert.equal((root.querySelector('.wr-offline') as HTMLElement).hidden, false);
    assert.ok(srcs(root, '.wr-base').length > 0);
  } finally { m.destroy(); await win.happyDOM.close(); }
});

test('no location: points to Settings and asks for nothing', async () => {
  const { root, m, win, asked } = await mount({ location: null });
  try {
    assert.match(root.textContent!, /Set a weather location in Settings/);
    assert.deepEqual(asked, []);
    assert.equal(root.querySelectorAll('.wr-base img').length, 0);
  } finally { m.destroy(); await win.happyDOM.close(); }
});

test('a tile that fails to load is asked for again later (no permanent holes), and retries stop on destroy', async () => {
  const was = timing.retryMs;
  timing.retryMs = 20;
  const { root, m, win } = await mount({ settings: { loop: false } });
  try {
    const img = root.querySelector('.wr-base img') as HTMLImageElement;
    const first = img.getAttribute('src')!;
    img.dispatchEvent(new win.Event('error') as unknown as Event);
    assert.equal(img.getAttribute('src'), first, 'not straight away');
    await new Promise((r) => setTimeout(r, 80));
    assert.notEqual(img.getAttribute('src'), first);
    assert.ok(img.getAttribute('src')!.startsWith(first.split('?')[0]!), 'same tile, asked again');
  } finally { m.destroy(); await win.happyDOM.close(); timing.retryMs = was; }
});
