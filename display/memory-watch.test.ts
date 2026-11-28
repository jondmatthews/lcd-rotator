import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createMemoryWatch, MEMORY_RELOAD_KEY, MEMORY_RELOAD_WINDOW_MS } from './memory-watch.ts';

const MB = 1_000_000;
const storage = () => new Window().localStorage as unknown as Storage;
function setup(now = 1_000_000_000) {
  const logs: { level: string; msg: string; data?: unknown }[] = [];
  const log = { info: (msg: string, data?: unknown) => logs.push({ level: 'info', msg, data }), warn: (msg: string, data?: unknown) => logs.push({ level: 'warn', msg, data }) };
  const clock = { now };
  const s = storage();
  const watch = createMemoryWatch({ storage: s, now: () => clock.now, log });
  return { watch, logs, clock, s };
}

test('below 150 MB nothing is logged and no reload is due', () => {
  const { watch, logs } = setup();
  for (const used of [10 * MB, 100 * MB, 149 * MB]) watch.check(used);
  assert.deepEqual(logs, []);
  assert.equal(watch.reloadDue(), false);
});

test('150 MB warns once, then again only after another 50 MB', () => {
  const { watch, logs } = setup();
  watch.check(150 * MB);
  watch.check(160 * MB);
  watch.check(199 * MB);
  assert.equal(logs.length, 1);
  assert.deepEqual(logs[0], { level: 'warn', msg: 'memory high', data: { mb: 150 } });
  watch.check(200 * MB);
  assert.equal(logs.length, 2);
  assert.deepEqual(logs[1]!.data, { mb: 200 });
  assert.equal(watch.reloadDue(), false);
});

test('300 MB makes a reload due at the next slide change, remembered across the reload', () => {
  const { watch, logs, s, clock } = setup();
  watch.check(310 * MB);
  assert.ok(logs.some((l) => l.level === 'warn' && l.msg === 'memory too high: reloading at the next slide change'));
  assert.equal(watch.reloadDue(), true);
  assert.equal(Number(s.getItem(MEMORY_RELOAD_KEY)), clock.now);
});

test('no second memory reload within an hour (no loop), and that is said once', () => {
  const { watch, logs, s, clock } = setup();
  s.setItem(MEMORY_RELOAD_KEY, String(clock.now - MEMORY_RELOAD_WINDOW_MS + 60_000));
  watch.check(320 * MB);
  assert.equal(watch.reloadDue(), false);
  watch.check(330 * MB);
  assert.equal(watch.reloadDue(), false);
  assert.equal(logs.filter((l) => l.msg === 'memory too high, but the display reloaded for memory within the hour').length, 1);
  clock.now += 60_000;
  watch.check(340 * MB);
  assert.equal(watch.reloadDue(), true);
});

test('a reading that falls back under 300 MB cancels a due reload', () => {
  const { watch } = setup();
  watch.check(305 * MB);
  watch.check(120 * MB);
  assert.equal(watch.reloadDue(), false);
});
