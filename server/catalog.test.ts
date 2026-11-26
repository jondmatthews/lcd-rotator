import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleCatalog } from './catalog.ts';
import { openStore } from './store.ts';
import { recommend } from '../shared/sensor-roles.ts';
import type { SensorInfo } from '../shared/protocol.ts';

const fixture: SensorInfo[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../shared/fixtures/device-catalog.json'), 'utf8'));
const store = () => openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-cat-')), 'r.db'));
const mock: SensorInfo[] = [{ id: 'mock-coolant', device: 'iCUE LINK System Hub', name: 'iCUE LINK TITAN II: Coolant Temp', type: 'temperature', kind: 'default', units: '°C', value: '28' }];

test('first device catalog is saved and hides the integrated GPU', () => {
  const s = store();
  assert.equal(handleCatalog(s, fixture, 'device').changed, true);
  assert.equal(s.getSensorState().catalog.length, fixture.length);
  assert.deepEqual(s.getSensorState().hiddenDevices, ['AMD Radeon(TM) Graphics']);
  s.close();
});

test("later device catalogs don't touch hidden devices", () => {
  const s = store();
  handleCatalog(s, fixture, 'device');
  s.setHiddenDevices([]);
  handleCatalog(s, fixture, 'device');
  assert.deepEqual(s.getSensorState().hiddenDevices, []);
  s.close();
});

test('an empty catalog is ignored', () => {
  const s = store();
  handleCatalog(s, fixture, 'device');
  s.setHiddenDevices(['HS80']);
  assert.equal(handleCatalog(s, [], 'device').changed, false);
  assert.equal(s.getSensorState().catalog.length, fixture.length);
  handleCatalog(s, fixture, 'device');
  assert.deepEqual(s.getSensorState().hiddenDevices, ['HS80']);
  s.close();
});

test('a browser (mock) catalog never replaces a real device catalog or choices', () => {
  const s = store();
  handleCatalog(s, fixture, 'device');
  const t3 = fixture.find((x) => x.device.startsWith('NVIDIA') && x.name === 'Temp #3')!.id;
  s.setSensorMap({ gpuTemp: t3 });
  assert.equal(handleCatalog(s, mock, 'browser').changed, false);
  assert.equal(s.getConfig().sensorMap.gpuTemp, t3);
  assert.equal(s.getSensorState().catalog.length, fixture.length);
  assert.equal(s.getConfig().sensorMap.coolant, recommend(fixture).coolant);
  s.close();
});

test('with no device ever seen, a browser catalog is used live (dev setup) but not saved', () => {
  const s = store();
  assert.equal(handleCatalog(s, mock, 'browser').changed, true);
  assert.equal(s.getConfig().sensorMap.coolant, 'mock-coolant');
  assert.deepEqual(s.getSensorState().hiddenDevices, []);
  s.close();
});
