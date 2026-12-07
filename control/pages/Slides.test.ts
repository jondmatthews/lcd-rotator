import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { Slides } from './Slides.ts';
import { ApiError, type Api, type SlideTypeInfo } from '../api.ts';
import type { DisplayConfig, SlideInstance } from '../../shared/protocol.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, n = 80) => { for (let i = 0; i < n && !f(); i++) await tick(10); };

const TYPES: SlideTypeInfo[] = [
  { type: 'clock-weather', name: 'Clock & weather', description: 'The time and date, with the weather.', version: '1', settings: [] },
  { type: 'system-stats', name: 'System stats', description: 'CPU, GPU and coolant readings.', version: '1', settings: [] },
  { type: 'video', name: 'Video', description: 'Videos from one of your playlists.', version: '1', settings: [
    { key: 'playlist', label: 'Playlist', kind: 'playlist', default: 'main' },
    { key: 'overlay', label: 'Show time and a temperature', kind: 'boolean', default: false },
    { key: 'overlayRole', label: 'Temperature shown', kind: 'select', default: 'gpuTemp', when: 'overlay', options: [{ value: 'gpuTemp', label: 'GPU temp' }] },
  ] },
];
const SLIDES: SlideInstance[] = [
  { id: 'clock-1', type: 'clock-weather', enabled: true, durationSec: 20, settings: {} },
  { id: 'video-1', type: 'video', enabled: true, durationSec: 60, settings: { playlist: 'p1', overlay: false } },
];

async function mount(o: { putSlides?: (v: number, s: SlideInstance[]) => Promise<DisplayConfig> } = {}) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, HTMLElement: win.HTMLElement });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  roots.push(root);
  let config: DisplayConfig = {
    version: 1, slidesVersion: 5, slides: SLIDES, prefs: {} as DisplayConfig['prefs'], sensorMap: {} as DisplayConfig['sensorMap'],
    backgrounds: {} as DisplayConfig['backgrounds'], playlists: [{ id: 'main', name: 'Main', items: [] }, { id: 'p1', name: 'Hackers', items: [] }],
  };
  const puts: SlideInstance[][] = [];
  const commands: unknown[] = [];
  const api = {
    getSlideTypes: async () => TYPES,
    getState: async () => ({ config, clients: [], current: null, displayVersion: null, youtube: true }),
    getSensors: async () => ({ catalog: [], map: {}, hiddenDevices: [], choices: {} }),
    putSlides: o.putSlides ?? (async (v: number, slides: SlideInstance[]) => {
      puts.push(slides);
      if (v !== config.slidesVersion) throw new ApiError(409, 'conflict', { config });
      config = { ...config, slidesVersion: config.slidesVersion + 1, slides };
      return config;
    }),
    command: async (c: unknown) => { commands.push(c); return { reached: 1 }; },
    geocode: async () => [],
  } as unknown as Api;
  render(html`<${Slides} apiImpl=${api} saveDelayMs=${30} />`, root as any);
  await until(() => !!root.querySelector('[data-slide="video-1"]'));
  const q = (sel: string) => root.querySelector(sel) as unknown as HTMLElement | null;
  const btn = (label: RegExp) => [...root.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '') || label.test(b.getAttribute('aria-label') ?? '')) as unknown as HTMLButtonElement | undefined;
  const fire = (el: unknown, type: string) => (el as any).dispatchEvent(new (globalThis as any).Event(type, { bubbles: true }));
  return { root, q, btn, fire, puts, commands, getConfig: () => config, setConfig: (c: DisplayConfig) => { config = c; } };
}

test('a video slide says which playlist it plays; the overlay sensor is left out while the overlay is off', async () => {
  const m = await mount();
  const sum = m.q('[data-slide="video-1"] .slide-sum')!.textContent!;
  assert.equal(sum, 'Up to 1 min each · Plays Hackers');
  assert.match(m.root.textContent!, /Click a slide to change it/);
});

test('a change saves by itself, with no Save button', async () => {
  const m = await mount();
  assert.equal(!!m.q('[data-testid="save"]'), false);
  const sw = m.q('input[data-enable="clock-1"]') as HTMLInputElement;
  sw.checked = false;
  m.fire(sw, 'change');
  await until(() => m.puts.length > 0);
  assert.equal(m.puts.length, 1);
  assert.equal(m.puts[0]!.find((s) => s.id === 'clock-1')!.enabled, false);
  await until(() => /Saved/.test(m.q('[data-testid="save-status"]')?.textContent ?? ''));
});

test('quick changes become one save of the latest', async () => {
  const m = await mount();
  for (const on of [false, true, false]) {
    const sw = m.q('input[data-enable="clock-1"]') as HTMLInputElement;
    sw.checked = on;
    m.fire(sw, 'change');
    await tick(2);
  }
  await until(() => m.puts.length > 0);
  await tick(80);
  assert.equal(m.puts.length, 1);
  assert.equal(m.puts[0]!.find((s) => s.id === 'clock-1')!.enabled, false);
});

