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
