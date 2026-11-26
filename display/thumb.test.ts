import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readThumbFlag, thumbConfig, THUMB_SLIDE_MS } from './thumb.ts';
import { emptySensorMap } from '../shared/sensor-roles.ts';
import type { DisplayConfig } from '../shared/protocol.ts';

const cfg = (): DisplayConfig => ({
  version: 3, slidesVersion: 2,
  slides: [{ id: 'a', type: 'clock-weather', enabled: true, durationSec: 20, settings: { x: 1 } }, { id: 'b', type: 'system-stats', enabled: false, durationSec: 45, settings: {} }],
  prefs: { sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' },
  sensorMap: emptySensorMap(),
  backgrounds: { instrument: null, signal: { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.2, blur: 4 } },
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
  assert.deepEqual(readThumbFlag({ __rotatorThumb: { theme: 'signal' } }), { theme: 'signal' });
});