test('a problem is shown and nothing is saved until it is fixed', async () => {
  const m = await mount();
  (m.q('[data-slide="clock-1"] [data-open]') as HTMLElement).click();
  await tick();
  const secs = m.q('[data-slide="clock-1"] input[aria-label="seconds"]') as HTMLInputElement;
  secs.value = '1';
  m.fire(secs, 'input');
  await tick(100);
  assert.equal(m.puts.length, 0);
  assert.match(m.q('[data-testid="save-status"]')!.textContent!, /between 3 and/);
  secs.value = '30';
  m.fire(secs, 'input');
  await until(() => m.puts.length > 0);
  assert.equal(m.puts[0]!.find((s) => s.id === 'clock-1')!.durationSec, 30);
});

test('saved somewhere else meanwhile: the latest list loads and the page says so', async () => {
  const m = await mount();
  m.setConfig({ ...m.getConfig(), slidesVersion: 9 });
  const sw = m.q('input[data-enable="clock-1"]') as HTMLInputElement;
  sw.checked = false;
  m.fire(sw, 'change');
  await until(() => /Changed somewhere else/.test(m.q('[data-testid="save-status"]')?.textContent ?? ''));
  assert.equal((m.q('input[data-enable="clock-1"]') as HTMLInputElement).checked, true, 'shows the saved list');
});

test('Remove takes the slide out at once; Undo puts it back where it was', async () => {
  const m = await mount();
  (m.q('[data-slide="clock-1"] [data-open]') as HTMLElement).click();
  await tick();
  m.btn(/Remove slide/)!.click();
  await until(() => m.puts.length > 0);
  assert.deepEqual(m.puts.at(-1)!.map((s) => s.id), ['video-1']);
  assert.match(m.root.textContent!, /Removed Clock & weather/);
  m.btn(/^Undo$/)!.click();
  await until(() => m.puts.length > 1);
  assert.deepEqual(m.puts.at(-1)!.map((s) => s.id), ['clock-1', 'video-1']);
});

test('Add slide opens a menu of slide types with descriptions; picking one adds it, open, and saves', async () => {
  const m = await mount();
  m.btn(/^Add slide/)!.click();
  await tick();
  assert.match(m.root.textContent!, /CPU, GPU and coolant readings/);
  (m.q('[data-add-type="system-stats"]') as HTMLElement).click();
  await until(() => m.puts.length > 0);
  assert.deepEqual(m.puts[0]!.map((s) => s.id), ['clock-1', 'video-1', 'system-stats-1']);
  assert.equal(m.q('[data-slide="system-stats-1"] [data-open]')!.getAttribute('aria-expanded'), 'true');
});

test('Show now saves a pending change first, then shows the slide', async () => {
  const m = await mount();
  (m.q('[data-slide="clock-1"] [data-open]') as HTMLElement).click();
  await tick();
  const secs = m.q('[data-slide="clock-1"] input[aria-label="seconds"]') as HTMLInputElement;
  secs.value = '25';
  m.fire(secs, 'input');
  m.btn(/Show now/)!.click();
  await until(() => m.commands.length > 0);
  assert.equal(m.puts.length, 1);
  assert.deepEqual(m.commands, [{ name: 'goto', slideId: 'clock-1' }]);
});

// --- review fixes ---
test('leaving the page right after an edit still saves it', async () => {
  const m = await mount();
  const sw = m.q('input[data-enable="clock-1"]') as HTMLInputElement;
  sw.checked = false;
  m.fire(sw, 'change');
  await tick(5);
  render(null, m.root as any);   // e.g. a click on another tab before the save timer fires
  await until(() => m.puts.length > 0);
  assert.equal(m.puts.length, 1);
  assert.equal(m.puts[0]!.find((s) => s.id === 'clock-1')!.enabled, false);
});

test('Undo is withdrawn once its slide id is taken again (no duplicate ids)', async () => {
  const m = await mount();
  (m.q('[data-slide="video-1"] [data-open]') as HTMLElement).click();
  await tick();
  m.btn(/Remove slide/)!.click();
  await tick();
  m.btn(/^Add slide/)!.click();
  await tick();
  (m.q('[data-add-type="video"]') as HTMLElement).click();
  await tick();
  assert.equal(!!m.btn(/^Undo$/), false);
  await until(() => m.puts.length > 0);
  assert.doesNotMatch(m.q('[data-testid="save-status"]')!.textContent!, /Duplicate/);
});

test('a problem message goes away once the value is put back', async () => {
  const m = await mount();
  (m.q('[data-slide="clock-1"] [data-open]') as HTMLElement).click();
  await tick();
  const secs = () => m.q('[data-slide="clock-1"] input[aria-label="seconds"]') as HTMLInputElement;
  secs().value = '1';
  m.fire(secs(), 'input');
  await until(() => /between 3 and/.test(m.q('[data-testid="save-status"]')!.textContent!));
  secs().value = '20';
  m.fire(secs(), 'input');
  await until(() => !/between 3 and/.test(m.q('[data-testid="save-status"]')!.textContent!));
  assert.doesNotMatch(m.q('[data-testid="save-status"]')!.textContent!, /between 3 and/);
});

test('Show now does nothing while there is a problem to fix', async () => {
  const m = await mount();
  (m.q('[data-slide="clock-1"] [data-open]') as HTMLElement).click();
  await tick();
  const secs = m.q('[data-slide="clock-1"] input[aria-label="seconds"]') as HTMLInputElement;
  secs.value = '1';
  m.fire(secs, 'input');
  await tick();
  m.btn(/Show now/)!.click();
  await tick(80);
  assert.deepEqual(m.commands, []);
});
