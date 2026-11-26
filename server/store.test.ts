import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore, StoreConflict, StoreError } from './store.ts';
import { emptySensorMap } from '../shared/sensor-roles.ts';
import type { SlideInstance } from '../shared/protocol.ts';

const tmpDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-store-')), 'sub', 'rotator.db');
const slide = (id: string, over: Partial<SlideInstance> = {}): SlideInstance =>
  ({ id, type: 'clock-weather', enabled: true, durationSec: 10, settings: {}, ...over });

test('seeds defaults on first open', () => {
  const s = openStore(tmpDb());
  const c = s.getConfig();
  assert.equal(c.version, 1);
  assert.deepEqual(c.slides, [
    { id: 'clock-1', type: 'clock-weather', enabled: true, durationSec: 20, settings: {} },
    { id: 'test-card-1', type: 'test-card', enabled: false, durationSec: 15, settings: { fps: 30 } },
  ]);
  assert.deepEqual(c.prefs, { units: 'C', clock24h: false });
  s.close();
});

test('setSlides persists order and bumps version', () => {
  const db = tmpDb();
  const s = openStore(db);
  s.setSlides([slide('b'), slide('a', { settings: { x: 1 } })]);
  s.close();
  const s2 = openStore(db);
  const c = s2.getConfig();
  assert.equal(c.version, 2);
  assert.deepEqual(c.slides.map((x) => x.id), ['b', 'a']);
  assert.deepEqual(c.slides[1]!.settings, { x: 1 });
  s2.close();
});

test('rejects duplicate ids and leaves store unchanged', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.setSlides([slide('a'), slide('a')]), (e: unknown) => e instanceof StoreError && /duplicate/.test((e as Error).message));
  assert.equal(s.getConfig().version, 1);
  assert.equal(s.getConfig().slides.length, 2);
  s.close();
});

test('rejects durationSec below 3', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.setSlides([slide('a', { durationSec: 2 })]), StoreError);
  assert.equal(s.getConfig().version, 1);
  s.close();
});

test('rejects empty type', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.setSlides([slide('a', { type: '' })]), StoreError);
  s.close();
});

test('rejects non-array and malformed slides', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.setSlides({} as unknown as SlideInstance[]), StoreError);
  assert.throws(() => s.setSlides([{ id: 'a' } as unknown as SlideInstance]), StoreError);
  assert.equal(s.getConfig().version, 1);
  s.close();
});

test('patchPrefs merges and bumps version', () => {
  const s = openStore(tmpDb());
  const c = s.patchPrefs({ units: 'F' });
  assert.deepEqual(c.prefs, { units: 'F', clock24h: false });
  assert.equal(c.version, 2);
  s.close();
});

test('patchPrefs rejects invalid units', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.patchPrefs({ units: 'K' as 'C' }), StoreError);
  assert.equal(s.getConfig().prefs.units, 'C');
  s.close();
});

test('rejects durationSec above one day', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.setSlides([slide('a', { durationSec: 86_401 })]), StoreError);
  assert.doesNotThrow(() => s.setSlides([slide('a', { durationSec: 86_400 })]));
  s.close();
});

const sensor = (id: string, device = 'D') => ({ id, device, name: id, type: 'temperature', kind: 'default', units: '°C', value: '1' });

test('new store has schema 2 and an empty sensor map', () => {
  const s = openStore(tmpDb());
  assert.deepEqual(s.getConfig().sensorMap, emptySensorMap());
  assert.deepEqual(s.getSensorState(), { map: emptySensorMap(), hiddenDevices: [], catalog: [] });
  s.close();
});

test('migrates a v1 database (keeps slides and prefs, adds sensor state)', () => {
  const db = tmpDb();
  const s = openStore(db);
  s.setSlides([slide('keep')]);
  s.patchPrefs({ units: 'F' });
  s.close();
  const raw = new DatabaseSync(db);
  raw.exec("DELETE FROM meta WHERE key IN ('schema', 'sensorMap', 'hiddenDevices', 'catalog')");
  raw.close();
  const s2 = openStore(db);
  const c = s2.getConfig();
  assert.deepEqual(c.slides.map((x) => x.id), ['keep']);
  assert.equal(c.prefs.units, 'F');
  assert.deepEqual(c.sensorMap, emptySensorMap());
  assert.deepEqual(s2.getSensorState().hiddenDevices, []);
  s2.close();
  const check = new DatabaseSync(db);
  assert.equal((check.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string }).value, '2');
  check.close();
});

test('stale version rejected', () => {
  const s = openStore(tmpDb());
  s.setSlides([slide('a')], 1);
  assert.equal(s.getConfig().version, 2);
  assert.throws(() => s.setSlides([slide('b')], 1), (e: unknown) => e instanceof StoreConflict && e instanceof StoreError);
  assert.deepEqual(s.getConfig().slides.map((x) => x.id), ['a']);
  s.setSlides([slide('c')]);   // no expectedVersion: no check
  s.close();
});

test('setSensorMap merges and bumps version', () => {
  const s = openStore(tmpDb());
  s.setSensorMap({ coolant: 'c1' });
  const c = s.setSensorMap({ pump: 'p1' });
  assert.equal(c.version, 3);
  assert.deepEqual(c.sensorMap, { ...emptySensorMap(), coolant: 'c1', pump: 'p1' });
  s.close();
});

test('unknown role or bad id rejected', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.setSensorMap({ fanSpeed: 'x' } as never), StoreError);
  assert.throws(() => s.setSensorMap({ pump: 5 } as never), StoreError);
  assert.equal(s.getConfig().version, 1);
  s.close();
});

test('hidden devices and catalog round-trip without bumping version', () => {
  const db = tmpDb();
  const s = openStore(db);
  s.setHiddenDevices(['HS80', 'AMD Radeon(TM) Graphics']);
  s.saveCatalog([sensor('a'), sensor('b', 'E')]);
  assert.equal(s.getConfig().version, 1);
  s.close();
  const s2 = openStore(db);
  const st = s2.getSensorState();
  assert.deepEqual(st.hiddenDevices, ['HS80', 'AMD Radeon(TM) Graphics']);
  assert.deepEqual(st.catalog.map((x) => x.id), ['a', 'b']);
  assert.throws(() => s2.setHiddenDevices('HS80' as never), StoreError);
  s2.close();
});
