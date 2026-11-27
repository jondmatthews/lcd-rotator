import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rotation, SELF_TIMED_CAP_MS, type RotationSlide } from './rotation.ts';
import { FakeScheduler } from './testing/fake-scheduler.ts';

const fixed = (id: string, durationMs = 1000): RotationSlide => ({ id, durationMs, selfTimed: false });
const selfT = (id: string): RotationSlide => ({ id, durationMs: 1000, selfTimed: true });

function make(slides: RotationSlide[]) {
  const sched = new FakeScheduler();
  const shown: (string | null)[] = [];
  const r = new Rotation(sched, (id) => shown.push(id));
  r.setSlides(slides);
  return { sched, shown, r };
}

test('start shows first, advances on duration, wraps', () => {
  const { sched, shown, r } = make([fixed('a', 1000), fixed('b', 2000)]);
  r.start();
  assert.deepEqual(shown, ['a']);
  sched.advance(999);
  assert.deepEqual(shown, ['a']);
  sched.advance(1);
  assert.deepEqual(shown, ['a', 'b']);
  sched.advance(2000);
  assert.deepEqual(shown, ['a', 'b', 'a']);
  assert.equal(r.current, 'a');
});

test('setSlides before start does not show anything', () => {
  const { shown } = make([fixed('a')]);
  assert.deepEqual(shown, []);
});

test('single slide re-shows on every advance', () => {
  const { sched, shown, r } = make([fixed('a', 1000)]);
  r.start();
  sched.advance(2000);
  assert.deepEqual(shown, ['a', 'a', 'a']);
});

test('self-timed slide advances only on done(current)', () => {
  const { sched, shown, r } = make([selfT('v'), fixed('b')]);
  r.start();
  sched.advance(60_000);
  assert.deepEqual(shown, ['v']);
  r.done('b');
  assert.deepEqual(shown, ['v']);
  r.done('v');
  assert.deepEqual(shown, ['v', 'b']);
});

test('self-timed slide is forced on after the cap', () => {
  const { sched, shown, r } = make([selfT('v'), fixed('b')]);
  r.start();
  sched.advance(SELF_TIMED_CAP_MS - 1);
  assert.deepEqual(shown, ['v']);
  sched.advance(1);
  assert.deepEqual(shown, ['v', 'b']);
});

test('pause stops advancing; resume restarts the full duration', () => {
  const { sched, shown, r } = make([fixed('a', 1000), fixed('b')]);
  r.start();
  sched.advance(900);
  r.pause();
  assert.equal(r.paused, true);
  sched.advance(10_000);
  assert.deepEqual(shown, ['a']);
  r.resume();
  assert.equal(r.paused, false);
  sched.advance(999);
  assert.deepEqual(shown, ['a']);
  sched.advance(1);
  assert.deepEqual(shown, ['a', 'b']);
});

test('done() while paused does not advance', () => {
  const { shown, r } = make([selfT('v'), fixed('b')]);
  r.start();
  r.pause();
  r.done('v');
  assert.deepEqual(shown, ['v']);
});

test('next/prev/goto while paused change slide and stay paused', () => {
  const { sched, shown, r } = make([fixed('a'), fixed('b'), fixed('c')]);
  r.start();
  r.pause();
  r.next();
  r.prev();
  r.prev();
  r.goto('b');
  assert.deepEqual(shown, ['a', 'b', 'a', 'c', 'b']);
  sched.advance(10_000);
  assert.equal(shown.length, 5);
  assert.equal(r.paused, true);
});

test('next while running restarts the timer for the new slide', () => {
  const { sched, shown, r } = make([fixed('a', 1000), fixed('b', 1000), fixed('c')]);
  r.start();
  sched.advance(900);
  r.next();
  sched.advance(900);
  assert.deepEqual(shown, ['a', 'b']);
  sched.advance(100);
  assert.deepEqual(shown, ['a', 'b', 'c']);
});

test('goto and interrupt with unknown id do nothing', () => {
  const { sched, shown, r } = make([fixed('a'), fixed('b')]);
  r.start();
  r.goto('zzz');
  r.interrupt('zzz', 5000);
  assert.deepEqual(shown, ['a']);
  sched.advance(1000);
  assert.deepEqual(shown, ['a', 'b']);
});

test('interrupt shows target, then returns to the previous slide with full duration', () => {
  const { sched, shown, r } = make([fixed('a', 1000), fixed('b', 1000), fixed('alert', 1000)]);
  r.start();
  sched.advance(500);
  r.interrupt('alert', 3000);
  assert.deepEqual(shown, ['a', 'alert']);
  sched.advance(2999);
  assert.deepEqual(shown, ['a', 'alert']);
  sched.advance(1);
  assert.deepEqual(shown, ['a', 'alert', 'a']);
  sched.advance(1000);
  assert.deepEqual(shown, ['a', 'alert', 'a', 'b']);
});

test('interrupt keeps paused state', () => {
  const { sched, shown, r } = make([fixed('a'), fixed('alert')]);
  r.start();
  r.pause();
  r.interrupt('alert', 2000);
  sched.advance(2000);
  assert.deepEqual(shown, ['a', 'alert', 'a']);
  assert.equal(r.paused, true);
  sched.advance(10_000);
  assert.equal(shown.length, 3);
});

