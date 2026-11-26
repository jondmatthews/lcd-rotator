import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { Sensors } from './Sensors.ts';
import { choicesFor, defaultHiddenDevices, recommend } from '../../shared/sensor-roles.ts';
import { SENSOR_ROLES, type SensorInfo, type SensorMap } from '../../shared/protocol.ts';
import type { Api, SensorsState } from '../api.ts';

const catalog: SensorInfo[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../shared/fixtures/device-catalog.json'), 'utf8'));
const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);   // unmount: stops the page's poll timer
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function state(hidden: string[], map: SensorMap = recommend(catalog)): SensorsState {
  return { catalog, map, hiddenDevices: hidden, choices: Object.fromEntries(SENSOR_ROLES.map((r) => [r, choicesFor(r, catalog, hidden)])) as SensorsState['choices'] };
}

async function mount(s: SensorsState) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: unknown[] = [];
  const fake = {
    getSensors: async () => s,
    putSensorMap: async (p: unknown) => { calls.push(['map', p]); return {}; },
    putHiddenDevices: async (d: unknown) => { calls.push(['hidden', d]); return { hiddenDevices: d }; },
  } as unknown as Api;
  roots.push(root);
  render(html`<${Sensors} apiImpl=${fake} pollMs=${60_000} />`, root as any);
  // Wait for the first poll to land (cards or the waiting message), not a fixed delay.
  for (let i = 0; i < 100 && !/data-role|Waiting/.test(root.innerHTML); i++) await tick(10);
  const card = (role: string) => root.querySelector(`[data-role="${role}"]`) as unknown as HTMLElement;
  const options = (role: string) => [...card(role).querySelectorAll('input[type=radio]')].map((i) => (i as unknown as HTMLInputElement).value);
  return { root, calls, card, options };
}

const RTX = 'NVIDIA GeForce RTX 4070 Ti SUPER';
const ids = (pred: (s: SensorInfo) => boolean) => catalog.filter(pred).map((s) => s.id);

test('shows the recommended sensor and its alternatives only, by default', async () => {
  const { options, card } = await mount(state(defaultHiddenDevices(catalog)));
  const rtxTemps = ids((s) => s.device === RTX && s.type === 'temperature');
  assert.deepEqual(options('gpuTemp').sort(), rtxTemps.sort());
  assert.match(card('gpuTemp').textContent ?? '', /recommended/);
});

test('"Show all sensors" reveals the others, without hidden devices', async () => {
  const hidden = ['AMD Radeon(TM) Graphics', 'HS80'];
  const { options, card } = await mount(state(hidden));
  const before = options('cpuTemp').length;
  (card('cpuTemp').querySelector('[data-show-all]') as unknown as HTMLButtonElement).click();
  await tick();
  const after = options('cpuTemp');
  assert.ok(after.length > before);
  const hiddenIds = new Set(ids((s) => hidden.includes(s.device)));
  assert.ok(after.every((id) => !hiddenIds.has(id)));
});

test('choosing a sensor saves the role', async () => {
  const { card, calls } = await mount(state([]));
  const radios = [...card('gpuTemp').querySelectorAll('input[type=radio]')] as unknown as HTMLInputElement[];
  const other = radios.find((r) => !r.checked)!;
  other.click();
  await tick();
  assert.deepEqual(calls[0], ['map', { gpuTemp: other.value }]);
});

test('toggling a device in Hidden devices saves the list', async () => {
  const { root, calls } = await mount(state(['HS80']));
  const box = root.querySelector('[data-device="HS80"]') as unknown as HTMLInputElement;
  assert.equal(box.checked, true);
  box.click();
  await tick();
  assert.deepEqual(calls[0], ['hidden', []]);
});

test('empty catalog says it is waiting for the LCD', async () => {
  const { root } = await mount({ catalog: [], map: recommend([]), hiddenDevices: [], choices: Object.fromEntries(SENSOR_ROLES.map((r) => [r, choicesFor(r, [], [])])) as SensorsState['choices'] });
  assert.match(root.textContent ?? '', /Waiting for the LCD/);
});
