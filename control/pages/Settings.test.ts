import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { Settings } from './Settings.ts';
import { THEMES } from '../../shared/themes.ts';
import type { Api, State } from '../api.ts';
import type { Prefs } from '../../shared/protocol.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);   // unmount: stops the page's poll timer
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function mount(prefs: Prefs) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: unknown[] = [];
  const state: State = {
    config: { version: 1, slidesVersion: 1, slides: [], prefs, sensorMap: {} as State['config']['sensorMap'], backgrounds: { instrument: null, signal: null } },
    clients: [], current: null, displayVersion: null,
  };
  const fake = {
    getState: async () => state,
    patchPrefs: async (p: Partial<Prefs>) => { calls.push(p); return state.config; },
  } as unknown as Api;
  roots.push(root);
  render(html`<${Settings} apiImpl=${fake} pollMs=${60_000} />`, root as any);
  for (let i = 0; i < 100 && !root.querySelector('[aria-label="Theme"] button[aria-pressed="true"]'); i++) await tick(10);
  const themeButtons = () => [...root.querySelectorAll('[aria-label="Theme"] button')] as unknown as HTMLButtonElement[];
  return { root, calls, themeButtons };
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
