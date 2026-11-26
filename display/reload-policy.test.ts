import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { FORCED_RELOAD_KEY, FORCED_RELOAD_WINDOW_MS, shouldReload } from './reload-policy.ts';

const storage = () => new Window().localStorage as unknown as Storage;

test('a live display always reloads and remembers when', () => {
  const s = storage();
  assert.equal(shouldReload(s, 'live', 1000), true);
  assert.equal(shouldReload(s, 'live', 2000), true);
  assert.equal(Number(s.getItem(FORCED_RELOAD_KEY)), 2000);
});

test('a cached display reloads once, then not again within the window', () => {
  const s = storage();
  assert.equal(shouldReload(s, 'cached', 1000), true);
  assert.equal(shouldReload(s, 'cached', 1000 + FORCED_RELOAD_WINDOW_MS - 1), false);
  assert.equal(shouldReload(s, 'cached', 1000 + FORCED_RELOAD_WINDOW_MS), true);
});

test('corrupt or unavailable storage still allows a reload', () => {
  const s = storage();
  s.setItem(FORCED_RELOAD_KEY, 'garbage');
  assert.equal(shouldReload(s, 'cached', 5), true);
  const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } } as unknown as Storage;
  assert.equal(shouldReload(broken, 'cached', 5), true);
});
