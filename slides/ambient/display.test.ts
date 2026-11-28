import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide, { clockText, makeStars, stepStars } from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

test('stars move toward the viewer and wrap back to the far end', () => {
  let seed = 1;
  const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const stars = makeStars(50, rand);
  assert.equal(stars.length, 50);
  assert.ok(stars.every((s) => s.z > 0 && s.z <= 1));
  const before = stars.map((s) => s.z);
  stepStars(stars, 0.01, rand);
  assert.ok(stars.every((s, i) => s.z < before[i]! || s.z > 0.9), 'closer, or wrapped to the back');
});

test('clockText follows the 12/24-hour preference', () => {
  const d = new Date(2026, 10, 28, 21, 5);
  assert.equal(clockText(d, false), '9:05');
  assert.equal(clockText(d, true), '21:05');
});

test('animates only while shown; the clock can be off or on', () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  let frames = 0;
  const raf = win.requestAnimationFrame.bind(win);
  (win as unknown as { requestAnimationFrame: (cb: FrameRequestCallback) => unknown }).requestAnimationFrame = (cb) => { frames++; return raf(cb); };
  const ctx = { settings: { style: 'stars', clock: 'corner', speed: 'normal' }, prefs: { clock24h: false }, now: () => new Date(2026, 10, 28, 9, 5).getTime(), thumb: false,
    log: { debug() {}, info() {}, warn() {}, error() {} } } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  assert.equal(m.fps, 30);
  assert.equal(frames, 0, 'nothing runs before it is shown');
  m.show();
  assert.ok(frames > 0);
  assert.equal(root.querySelector('.am-clock')!.textContent, '9:05');
  m.hide();
  const after = frames;
  m.update({ style: 'aurora', clock: 'off', speed: 'slow' }, { clock24h: false } as never);
  assert.equal((root.querySelector('.am-clock') as HTMLElement).hidden, true);
  assert.equal(frames, after, 'hidden: still nothing scheduled');
  m.destroy();
  void win.happyDOM.close();
});

test('a preview on the control page draws once and never starts an animation loop', () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  let frames = 0;
  (win as unknown as { requestAnimationFrame: (cb: FrameRequestCallback) => unknown }).requestAnimationFrame = () => { frames++; return 1; };
  const ctx = { settings: { style: 'flow', clock: 'off' }, prefs: {}, now: () => 0, thumb: true, log: { warn() {} } } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  assert.equal(frames, 0);
  m.destroy();
  void win.happyDOM.close();
});

test('paints at most 30 times a second however often the browser asks', () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const queue: FrameRequestCallback[] = [];
  (win as unknown as { requestAnimationFrame: (cb: FrameRequestCallback) => unknown }).requestAnimationFrame = (cb) => { queue.push(cb); return queue.length; };
  const ctx = { settings: { style: 'stars', clock: 'off' }, prefs: {}, now: () => 0, thumb: false, log: { warn() {} } } as unknown as SlideContext;
  const m = slide.mount(root, ctx) as ReturnType<typeof slide.mount> & { painted(): number };
  m.show();
  for (let t = 0; t <= 1000; t += 1000 / 120) queue.shift()?.(t);   // a 120 Hz display for one second
  assert.ok(m.painted() <= 31 && m.painted() >= 28, `painted ${m.painted()} times`);
  m.destroy();
  void win.happyDOM.close();
});
