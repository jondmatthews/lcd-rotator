import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THEMES as ALL_THEMES } from '../shared/themes.ts';
const noBackgrounds = () => Object.fromEntries(ALL_THEMES.map((t) => [t.id, null]));
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore, StoreConflict, StoreError, StoreMissing } from './store.ts';
import { emptySensorMap, recommend } from '../shared/sensor-roles.ts';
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
  assert.deepEqual(c.prefs, { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument', location: null });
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
  const c = s.patchPrefs({ weatherUnits: 'F' });
  assert.deepEqual(c.prefs, { sensorUnits: 'C', weatherUnits: 'F', clock24h: false, theme: 'instrument', location: null });
  assert.equal(c.version, 2);
  s.close();
});

test('patchPrefs rejects invalid units', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.patchPrefs({ sensorUnits: 'K' as 'C' }), StoreError);
  assert.throws(() => s.patchPrefs({ weatherUnits: 'K' as 'C' }), StoreError);
  assert.equal(s.getConfig().prefs.sensorUnits, 'C');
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
  assert.deepEqual(s.getSensorState(), { map: emptySensorMap(), chosen: emptySensorMap(), hiddenDevices: [], catalog: [] });
  s.close();
});

test('migrates a v1 database (keeps slides and prefs, adds sensor state)', () => {
  const db = tmpDb();
  const s = openStore(db);
  s.setSlides([slide('keep')]);
  s.patchPrefs({ sensorUnits: 'F' });
  s.close();
  const raw = new DatabaseSync(db);
  raw.exec("DELETE FROM meta WHERE key IN ('schema', 'sensorMap', 'hiddenDevices', 'catalog')");
  raw.close();
  const s2 = openStore(db);
  const c = s2.getConfig();
  assert.deepEqual(c.slides.map((x) => x.id), ['keep']);
  assert.equal(c.prefs.sensorUnits, 'F');
  assert.deepEqual(c.sensorMap, emptySensorMap());
  assert.deepEqual(s2.getSensorState().hiddenDevices, []);
  s2.close();
  const check = new DatabaseSync(db);
  assert.equal((check.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string }).value, '3');   // v1 migrates all the way to the current schema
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

const fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../shared/fixtures/device-catalog.json'), 'utf8'));

test('sensorMap in config is the effective map; explicit choices are kept separately', () => {
  const s = openStore(tmpDb());
  s.saveCatalog(fixture);
  const rec = recommend(fixture);
  assert.deepEqual(s.getConfig().sensorMap, rec);
  assert.deepEqual(s.getSensorState().chosen, emptySensorMap());
  const t3 = fixture.find((x: { name: string; device: string }) => x.device.startsWith('NVIDIA') && x.name === 'Temp #3').id;
  s.setSensorMap({ gpuTemp: t3 });
  assert.equal(s.getConfig().sensorMap.gpuTemp, t3);
  s.saveCatalog(fixture.filter((x: { id: string }) => x.id !== t3));   // sensor briefly missing
  assert.equal(s.getConfig().sensorMap.gpuTemp, rec.gpuTemp);
  assert.equal(s.getSensorState().chosen.gpuTemp, t3, 'choice survives');
  s.saveCatalog(fixture);
  assert.equal(s.getConfig().sensorMap.gpuTemp, t3);
  s.setSensorMap({ gpuTemp: null });   // back to recommended
  assert.equal(s.getConfig().sensorMap.gpuTemp, rec.gpuTemp);
  s.close();
});

test('a live (unsaved) catalog drives the effective map without being persisted', () => {
  const db = tmpDb();
  const s = openStore(db);
  s.setLiveCatalog([sensor('mock-coolant')].map((x) => ({ ...x, name: 'iCUE LINK TITAN II: Coolant Temp' })));
  assert.equal(s.getConfig().sensorMap.coolant, 'mock-coolant');
  assert.equal(s.getSensorState().catalog.length, 1);
  s.close();
  const s2 = openStore(db);
  assert.deepEqual(s2.getSensorState().catalog, []);
  assert.equal(s2.getConfig().sensorMap.coolant, null);
  s2.close();
});

test('slide saves conflict only with slide saves, not prefs or sensor changes', () => {
  const s = openStore(tmpDb());
  const sv = s.getConfig().slidesVersion;
  s.patchPrefs({ weatherUnits: 'F' });
  s.setSensorMap({ pump: 'p1' });
  assert.doesNotThrow(() => s.setSlides([slide('a')], sv));
  assert.throws(() => s.setSlides([slide('b')], sv), StoreConflict);
  s.close();
});

test('existing v2 databases get a slidesVersion', () => {
  const db = tmpDb();
  openStore(db).close();
  const raw = new DatabaseSync(db);
  raw.exec("DELETE FROM meta WHERE key = 'slidesVersion'");
  raw.close();
  const s = openStore(db);
  assert.equal(typeof s.getConfig().slidesVersion, 'number');
  assert.doesNotThrow(() => s.setSlides([slide('a')], s.getConfig().slidesVersion));
  s.close();
});

test('a v1/v2 single units preference becomes separate sensor and weather units', () => {
  const db = tmpDb();
  openStore(db).close();
  const raw = new DatabaseSync(db);
  raw.prepare("UPDATE meta SET value = ? WHERE key = 'prefs'").run(JSON.stringify({ units: 'F', clock24h: true }));
  raw.close();
  const s = openStore(db);
  assert.deepEqual(s.getConfig().prefs, { sensorUnits: 'F', weatherUnits: 'F', clock24h: true, theme: 'instrument', location: null });
  s.close();
});

test('sensor and weather units are independent; legacy {units} sets both', () => {
  const s = openStore(tmpDb());
  assert.deepEqual(s.patchPrefs({ sensorUnits: 'C', weatherUnits: 'F' }).prefs, { sensorUnits: 'C', weatherUnits: 'F', clock24h: false, theme: 'instrument', location: null });
  assert.deepEqual(s.patchPrefs({ units: 'F' } as never).prefs, { sensorUnits: 'F', weatherUnits: 'F', clock24h: false, theme: 'instrument', location: null });
  s.close();
});

test('theme: patch, persist across reopen, reject unknown', () => {
  const db = tmpDb();
  const s = openStore(db);
  assert.equal(s.patchPrefs({ theme: 'signal' }).prefs.theme, 'signal');
  assert.throws(() => s.patchPrefs({ theme: 'neon' as 'signal' }), StoreError);
  assert.equal(s.getConfig().prefs.theme, 'signal');
  s.close();
  const again = openStore(db);
  assert.equal(again.getConfig().prefs.theme, 'signal');
  again.close();
});

// ---- backgrounds ----
test('backgrounds: none by default', () => {
  const s = openStore(tmpDb());
  assert.deepEqual(s.getConfig().backgrounds, noBackgrounds());
  s.close();
});

test('backgrounds: setting a file uses the defaults, bumps version but not slidesVersion', () => {
  const s = openStore(tmpDb());
  const before = s.getConfig();
  const r = s.setBackgroundFile('signal', 'signal-aaaaaaaaaaaa.jpg');
  assert.deepEqual(r.config.backgrounds.signal, { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.15, blur: 6 });
  assert.equal(r.previous, null);
  assert.equal(r.config.version, before.version + 1);
  assert.equal(r.config.slidesVersion, before.slidesVersion);
  s.close();
});

test('backgrounds: a new file keeps the sliders and returns the old file', () => {
  const s = openStore(tmpDb());
  s.setBackgroundFile('signal', 'signal-aaaaaaaaaaaa.jpg');
  s.patchBackground('signal', { brightness: 0.3 });
  const r = s.setBackgroundFile('signal', 'signal-bbbbbbbbbbbb.jpg');
  assert.equal(r.previous, 'signal-aaaaaaaaaaaa.jpg');
  assert.deepEqual(r.config.backgrounds.signal, { file: 'signal-bbbbbbbbbbbb.jpg', brightness: 0.3, blur: 6 });
  s.close();
});

test('backgrounds: out-of-range or non-numeric slider values are rejected and nothing changes', () => {
  const s = openStore(tmpDb());
  s.setBackgroundFile('signal', 'signal-aaaaaaaaaaaa.jpg');
  for (const bad of [{ brightness: 0.5 }, { brightness: 0.04 }, { blur: 25 }, { blur: 2.5 }, { blur: -1 }, { brightness: 'x' }]) {
    assert.throws(() => s.patchBackground('signal', bad as never), StoreError, JSON.stringify(bad));
  }
  assert.deepEqual(s.getConfig().backgrounds.signal, { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.15, blur: 6 });
  assert.deepEqual(s.patchBackground('signal', { brightness: 0.4, blur: 0 }).backgrounds.signal, { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.4, blur: 0 });
  s.close();
});

test('backgrounds: sliders on a theme with no image throw StoreMissing', () => {
  const s = openStore(tmpDb());
  assert.throws(() => s.patchBackground('instrument', { blur: 3 }), StoreMissing);
  s.close();
});

test('backgrounds: clear returns the old file; values survive a reopen', () => {
  const db = tmpDb();
  const s = openStore(db);
  s.setBackgroundFile('signal', 'signal-aaaaaaaaaaaa.jpg');
  s.setBackgroundFile('instrument', 'instrument-cccccccccccc.jpg');
  s.patchBackground('instrument', { blur: 12 });
  const r = s.clearBackground('signal');
  assert.equal(r.previous, 'signal-aaaaaaaaaaaa.jpg');
  assert.equal(r.config.backgrounds.signal, null);
  assert.equal(s.clearBackground('signal').previous, null);
  s.close();
  const again = openStore(db);
  assert.deepEqual(again.getConfig().backgrounds, { ...noBackgrounds(), instrument: { file: 'instrument-cccccccccccc.jpg', brightness: 0.15, blur: 12 } });
  again.close();
});

// ---- one weather location for every slide (Settings) ----
const AUSTIN = { name: 'Austin, Texas', lat: 30.27, lon: -97.74 };
test('prefs: the weather location saves, clears, and rejects nonsense', () => {
  const s = openStore(tmpDb());
  assert.equal(s.getConfig().prefs.location, null);
  assert.deepEqual(s.patchPrefs({ location: AUSTIN }).prefs.location, AUSTIN);
  assert.throws(() => s.patchPrefs({ location: { name: 'x', lat: 200, lon: 0 } }), StoreError);
  assert.deepEqual(s.getConfig().prefs.location, AUSTIN);
  assert.equal(s.patchPrefs({ location: null }).prefs.location, null);
  s.close();
});

test('prefs: an older database takes its weather location from the first slide that had one', () => {
  const db = tmpDb();
  const s = openStore(db);
  s.setSlides([slide('a'), { ...slide('w'), type: 'weather-detail', settings: { location: null } }, { ...slide('c'), type: 'clock-weather', settings: { location: AUSTIN } }]);
  s.close();
  const raw = new DatabaseSync(db);
  raw.prepare("UPDATE meta SET value = ? WHERE key = 'prefs'").run(JSON.stringify({ sensorUnits: 'C', weatherUnits: 'F', clock24h: false, theme: 'signal' }));
  raw.close();
  const s2 = openStore(db);
  assert.deepEqual(s2.getConfig().prefs.location, AUSTIN);
  assert.equal(s2.getConfig().prefs.theme, 'signal');
  s2.patchPrefs({ location: null });   // cleared on purpose: never re-imported
  s2.close();
  const s3 = openStore(db);
  assert.equal(s3.getConfig().prefs.location, null);
  s3.close();
});