test('second interrupt replaces the hold but keeps the original return target', () => {
  const { sched, shown, r } = make([fixed('a'), fixed('x'), fixed('y')]);
  r.start();
  r.interrupt('x', 2000);
  sched.advance(1000);
  r.interrupt('y', 2000);
  sched.advance(1999);
  assert.deepEqual(shown, ['a', 'x', 'y']);
  sched.advance(1);
  assert.deepEqual(shown, ['a', 'x', 'y', 'a']);
});

test('setSlides drops current: shows slide now at same index, clamped', () => {
  const { shown, r } = make([fixed('a'), fixed('b'), fixed('c')]);
  r.start();
  r.goto('c');
  r.setSlides([fixed('a'), fixed('b')]);
  assert.equal(r.current, 'b');
  r.goto('a');
  r.setSlides([fixed('b'), fixed('c')]);
  assert.equal(r.current, 'b');
  assert.deepEqual(shown, ['a', 'c', 'b', 'a', 'b']);
});

test('setSlides keeps current: no onShow, timer not reset', () => {
  const { sched, shown, r } = make([fixed('a', 1000), fixed('b')]);
  r.start();
  sched.advance(600);
  r.setSlides([fixed('z'), fixed('a', 1000), fixed('b')]);
  assert.deepEqual(shown, ['a']);
  sched.advance(400);
  assert.deepEqual(shown, ['a', 'b']);
});

test('empty list shows null once and schedules nothing', () => {
  const { sched, shown, r } = make([]);
  r.start();
  assert.deepEqual(shown, [null]);
  r.next();
  r.prev();
  assert.deepEqual(shown, [null]);
  assert.equal(sched.pending, 0);
  assert.equal(r.current, null);
});

test('list becoming empty while running shows null and stops', () => {
  const { sched, shown, r } = make([fixed('a')]);
  r.start();
  r.setSlides([]);
  assert.deepEqual(shown, ['a', null]);
  assert.equal(sched.pending, 0);
  r.setSlides([fixed('b')]);
  assert.deepEqual(shown, ['a', null, 'b']);
});

test('durations beyond the browser timer limit are clamped, not fired immediately', () => {
  const { sched, shown, r } = make([fixed('a', 3_000_000_000), fixed('b')]);
  r.start();
  sched.advance(1000);
  assert.deepEqual(shown, ['a']);
  sched.advance(2 ** 31 - 1 - 1000 - 1);
  assert.deepEqual(shown, ['a'], 'not yet at the clamp');
  sched.advance(1);
  assert.deepEqual(shown, ['a', 'b'], 'fires at 2^31-1 ms');
});

test('interrupt target removed during the hold returns to the slide right away', () => {
  const { sched, shown, r } = make([fixed('a', 1000), fixed('alert')]);
  r.start();
  r.interrupt('alert', 60_000);
  r.setSlides([fixed('a', 1000)]);
  assert.deepEqual(shown, ['a', 'alert', 'a']);
  assert.equal(r.current, 'a');
  sched.advance(60_000);
  assert.equal(shown.filter((x) => x === 'alert').length, 1);
});

// --- Plan 3 review fixes: done() must always reach the screen ---------------------------------------
test('a lone self-timed slide that finishes at once is re-shown at most every 3 s (no tight loop)', () => {
  const sched = new FakeScheduler();
  const shown: (string | null)[] = [];
  let r!: Rotation;
  r = new Rotation(sched, (id) => { shown.push(id); if (id) sched.setTimeout(() => r.done(id), 0); });   // a visit that ends immediately
  r.setSlides([selfT('v')]);
  r.start();
  sched.advance(1000);
  assert.equal(shown.length, 1, `re-shown ${shown.length} times in 1 s`);
  sched.advance(2100);
  assert.equal(shown.length, 2);
  sched.advance(3000);
  assert.equal(shown.length, 3);
});

test('a lone self-timed slide that ran long enough moves on right away', () => {
  const { sched, shown, r } = make([selfT('v')]);
  r.start();
  sched.advance(5000);
  r.done('v');
  assert.deepEqual(shown, ['v', 'v']);
});

test('with other slides, a quick done still moves on at once', () => {
  const { shown, r } = make([selfT('v'), fixed('b')]);
  r.start();
  r.done('v');
  assert.deepEqual(shown, ['v', 'b']);
});

test('done while paused is remembered: resume moves on', () => {
  const { sched, shown, r } = make([selfT('v'), fixed('b')]);
  r.start();
  r.pause();
  r.done('v');
  sched.advance(60_000);
  assert.deepEqual(shown, ['v']);
  r.resume();
  assert.deepEqual(shown, ['v', 'b']);
});

test('a remembered done is dropped once another slide is shown', () => {
  const { shown, r } = make([selfT('v'), fixed('b'), fixed('c')]);
  r.start();
  r.pause();
  r.done('v');
  r.goto('c');
  r.resume();
  assert.deepEqual(shown, ['v', 'c']);
});

test('pausing during the lone-slide wait keeps the finished visit: resume shows it again', () => {
  const { sched, shown, r } = make([selfT('v')]);
  r.start();
  r.done('v');            // finished at once: waits up to 3 s
  r.pause();
  sched.advance(10_000);
  assert.deepEqual(shown, ['v']);
  r.resume();
  assert.deepEqual(shown, ['v', 'v']);
});
