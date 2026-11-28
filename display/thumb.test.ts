import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readThumbFlag, thumbConfig, THUMB_SLIDE_MS } from './thumb.ts';
import { emptySensorMap } from '../shared/sensor-roles.ts';
import { normalizeBackgrounds, type DisplayConfig } from '../shared/protocol.ts';

const cfg = (): DisplayConfig => ({
  version: 3, slidesVersion: 2,
  slides: [{ id: 'a', type: 'clock-weather', enabled: true, durationSec: 20, settings: { x: 1 } }, { id: 'b', type: 'system-stats', enabled: false, durationSec: 45, settings: {} }],
  prefs: { sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' },
  sensorMap: emptySensorMap(),
  backgrounds: normalizeBackgrounds({ signal: { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.2, blur: 4 } }),
  playlists: [],
});

test('thumbConfig forces the card\'s theme and a short dwell per slide, without touching the input', () => {
  const input = cfg();
  const out = thumbConfig(input, 'signal');
  assert.equal(out.prefs.theme, 'signal');
  assert.deepEqual(out.slides.map((s) => s.durationSec), [THUMB_SLIDE_MS / 1000, THUMB_SLIDE_MS / 1000]);
  assert.deepEqual(out.slides.map((s) => [s.id, s.enabled, s.settings]), [['a', true, { x: 1 }], ['b', false, {}]]);
  assert.deepEqual(out.backgrounds, input.backgrounds);
  assert.deepEqual(input, cfg(), 'input unchanged');
  assert.equal(thumbConfig(input, 'neon').prefs.theme, 'instrument');
  assert.equal(thumbConfig(input, null).prefs.theme, 'instrument');
});

test('readThumbFlag', () => {
  assert.equal(readThumbFlag({}), null);
  assert.equal(readThumbFlag({ __rotatorThumb: 'x' }), null);
  assert.deepEqual(readThumbFlag({ __rotatorThumb: { theme: 'signal' } }), { theme: 'signal', follow: false });
  assert.deepEqual(readThumbFlag({ __rotatorThumb: { theme: null, follow: true } }), { theme: null, follow: true });
});

test('follow mode (the Now page): the LCD\'s own theme and slides, unchanged', () => {
  const input = cfg();
  const out = thumbConfig(input, null, [], true);
  assert.equal(out.prefs.theme, 'instrument');
  assert.deepEqual(out.slides, input.slides);
  assert.equal(thumbConfig({ ...input, prefs: { ...input.prefs, theme: 'signal' } }, null, [], true).prefs.theme, 'signal');
});

// ---- review fixes: sensors in preview mode ----
import { createThumbSensors } from './thumb.ts';
import type { SensorSource } from './sensors.ts';
import type { SensorInfo } from '../shared/protocol.ts';

const cpu = (id: string): SensorInfo => ({ id, device: 'AMD Ryzen 9 9900X', name: 'Package', type: 'temperature', kind: 'package', units: '°C', value: '50' });
const source = (lists: SensorInfo[][]): SensorSource & { calls: number } => {
  const s = { calls: 0, list: async () => lists[Math.min(s.calls++, lists.length - 1)]!, value: () => null, subscribe: () => () => {} };
  return s;
};

test('thumbConfig maps unassigned sensor roles from the catalog the preview is using (fresh install → mock readings)', () => {
  const out = thumbConfig(cfg(), 'signal', [cpu('mock-cpu-temp')]);
  assert.equal(out.sensorMap.cpuTemp, 'mock-cpu-temp');
  const chosen = { ...cfg(), sensorMap: { ...emptySensorMap(), cpuTemp: 'device-cpu' } };
  assert.equal(thumbConfig(chosen, 'signal', [cpu('device-cpu'), cpu('other')]).sensorMap.cpuTemp, 'device-cpu', "the LCD's mapping wins");
});

test('createThumbSensors: mock until the server has a catalog, then the server; reports when anything changed', async () => {
  const server = source([[], [], [cpu('c')], [cpu('c'), cpu('d')], [cpu('c'), cpu('d')]]);
  let mocks = 0;
  const mock = source([[cpu('mock-cpu-temp')]]);
  const ts = createThumbSensors(server, () => { mocks++; return mock; });
  assert.equal(await ts.refresh(), true);
  assert.equal(ts.source, mock);
  assert.deepEqual(ts.catalog.map((s) => s.id), ['mock-cpu-temp']);
  assert.equal(await ts.refresh(), false, 'nothing changed');
  assert.equal(await ts.refresh(), true, 'the LCD reported: switch to the server');
  assert.equal(ts.source, server);
  assert.deepEqual(ts.catalog.map((s) => s.id), ['c']);
  assert.equal(await ts.refresh(), true, 'the catalog gained a sensor');
  assert.deepEqual(ts.catalog.map((s) => s.id), ['c', 'd']);
  assert.equal(await ts.refresh(), false);
  assert.equal(mocks, 1, 'one mock, made once');
});
