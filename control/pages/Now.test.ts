import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { Now } from './Now.ts';
import type { Api, State } from '../api.ts';
import type { DisplayConfig, PlayItem } from '../../shared/protocol.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, n = 80) => { for (let i = 0; i < n && !f(); i++) await tick(10); };

const item = (id: string, title: string, durationSec = 151): PlayItem => ({ id, title, file: `${id}.webm`, poster: `${id}.jpg`, durationSec,
  mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false });
const NOW = 1_000_000;

function state(current: State['current']): State {
  const config = {
    version: 1, slidesVersion: 1,
    slides: [{ id: 'clock-1', type: 'clock-weather', enabled: true, durationSec: 20, settings: {} }, { id: 'video-1', type: 'video', enabled: true, durationSec: 60, settings: {} }],
    prefs: { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'signal' }, sensorMap: {}, backgrounds: {},
    playlists: [{ id: 'main', name: 'Main', items: [item('iron', 'Iron Man (2008)'), item('odys', 'The Odyssey (2026)')] }],
  } as unknown as DisplayConfig;
  return { youtube: true, config, clients: [{ id: 1, role: 'device', displayVersion: 'x', loaderVersion: 'x', bootPath: 'live', viewport: [1256, 696], connectedAt: 0 }], current, displayVersion: 'x' };
}

async function mount(st: State) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, HTMLElement: win.HTMLElement });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  roots.push(root);
  const commands: unknown[] = [];
  const api = {
    getState: async () => st,
    getSlideTypes: async () => [{ type: 'clock-weather', name: 'Clock & weather', version: '1', settings: [] }, { type: 'video', name: 'Video', version: '1', settings: [] }],
    getLogs: async () => [],
    command: async (c: unknown) => { commands.push(c); return { reached: 1 }; },
  } as unknown as Api;
  render(html`<${Now} apiImpl=${api} now=${() => NOW} />`, root as any);
  await until(() => /Clock & weather|Video/.test(root.querySelector('[data-testid="showing"]')?.textContent ?? ''));
  const btn = (label: RegExp) => [...root.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '') || label.test(b.getAttribute('aria-label') ?? '')) as unknown as HTMLButtonElement | undefined;
  return { root, commands, btn };
}

test('on a slide, the Now page shows a live preview that follows the LCD', async () => {
  const { root, btn } = await mount(state({ role: 'device', slideId: 'clock-1', paused: false, fpsLimit: 5, videoId: null, video: null, at: NOW }));
  assert.equal(root.querySelector('iframe')?.getAttribute('src'), '/display/thumb.html?follow=1');
  assert.equal(!!btn(/Skip video/), false);
});

test('on a video: its poster, title, where it is, the next video, and Skip video', async () => {
  const { root, btn, commands } = await mount(state({ role: 'device', slideId: 'video-1', paused: false, fpsLimit: 30, videoId: 'iron',
    video: { id: 'iron', posSec: 70, startSec: 0, endSec: 151, nextId: 'odys' }, at: NOW - 2000 }));
  assert.equal(root.querySelector('img.np-poster')?.getAttribute('src'), '/media/videos/iron.jpg');
  assert.match(root.textContent!, /Iron Man \(2008\)/);
  assert.match(root.querySelector('[data-testid="np-time"]')!.textContent!, /^1:12 \/ 2:31$/);
  assert.match(root.textContent!, /Next video: The Odyssey \(2026\)/);
  btn(/Skip video/)!.click();
  await until(() => commands.length > 0);
  assert.deepEqual(commands, [{ name: 'nextVideo' }]);
});

test('paused rotation: the video keeps playing on the LCD, so the time runs on too', async () => {
  const { root } = await mount(state({ role: 'device', slideId: 'video-1', paused: true, fpsLimit: 30, videoId: 'iron',
    video: { id: 'iron', posSec: 70, startSec: 0, endSec: 151, nextId: null }, at: NOW - 30_000 }));
  assert.match(root.querySelector('[data-testid="np-time"]')!.textContent!, /^1:40 \/ 2:31$/);
});
