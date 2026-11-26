import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { applyDefaults } from './sensor-defaults.ts';
import { emptySensorMap, recommend } from '../shared/sensor-roles.ts';
import type { SensorInfo } from '../shared/protocol.ts';

const catalog: SensorInfo[] = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../shared/fixtures/device-catalog.json'), 'utf8'));
const rec = recommend(catalog);

test('fills null roles from the recommendation', () => {
  assert.deepEqual(applyDefaults(emptySensorMap(), catalog), rec);
});

test('keeps a user choice that still exists', () => {
  const other = catalog.find((s) => s.device.startsWith('NVIDIA') && s.name === 'Temp #3')!.id;
  const patch = applyDefaults({ ...rec, gpuTemp: other }, catalog);
  assert.deepEqual(patch, {});
});

test('missing mapped id is re-recommended', () => {
  const patch = applyDefaults({ ...rec, coolant: 'gone-after-reboot' }, catalog);
  assert.deepEqual(patch, { coolant: rec.coolant });
});

test('a role with nothing to recommend stays out of the patch', () => {
  assert.deepEqual(applyDefaults(emptySensorMap(), []), {});
});
