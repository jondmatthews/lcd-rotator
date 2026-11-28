import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { Stage, DEFAULT_FPS } from './stage.ts';
import type { MountedSlide, SlideContext, SlideModule } from './slide-api.ts';
import type { Logger } from './log.ts';
import type { Prefs, SlideInstance } from '../shared/protocol.ts';

const windows: Window[] = [];
afterEach(async () => { for (const w of windows.splice(0)) await w.happyDOM.close(); });

const prefs: Prefs = { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument' };
const inst = (id: string, type = 'ok', settings: Record<string, unknown> = {}): SlideInstance =>
  ({ id, type, enabled: true, durationSec: 5, settings });

function harness(extra: Record<string, SlideModule> = {}) {
  const win = new Window();
  windows.push(win);
  const root = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const calls: string[] = [];
  const errors: string[] = [];
  const fps: number[] = [];
  const log: Logger = { debug() {}, info() {}, warn() {}, error: (m) => { errors.push(m); } };
  const mod = (type: string, over: Partial<MountedSlide> = {}): SlideModule => ({
    type, name: type, description: 'A stub slide for tests.', version: '1', settings: [],
    mount: (el, ctx) => {
      calls.push(`mount:${ctx.settings.tag ?? type}`);
      el.textContent = type;
      return {
        show: () => calls.push(`show:${type}`), hide: () => calls.push(`hide:${type}`),
        update: (s) => calls.push(`update:${s.tag}`), destroy: () => calls.push(`destroy:${type}`), ...over,
      };
    },
  });
  const registry = new Map<string, SlideModule>([
    ['ok', mod('ok')],
    ['fast', mod('fast', { fps: 30 })],
    ['self', mod('self', { selfTimed: true })],
    ['bad-mount', { ...mod('bad-mount'), mount: () => { throw new Error('mount boom'); } }],
    ['bad-show', mod('bad-show', { show: () => { throw new Error('show boom'); } })],
    ...Object.entries(extra),
  ]);
  const stage = new Stage({
    root, registry, log, setFps: (n) => fps.push(n),
    makeContext: (i) => ({ settings: i.settings } as unknown as SlideContext),
  });
  return { win, root, stage, calls, errors, fps };
}

const sections = (root: HTMLElement) => [...root.querySelectorAll('section.slide')].map((s) => (s as HTMLElement).dataset.slideId);

test('sync mounts one section per instance', () => {
  const { root, stage } = harness();
  stage.sync([inst('a'), inst('b', 'fast')], prefs);
  assert.deepEqual(sections(root), ['a', 'b']);
  assert.deepEqual(stage.mountedIds, ['a', 'b']);
});

test('re-sync with changed settings calls update, not a remount', () => {
  const { stage, calls } = harness();
  stage.sync([inst('a', 'ok', { tag: 'v1' })], prefs);
  stage.sync([inst('a', 'ok', { tag: 'v2' })], prefs);
  stage.sync([inst('a', 'ok', { tag: 'v2' })], prefs);
  assert.deepEqual(calls, ['mount:v1', 'update:v2']);
});

test('changed prefs trigger update', () => {
  const { stage, calls } = harness();
  stage.sync([inst('a', 'ok', { tag: 't' })], prefs);
  stage.sync([inst('a', 'ok', { tag: 't' })], { ...prefs, clock24h: true, theme: 'instrument' });
  assert.deepEqual(calls, ['mount:t', 'update:t']);
});

test('removed instance is destroyed and its section removed', () => {
  const { root, stage, calls } = harness();
  stage.sync([inst('a'), inst('b')], prefs);
  stage.sync([inst('b')], prefs);
  assert.ok(calls.includes('destroy:ok'));
  assert.deepEqual(sections(root), ['b']);
});

test('show sets fps from the module and falls back to the default', () => {
  const { stage, fps } = harness();
  stage.sync([inst('a'), inst('b', 'fast')], prefs);
  assert.equal(stage.show('b'), true);
  assert.equal(stage.show('a'), true);
  assert.deepEqual(fps, [30, DEFAULT_FPS]);
  assert.equal(DEFAULT_FPS, 5);
});

test('show marks only the shown section active and hides the previous', () => {
  const { root, stage, calls } = harness();
  stage.sync([inst('a'), inst('b', 'fast')], prefs);
  stage.show('a');
  stage.show('b');
  const active = [...root.querySelectorAll('section.active')].map((s) => (s as HTMLElement).dataset.slideId);
  assert.deepEqual(active, ['b']);
  assert.ok(calls.indexOf('hide:ok') > calls.indexOf('show:ok'));
});

test('unknown type: show returns false and logs', () => {
  const { stage, errors } = harness();
  stage.sync([inst('x', 'nope')], prefs);
  assert.equal(stage.show('x'), false);
  assert.ok(errors.some((e) => /nope/.test(e)));
});

test('mount throwing: show false, logged, other slides unaffected', () => {
  const { stage, errors } = harness();
  stage.sync([inst('x', 'bad-mount'), inst('a')], prefs);
  assert.equal(stage.show('x'), false);
  assert.equal(stage.show('a'), true);
  assert.ok(errors.some((e) => /x/.test(e)));
});

test('all slides fail: every show returns false and nothing throws', () => {
  const { stage } = harness();
  stage.sync([inst('x', 'bad-mount'), inst('y', 'bad-show'), inst('z', 'nope')], prefs);
  for (const id of ['x', 'y', 'z', 'missing']) assert.equal(stage.show(id), false);
});

test('show(null) shows the built-in nothing card', () => {
  const { root, stage } = harness();
  stage.sync([inst('a')], prefs);
  stage.show('a');
  assert.equal(stage.show(null), true);
  const nothing = root.querySelector('#nothing') as HTMLElement;
  assert.ok(nothing);
  assert.ok(nothing.classList.contains('active'));
  assert.match(nothing.textContent ?? '', /No slides enabled/);
  assert.equal(root.querySelectorAll('section.slide.active').length, 0);
});

test('selfTimed reflects the mounted slide', () => {
  const { stage } = harness();
  stage.sync([inst('a'), inst('s', 'self')], prefs);
  assert.equal(stage.selfTimed('s'), true);
  assert.equal(stage.selfTimed('a'), false);
  assert.equal(stage.selfTimed('missing'), false);
});

test('type change for the same id remounts', () => {
  const { stage, calls } = harness();
  stage.sync([inst('a', 'ok')], prefs);
  stage.sync([inst('a', 'fast')], prefs);
  assert.deepEqual(calls, ['mount:ok', 'destroy:ok', 'mount:fast']);
});

const nothingActive = (root: HTMLElement) => (root.querySelector('#nothing') as HTMLElement).classList.contains('active');

test('current removed and its replacement fails: nothing card shows, never a blank screen', () => {
  const { root, stage } = harness();
  stage.sync([inst('a')], prefs);
  stage.show('a');
  stage.sync([inst('b', 'nope')], prefs);
  assert.equal(stage.show('b'), false);
  assert.ok(nothingActive(root));
});

test('all slides fail: nothing card is active and allFailed() is true', () => {
  const { root, stage } = harness();
  stage.sync([inst('x', 'bad-mount'), inst('y', 'bad-show'), inst('z', 'nope')], prefs);
  assert.equal(stage.allFailed(), false, 'bad-show is not known broken until shown');
  for (const id of ['x', 'y', 'z']) stage.show(id);
  assert.equal(stage.allFailed(), true);
  assert.ok(nothingActive(root));
  assert.equal(root.querySelectorAll('section.slide.active').length, 0);
});

test('a failing slide keeps the working slide on screen', () => {
  const { root, stage } = harness();
  stage.sync([inst('a'), inst('x', 'nope')], prefs);
  stage.show('a');
  assert.equal(stage.show('x'), false);
  const active = [...root.querySelectorAll('section.active')].map((s) => (s as HTMLElement).dataset.slideId);
  assert.deepEqual(active, ['a']);
  assert.equal(stage.allFailed(), false);
});

test('a broken slide is logged once per config, not on every show', () => {
  const { stage, errors } = harness();
  stage.sync([inst('x', 'nope'), inst('a')], prefs);
  const before = errors.length;
  for (let i = 0; i < 5; i++) stage.show('x');
  assert.equal(errors.length - before, 1);
  stage.sync([inst('x', 'nope', { v: 2 }), inst('a')], prefs);
  stage.show('x');
  assert.equal(errors.length - before, 2);
});

test('skip reaches the slide on screen, if it can skip', () => {
  const skipped: string[] = [];
  const { stage } = harness();
  stage.sync([inst('a', 'ok'), inst('b', 'ok')], prefs);
  stage.show('a');
  assert.equal(stage.skip(), false, 'a plain slide cannot skip');
  const h = harness({ skippy: { type: 'skippy', name: 'skippy', description: 'A stub slide for tests.', version: '1', settings: [],
    mount: () => ({ show() {}, hide() {}, update() {}, destroy() {}, skip: () => { skipped.push('skippy'); } }) } });
  h.stage.sync([inst('v', 'skippy'), inst('o', 'ok')], prefs);
  h.stage.show('v');
  assert.equal(h.stage.skip(), true);
  assert.deepEqual(skipped, ['skippy']);
});
