import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { CONFIG_KEY, loadCachedConfig, saveCachedConfig } from './config-cache.ts';
import { normalizeBackgrounds, type DisplayConfig } from '../shared/protocol.ts';
import { emptySensorMap } from '../shared/sensor-roles.ts';

const cfg: DisplayConfig = {
  version: 3,
  slidesVersion: 2,
  slides: [{ id: 'a', type: 'clock-weather', enabled: true, durationSec: 5, settings: {} }],
  prefs: { sensorUnits: 'C', weatherUnits: 'C', clock24h: true, theme: 'instrument' },
  sensorMap: emptySensorMap(),
  backgrounds: normalizeBackgrounds(undefined),
  playlists: [],
};
const storage = () => new Window().localStorage as unknown as Storage;

test('round-trips a config', () => {
  const s = storage();
  saveCachedConfig(s, cfg);
  assert.deepEqual(loadCachedConfig(s), cfg);
});

test('missing or corrupt cache returns null', () => {
  const s = storage();
  assert.equal(loadCachedConfig(s), null);
  s.setItem(CONFIG_KEY, '{nope');
  assert.equal(loadCachedConfig(s), null);
  s.setItem(CONFIG_KEY, JSON.stringify({ version: 1 }));
  assert.equal(loadCachedConfig(s), null);
});

test('a throwing setItem does not propagate', () => {
  const s = { setItem() { throw new Error('QuotaExceeded'); }, getItem: () => null } as unknown as Storage;
  assert.doesNotThrow(() => saveCachedConfig(s, cfg));
});
