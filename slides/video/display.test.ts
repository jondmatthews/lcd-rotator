import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide from './display.ts';
import { createMedia } from '../../display/media.ts';
import type { SlideContext } from '../../display/slide-api.ts';
import type { PlayItem, Prefs } from '../../shared/protocol.ts';

const prefs: Prefs = { sensorUnits: 'C', weatherUnits: 'C', clock24h: true, theme: 'instrument' };
const item = (id: string): PlayItem => ({ id, title: id, file: `${id}.webm`, poster: `${id}.jpg`, durationSec: 10,
  mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false });

function mount(o: { thumb?: boolean; settings?: Record<string, unknown>; items?: PlayItem[] } = {}) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as never);
  const media = createMedia({ serverUrl: 'http://srv', storage: null, onPlaying() {} });
  media.setPlaylists([{ id: 'main', name: 'Main', items: o.items ?? [item('A'), item('B')] }]);
  const ctx = {
    settings: o.settings ?? {}, prefs, now: () => new Date(2026, 10, 26, 21, 5).getTime(),
    sensors: { value: () => null, onChange: () => () => {} }, sensor: () => null,
    api: async () => new Response(), durationSec: () => 30, done() {}, log: { debug() {}, info() {}, warn() {}, error() {} },
    media, thumb: o.thumb ?? false, isPaused: () => false,
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  return { root, m, media, win };
}

test('module: settings and defaults', () => {
  assert.equal(slide.type, 'video');
  const byKey = Object.fromEntries(slide.settings.map((f) => [f.key, f]));
  assert.deepEqual([byKey.itemsPerVisit!.default, byKey.itemsPerVisit!.min, byKey.itemsPerVisit!.max], [1, 1, 20]);
  assert.equal(byKey.overlay!.default, false);
  assert.equal(byKey.overlayRole!.default, 'gpuTemp');
  assert.equal(byKey.overlayRole!.options!.length, 6);
  assert.equal(byKey.playlist!.kind, 'playlist');
  assert.equal(byKey.playlist!.default, 'main');
});

test('on the LCD: self-timed at 30 fps, a muted video, no poster', () => {
  const { root, m } = mount();
  assert.equal(m.selfTimed, true);
  assert.equal(m.fps, 30);
  const v = root.querySelector('video')!;
  assert.ok(v.hasAttribute('muted'));
  assert.ok(v.hasAttribute('playsinline'));
  assert.equal(root.querySelector('img.vs-poster'), null);
  m.destroy();
});

test('in a theme preview: the next video\'s poster, no <video>, fixed time', () => {
  const { root, m, media } = mount({ thumb: true });
  m.show();
  assert.equal(m.selfTimed, false);
  assert.equal(root.querySelector('video'), null);
  assert.equal(root.querySelector('img.vs-poster')!.getAttribute('src'), 'http://srv/media/videos/A.jpg');
  media.setPlaylists([{ id: 'main', name: 'Main', items: [item('B')] }]);
  assert.equal(root.querySelector('img.vs-poster')!.getAttribute('src'), 'http://srv/media/videos/B.jpg');
  m.destroy();
});

test('in a theme preview with no videos: a "No videos yet" card', () => {
  const { root, m } = mount({ thumb: true, items: [] });
  m.show();
  assert.equal((root.querySelector('.vs-empty') as HTMLElement).hidden, false);
  assert.match(root.textContent ?? '', /No videos yet/);
  m.destroy();
});

test('overlay: hidden by default; when on it shows the time and a dash for an unmapped sensor', () => {
  const off = mount({ thumb: true });
  off.m.show();
  assert.equal((off.root.querySelector('.vs-overlay') as HTMLElement).hidden, true);
  off.m.destroy();
  const on = mount({ thumb: true, settings: { overlay: true } });
  on.m.show();
  const ov = on.root.querySelector('.vs-overlay') as HTMLElement;
  assert.equal(ov.hidden, false);
  assert.match(ov.textContent ?? '', /21:05/);
  assert.match(ov.textContent ?? '', /—/);
  on.m.update({ overlay: false }, prefs);
  assert.equal(ov.hidden, true);
  on.m.destroy();
});

test('switching the slide to a playlist that has videos clears the "No videos yet" card', () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as never);
  const media = createMedia({ serverUrl: 'http://srv', storage: null, onPlaying() {} });
  media.setPlaylists([{ id: 'main', name: 'Main', items: [] }, { id: 'pcats', name: 'Cats', items: [item('A')] }]);
  const ctx = {
    settings: {}, prefs, now: () => 0, sensors: { value: () => null, onChange: () => () => {} }, sensor: () => null,
    api: async () => new Response(), durationSec: () => 30, done() {}, log: { debug() {}, info() {}, warn() {}, error() {} },
    media, thumb: false, isPaused: () => false,
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  const empty = root.querySelector('.vs-empty') as HTMLElement;
  assert.equal(empty.hidden, false);
  m.update({ playlist: 'pcats' }, prefs);
  assert.equal(empty.hidden, true);
  m.destroy();
});
