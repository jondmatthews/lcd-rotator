import { test } from 'node:test';
import assert from 'node:assert/strict';
import { move, newInstance, validateDraft } from './slide-edit.ts';
import type { SlideTypeInfo } from './api.ts';
import type { SlideInstance } from '../shared/protocol.ts';

const clock: SlideTypeInfo = { type: 'clock-weather', name: 'Clock', version: '1', settings: [{ key: 'location', label: 'L', kind: 'location', default: null }] };
const card: SlideTypeInfo = { type: 'test-card', name: 'Card', version: '1', settings: [{ key: 'fps', label: 'F', kind: 'number', default: 30 }] };
const inst = (id: string, over: Partial<SlideInstance> = {}): SlideInstance => ({ id, type: 'clock-weather', enabled: true, durationSec: 20, settings: {}, ...over });

test('newInstance makes unique ids and default settings', () => {
  assert.deepEqual(newInstance(card, []), { id: 'test-card-1', type: 'test-card', enabled: true, durationSec: 20, settings: { fps: 30 } });
  const existing = [inst('clock-weather-1'), inst('clock-weather-3')];
  assert.equal(newInstance(clock, existing).id, 'clock-weather-2');
  assert.deepEqual(newInstance(clock, existing).settings, { location: null });
});

test('move up/down and bounds', () => {
  const list = [inst('a'), inst('b'), inst('c')];
  assert.deepEqual(move(list, 'b', -1).map((s) => s.id), ['b', 'a', 'c']);
  assert.deepEqual(move(list, 'b', 1).map((s) => s.id), ['a', 'c', 'b']);
  assert.deepEqual(move(list, 'a', -1).map((s) => s.id), ['a', 'b', 'c']);
  assert.deepEqual(move(list, 'c', 1).map((s) => s.id), ['a', 'b', 'c']);
  assert.deepEqual(move(list, 'zzz', 1).map((s) => s.id), ['a', 'b', 'c']);
  assert.deepEqual(list.map((s) => s.id), ['a', 'b', 'c'], 'input not mutated');
});

test('validateDraft catches duration and duplicates', () => {
  assert.equal(validateDraft([inst('a'), inst('b')]), null);
  assert.match(validateDraft([inst('a', { durationSec: 2 })]) ?? '', /3/);
  assert.match(validateDraft([inst('a', { durationSec: 86_401 })]) ?? '', /86400|1 day/);
  assert.match(validateDraft([inst('a', { durationSec: 4.5 })]) ?? '', /whole/);
  assert.match(validateDraft([inst('a'), inst('a')]) ?? '', /duplicate/i);
});

import { slideSummary } from './slide-edit.ts';
import type { SettingField } from '../display/slide-api.ts';

const VIDEO_FIELDS: SettingField[] = [
  { key: 'playlist', label: 'Playlist', kind: 'playlist', default: 'main' },
  { key: 'itemsPerVisit', label: 'Videos per visit', kind: 'number', default: 1, min: 1, max: 20 },
  { key: 'overlay', label: 'Show time and a temperature', kind: 'boolean', default: false },
  { key: 'overlayRole', label: 'Temperature shown', kind: 'select', default: 'gpuTemp', when: 'overlay',
    options: [{ value: 'gpuTemp', label: 'GPU temp' }, { value: 'cpuTemp', label: 'CPU temp' }] },
];
const PLAYLISTS = [{ id: 'main', name: 'Main' }, { id: 'p1', name: 'Hackers' }];
const vslide = (settings: Record<string, unknown>, durationSec = 60): SlideInstance => ({ id: 'video-1', type: 'video', enabled: true, durationSec, settings });

test('slideSummary: a video slide names its playlist and says the duration is per video', () => {
  assert.equal(slideSummary(vslide({ playlist: 'p1', itemsPerVisit: 2, overlay: true, overlayRole: 'cpuTemp' }), VIDEO_FIELDS, PLAYLISTS),
    'Up to 1 min each · Plays Hackers · Videos per visit 2 · Show time and a temperature · CPU temp');
});

test('slideSummary: a setting shown only while a switch is on is left out while it is off', () => {
  assert.equal(slideSummary(vslide({ playlist: 'main', itemsPerVisit: 1, overlay: false, overlayRole: 'cpuTemp' }), VIDEO_FIELDS, PLAYLISTS),
    'Up to 1 min each · Plays Main · Videos per visit 1');
});

test('slideSummary: a deleted playlist plays Main; other slides lead with their duration', () => {
  assert.equal(slideSummary(vslide({ playlist: 'gone' }), VIDEO_FIELDS, PLAYLISTS), 'Up to 1 min each · Plays Main · Videos per visit 1');
  const clock: SlideInstance = { id: 'clock-1', type: 'clock-weather', enabled: true, durationSec: 20, settings: { location: { name: 'Austin, Texas', lat: 1, lon: 2 } } };
  assert.equal(slideSummary(clock, [{ key: 'location', label: 'Location', kind: 'location', default: null }], PLAYLISTS), '20 s · Austin, Texas');
});
