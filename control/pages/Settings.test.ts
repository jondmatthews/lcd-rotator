import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { Settings } from './Settings.ts';
import type { Api, State } from '../api.ts';
import { normalizeBackgrounds, type Backgrounds, type Prefs } from '../../shared/protocol.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);   // unmount: stops the page's poll timer
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function mount(prefs: Prefs, backgrounds: Backgrounds = normalizeBackgrounds(undefined), youtube = true) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: unknown[] = [];
  const state: State = {
    config: { version: 1, slidesVersion: 1, slides: [], prefs, sensorMap: {} as State['config']['sensorMap'], backgrounds, playlists: [] },
    clients: [], current: null, displayVersion: null, youtube,
  };
  const fake = {
    getState: async () => state,
    patchPrefs: async (p: Partial<Prefs>) => { calls.push(p); return state.config; },
    putBackground: async (theme: string, file: Blob) => { calls.push(['put', theme, file]); return { config: state.config }; },
    patchBackground: async (theme: string, p: unknown) => { calls.push(['patch', theme, p]); return { config: state.config }; },
    deleteBackground: async (theme: string) => { calls.push(['delete', theme]); return { config: state.config }; },
    getTmdb: async () => ({ configured: true, hint: 'cdef' }),
    geocode: async () => [{ name: 'Denver', admin1: 'Colorado', country: 'United States', lat: 39.74, lon: -104.99 }],
    getIntegrations: async () => ({ unifiHost: '192.168.0.1', unifiNetworkKey: null, unifiProtectKey: null, nasaKey: null }),
  } as unknown as Api;
  roots.push(root);
  render(html`<${Settings} apiImpl=${fake} pollMs=${60_000} />`, root as any);
  for (let i = 0; i < 100 && !root.querySelector('[aria-label="Clock format"] button[aria-pressed="true"]'); i++) await tick(10);
  return { root, calls, win };
}

test('Settings: units and clock only; themes and backgrounds live on the Themes page', async () => {
  const { root } = await mount({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' },
    normalizeBackgrounds({ signal: { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.15, blur: 6 } }));
  for (const g of ['Sensor temperature units', 'Weather temperature units', 'Clock format']) assert.ok(root.querySelector(`[aria-label="${g}"]`), g);
  assert.equal(root.querySelector('[aria-label="Theme"]'), null);
  assert.equal(root.querySelector('[aria-label="Backgrounds"]'), null);
  assert.equal(root.querySelector('[data-bg-theme]'), null);
});

test('Settings: changing the clock format saves it', async () => {
  const { root, calls } = await mount({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' });
  const b = [...root.querySelectorAll('[aria-label="Clock format"] button')].find((x) => x.textContent === '12-hour') as unknown as HTMLButtonElement;
  b.click();
  for (let i = 0; i < 50 && calls.length === 0; i++) await tick(10);
  assert.deepEqual(calls, [{ clock24h: false }]);
});

test('Settings: a Movie trailers card shows the saved TMDB key by its last 4 characters', async () => {
  const { root } = await mount({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' });
  for (let i = 0; i < 50 && !/Key saved/.test(root.textContent!); i++) await tick(10);
  assert.ok(root.querySelector('[aria-label="Movie trailers"]'));
  assert.match(root.textContent!, /Key saved \(…cdef\)/);
});

// ---- one weather location for every slide ----
test('Settings: the weather location is set here, once, for every weather slide', async () => {
  const { root, calls, win } = await mount({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument', location: { name: 'Austin, Texas', lat: 30.27, lon: -97.74 } });
  assert.match(root.textContent!, /Austin, Texas/);
  const input = root.querySelector('input[aria-label="Weather location"]') as unknown as HTMLInputElement;
  assert.ok(input, 'a search box for the place');
  input.value = 'Denver';
  input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
  for (let i = 0; i < 100 && !root.querySelector('[data-place]'); i++) await tick(10);
  (root.querySelector('[data-place]') as unknown as HTMLButtonElement).click();
  await tick();
  assert.deepEqual(calls.at(-1), { location: { name: 'Denver, Colorado', lat: 39.74, lon: -104.99 } });
  (root.querySelector('.place-current button') as unknown as HTMLButtonElement).click();
  await tick();
  assert.deepEqual(calls.at(-1), { location: null });
});

test('Settings: no Movie trailers card when the server has YouTube off', async () => {
  const { root } = await mount({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' }, undefined, false);
  await tick(50);
  assert.ok(!root.querySelector('[aria-label="Movie trailers"]'));
});

test('Settings: credits Open-Meteo for the weather (its data licence asks for it)', async () => {
  const { root } = await mount({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' });
  assert.ok(root.querySelector('a[href="https://open-meteo.com/"]'));
});
