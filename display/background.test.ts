import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { bgLayerStyle, createBackground } from './background.ts';
import type { Background } from '../shared/protocol.ts';

const bgA: Background = { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.15, blur: 6 };
const bgB: Background = { file: 'signal-bbbbbbbbbbbb.jpg', brightness: 0.2, blur: 0 };
const flush = () => new Promise((r) => setImmediate(r));

function setup() {
  const win = new Window();
  const root = win.document.createElement('div') as unknown as HTMLElement;
  root.appendChild(win.document.createElement('section') as unknown as Node);   // a slide already there
  const loads: { url: string; resolve(): void; reject(): void }[] = [];
  const warns: unknown[] = [];
  const bg = createBackground(root, {
    serverUrl: 'http://h:8787',
    preload: (url) => new Promise<void>((resolve, reject) => { loads.push({ url, resolve, reject: () => reject(new Error('nope')) }); }),
    log: { debug() {}, info() {}, warn: (m: string, d?: unknown) => { warns.push([m, d]); }, error() {} },
  });
  const layers = () => [...root.querySelectorAll('.bg-layer')] as HTMLElement[];
  const on = () => layers().filter((l) => l.hasAttribute('data-on'));
  return { win, root, bg, loads, warns, layers, on };
}

test('bgLayerStyle: server URL, brightness as opacity, blur, and an inset of twice the blur', () => {
  assert.deepEqual(bgLayerStyle(bgA, 'http://h:8787'), {
    image: 'url("http://h:8787/media/backgrounds/signal-aaaaaaaaaaaa.jpg")', opacity: '0.15', filter: 'blur(6px)', inset: '-12px',
  });
  assert.equal(bgLayerStyle(bgB, 'http://h:8787').inset, '0px');
});

test('createBackground puts two layers under everything else', () => {
  const { root, win } = setup();
  assert.deepEqual([...root.children].slice(0, 2).map((e) => e.className), ['bg-layer', 'bg-layer']);
  assert.equal(root.children[2]!.tagName, 'SECTION');
  win.close();
});

test('apply: a new image preloads, then one layer turns on with its brightness', async () => {
  const { bg, loads, on, win } = setup();
  bg.apply(bgA);
  assert.equal(on().length, 0, 'nothing shows until the image has loaded');
  assert.equal(loads[0]!.url, 'http://h:8787/media/backgrounds/signal-aaaaaaaaaaaa.jpg');
  loads[0]!.resolve(); await flush();
  assert.equal(on().length, 1);
  assert.equal(on()[0]!.style.getPropertyValue('--bg-opacity'), '0.15');
  assert.equal(on()[0]!.style.filter, 'blur(6px)');
  win.close();
});

test('apply: slider changes restyle the same layer without loading again', async () => {
  const { bg, loads, on, win } = setup();
  bg.apply(bgA); loads[0]!.resolve(); await flush();
  const layer = on()[0];
  bg.apply({ ...bgA, brightness: 0.3, blur: 10 });
  assert.equal(loads.length, 1);
  assert.equal(on()[0], layer);
  assert.equal(layer!.style.getPropertyValue('--bg-opacity'), '0.3');
  assert.equal(layer!.style.inset, '-20px');
  win.close();
});

test('apply: a different image cross-fades to the other layer; null turns both off', async () => {
  const { bg, loads, on, win } = setup();
  bg.apply(bgA); loads[0]!.resolve(); await flush();
  const first = on()[0];
  bg.apply(bgB); loads[1]!.resolve(); await flush();
  assert.equal(on().length, 1);
  assert.notEqual(on()[0], first);
  bg.apply(null);
  assert.equal(on().length, 0);
  win.close();
});


test('apply: a slow load overtaken by a later apply never shows', async () => {
  const { bg, loads, on, win } = setup();
  bg.apply(bgA);
  bg.apply(null);
  loads[0]!.resolve(); await flush();
  assert.equal(on().length, 0);
  win.close();
});

test('apply: a different image that fails to load turns the background off (never leaves the old one up)', async () => {
  const { bg, loads, on, warns, win } = setup();
  bg.apply(bgA); loads[0]!.resolve(); await flush();          // e.g. Instrument's image
  bg.apply(bgB); loads[1]!.reject(); await flush();           // switch to Signal, whose file is missing
  assert.equal(warns.length, 1);
  assert.equal(on().length, 0);
  bg.apply(bgA); await flush();                               // back again: it loads afresh
  assert.equal(loads.length, 3);
  win.close();
});
