import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { choicesFor, defaultHiddenDevices, effectiveMap, emptySensorMap, gpuDevice, isUsable, recommend, ROLE_LABELS } from './sensor-roles.ts';
import { SENSOR_ROLES, type SensorInfo } from './protocol.ts';

const catalog: SensorInfo[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/device-catalog.json'), 'utf8'));
const byId = (id: string | null) => catalog.find((s) => s.id === id);
const RTX = 'NVIDIA GeForce RTX 4070 Ti SUPER';
const RYZEN = 'AMD Ryzen 9 9900X';

test('roles and labels', () => {
  assert.deepEqual(SENSOR_ROLES, ['cpuTemp', 'cpuLoad', 'gpuTemp', 'gpuLoad', 'coolant', 'pump']);
  assert.equal(ROLE_LABELS.coolant, 'Coolant');
  assert.deepEqual(emptySensorMap(), { cpuTemp: null, cpuLoad: null, gpuTemp: null, gpuLoad: null, coolant: null, pump: null });
});

test('recommend picks the sensors Jon actually uses', () => {
  const m = recommend(catalog);
  assert.equal(byId(m.coolant)?.name, 'iCUE LINK TITAN II: Coolant Temp');
  assert.equal(byId(m.pump)?.name, 'iCUE LINK TITAN II: Pump');
  assert.deepEqual([byId(m.cpuTemp)?.device, byId(m.cpuTemp)?.name], [RYZEN, 'Package']);
  assert.deepEqual([byId(m.cpuLoad)?.device, byId(m.cpuLoad)?.name], [RYZEN, 'Load']);
  assert.deepEqual([byId(m.gpuLoad)?.device, byId(m.gpuLoad)?.kind], [RTX, 'gpu-load']);
  assert.deepEqual([byId(m.gpuTemp)?.device, byId(m.gpuTemp)?.name], [RTX, 'Temp #1']);
});

test('the discrete GPU wins and the integrated one is hidden by default', () => {
  assert.equal(gpuDevice(catalog), RTX);
  assert.deepEqual(defaultHiddenDevices(catalog), ['AMD Radeon(TM) Graphics']);
});

test('empty-device duplicates are never offered', () => {
  for (const role of SENSOR_ROLES) {
    const c = choicesFor(role, catalog, []);
    for (const s of [c.recommended, ...c.alternatives, ...c.others].filter(Boolean) as SensorInfo[]) {
      assert.ok(isUsable(s), `${role} offered unusable ${s.name}`);
    }
  }
});

test('gpuTemp alternatives are the other RTX temperatures only', () => {
  const c = choicesFor('gpuTemp', catalog, defaultHiddenDevices(catalog));
  assert.equal(c.recommended?.name, 'Temp #1');
  assert.deepEqual(c.alternatives.map((s) => `${s.device}/${s.name}`).sort(), [`${RTX}/Temp #2`, `${RTX}/Temp #3`]);
});

test('others exclude hidden devices and the recommended/alternatives', () => {
  const hidden = ['AMD Radeon(TM) Graphics', 'HS80'];
  const c = choicesFor('cpuTemp', catalog, hidden);
  assert.ok(c.others.length > 0);
  assert.ok(c.others.every((s) => !hidden.includes(s.device)));
  const shown = new Set([c.recommended?.id, ...c.alternatives.map((s) => s.id)]);
  assert.ok(c.others.every((s) => !shown.has(s.id)));
});

test('empty catalog gives no recommendations', () => {
  assert.deepEqual(recommend([]), emptySensorMap());
  assert.equal(gpuDevice([]), null);
  assert.deepEqual(choicesFor('pump', [], []), { recommended: null, alternatives: [], others: [] });
});

test('load roles do not offer unrelated load counters as alternatives', () => {
  const gpu = choicesFor('gpuLoad', catalog, []);
  assert.equal(gpu.recommended?.kind, 'gpu-load');
  assert.deepEqual(gpu.alternatives.map((s) => s.name), []);
  const cpu = choicesFor('cpuLoad', catalog, []);
  assert.deepEqual(cpu.alternatives.map((s) => s.name), []);
  // the counters are still reachable under "others"
  assert.ok(gpu.others.some((s) => s.name === 'Memory Load' && s.device === RTX));
});

test('effectiveMap: no choices means the recommendation', () => {
  assert.deepEqual(effectiveMap(emptySensorMap(), catalog), recommend(catalog));
});

test('effectiveMap: a choice that iCUE reports wins', () => {
  const t3 = catalog.find((s) => s.device === RTX && s.name === 'Temp #3')!.id;
  assert.equal(effectiveMap({ ...emptySensorMap(), gpuTemp: t3 }, catalog).gpuTemp, t3);
});

test('effectiveMap: a missing choice falls back to the recommendation but is used again when it returns', () => {
  const t3 = catalog.find((s) => s.device === RTX && s.name === 'Temp #3')!.id;
  const chosen = { ...emptySensorMap(), gpuTemp: t3 };
  const partial = catalog.filter((s) => s.id !== t3);
  assert.equal(effectiveMap(chosen, partial).gpuTemp, recommend(partial).gpuTemp);
  assert.equal(effectiveMap(chosen, catalog).gpuTemp, t3);
});

test('effectiveMap: empty catalog keeps the choices as-is', () => {
  const chosen = { ...emptySensorMap(), pump: 'x' };
  assert.deepEqual(effectiveMap(chosen, []), chosen);
});
