import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { Settings } from './Settings.ts';
import { THEMES } from '../../shared/themes.ts';
import type { Api, State } from '../api.ts';
import type { Backgrounds, Prefs } from '../../shared/protocol.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);   // unmount: stops the page's poll timer
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function mount(prefs: Prefs, backgrounds: Backgrounds = { instrument: null, signal: null }) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: unknown[] = [];
  const state: State = {
    config: { version: 1, slidesVersion: 1, slides: [], prefs, sensorMap: {} as State['config']['sensorMap'], backgrounds },
    clients: [], current: null, displayVersion: null,
  };
  const fake = {
    getState: async () => state,
    patchPrefs: async (p: Partial<Prefs>) => { calls.push(p); return state.config; },
    putBackground: async (theme: string, file: Blob) => { calls.push(['put', theme, file]); return { config: state.config }; },
    patchBackground: async (theme: string, p: unknown) => { calls.push(['patch', theme, p]); return { config: state.config }; },
    deleteBackground: async (theme: string) => { calls.push(['delete', theme]); return { config: state.config }; },
  } as unknown as Api;
  roots.push(root);
  render(html`<${Settings} apiImpl=${fake} pollMs=${60_000} />`, root as any);
  for (let i = 0; i < 100 && !root.querySelector('[aria-label="Theme"] button[aria-pressed="true"]'); i++) await tick(10);
  const themeButtons = () => [...root.querySelectorAll('[aria-label="Theme"] button')] as unknown as HTMLButtonElement[];
  return { root, calls, themeButtons, win };
}

test('Settings: a Theme row offers every theme and marks the current one', async () => {
  const { themeButtons } = await mount({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' });
  assert.deepEqual(themeButtons().map((b) => b.textContent), THEMES.map((t) => t.name));
  assert.deepEqual(themeButtons().map((b) => b.getAttribute('aria-pressed')), ['true', 'false']);
});

test('Settings: choosing Signal saves theme "signal"', async () => {
  const { themeButtons, calls } = await mount({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' });
  themeButtons().find((b) => b.textContent === 'Signal')!.click();
  for (let i = 0; i < 50 && calls.length === 0; i++) await tick(10);
  assert.deepEqual(calls, [{ theme: 'signal' }]);
});

const SIGNAL_BG = { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.15, blur: 6 };
const PREFS: Prefs = { sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'signal' };
const bgRow = (root: { querySelector(s: string): unknown }, theme: string) => root.querySelector(`[data-bg-theme="${theme}"]`) as unknown as HTMLElement;

test('Settings: a Backgrounds row per theme; an image shows a thumbnail and both sliders', async () => {
  const { root } = await mount(PREFS, { instrument: null, signal: SIGNAL_BG });
  assert.ok(bgRow(root, 'instrument') && bgRow(root, 'signal'));
  const img = bgRow(root, 'signal').querySelector('img') as unknown as HTMLImageElement;
  assert.ok(img.getAttribute('src')!.endsWith('/media/backgrounds/signal-aaaaaaaaaaaa.jpg'));
  const range = (name: string) => bgRow(root, 'signal').querySelector(`input[type=range][name="${name}"]`) as unknown as HTMLInputElement;
  assert.deepEqual([range('brightness').min, range('brightness').max, range('brightness').value], ['5', '40', '15']);
  assert.deepEqual([range('blur').min, range('blur').max, range('blur').value], ['0', '24', '6']);
  for (const r of [range('brightness'), range('blur')]) assert.ok(root.querySelector(`label[for="${r.id}"]`), 'each slider has a label');
  assert.ok(bgRow(root, 'instrument').querySelector('input[type=file]'));
  assert.equal(bgRow(root, 'instrument').querySelector('input[type=range]'), null);
});

test('Settings: releasing a slider saves it', async () => {
  const { root, calls, win } = await mount(PREFS, { instrument: null, signal: SIGNAL_BG });
  const r = bgRow(root, 'signal').querySelector('input[name="brightness"]') as unknown as HTMLInputElement;
  r.value = '25';
  r.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
  assert.equal(calls.length, 0, 'dragging alone saves nothing');
  r.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  for (let i = 0; i < 50 && calls.length === 0; i++) await tick(10);
  assert.deepEqual(calls, [['patch', 'signal', { brightness: 0.25 }]]);
});

test('Settings: choosing a file uploads it to that theme', async () => {
  const { root, calls, win } = await mount(PREFS);
  const input = bgRow(root, 'instrument').querySelector('input[type=file]') as unknown as HTMLInputElement;
  const file = new win.File(['x'], 'photo.png', { type: 'image/png' });
  Object.defineProperty(input, 'files', { value: [file] });
  input.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  for (let i = 0; i < 50 && calls.length === 0; i++) await tick(10);
  assert.equal((calls[0] as unknown[])[0], 'put');
  assert.equal((calls[0] as unknown[])[1], 'instrument');
  assert.equal((calls[0] as unknown[])[2], file);
});

test('Settings: Remove asks in a styled dialog; Cancel keeps it, Confirm deletes', async () => {
  const { root, calls } = await mount(PREFS, { instrument: null, signal: SIGNAL_BG });
  const remove = () => [...bgRow(root, 'signal').querySelectorAll('button')].find((b) => b.textContent === 'Remove') as unknown as HTMLButtonElement;
  remove().click(); await tick();
  assert.ok(root.querySelector('[role="dialog"]'));
  (root.querySelector('[data-cancel]') as unknown as HTMLButtonElement).click(); await tick();
  assert.equal(root.querySelector('[role="dialog"]'), null);
  assert.equal(calls.length, 0);
  remove().click(); await tick();
  (root.querySelector('[data-confirm]') as unknown as HTMLButtonElement).click();
  for (let i = 0; i < 50 && calls.length === 0; i++) await tick(10);
  assert.deepEqual(calls, [['delete', 'signal']]);
});
