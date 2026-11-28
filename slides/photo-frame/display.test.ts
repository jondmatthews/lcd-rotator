import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function mount(ids: (string | null)[], settings: Record<string, unknown> = { seconds: 12, order: 'shuffle', motion: true }) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const asked: string[] = [];
  const queue = [...ids];
  const ctx = {
    slideId: 'photo-frame-1', settings, prefs: {}, now: () => 0, thumb: false,
    api: async (p: string) => { asked.push(p); return Response.json({ id: queue.length ? queue.shift() : null }); },
    apiUrl: (p: string) => `http://srv/api/slides/photo-frame${p}`,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  await tick(40);
  const srcs = () => [...root.querySelectorAll('img.pf-img')].map((i) => i.getAttribute('src')).filter(Boolean);
  return { root, m, win, asked, srcs };
}

test('asks for this slide\'s next photo in the chosen order and shows it', async () => {
  const { m, win, asked, srcs } = await mount(['a1', 'b2']);
  assert.deepEqual(asked, ['/next/photo-frame-1?order=shuffle']);
  assert.ok(srcs().includes('http://srv/api/slides/photo-frame/photo/photo-frame-1/a1'));
  m.destroy();
  await win.happyDOM.close();
});

test('skip moves to the next photo', async () => {
  const { m, win, srcs } = await mount(['a1', 'b2']);
  m.skip!();
  await tick(40);
  assert.ok(srcs().includes('http://srv/api/slides/photo-frame/photo/photo-frame-1/b2'));
  m.destroy();
  await win.happyDOM.close();
});

test('an empty album says where to add photos', async () => {
  const { root, m, win } = await mount([null]);
  assert.match(root.textContent!, /Add photos to this slide on the Slides page/);
  m.destroy();
  await win.happyDOM.close();
});

test('a photo already in memory (load fires after complete) is swapped in once, so one layer stays on', async () => {
  const { root, m, win } = await mount(['a1', 'a1', 'a1']);
  try {
    const imgs = [...root.querySelectorAll('img.pf-img')] as HTMLImageElement[];
    for (const img of imgs) { Object.defineProperty(img, 'complete', { value: true, configurable: true }); Object.defineProperty(img, 'naturalWidth', { value: 1600, configurable: true }); }
    m.skip!();
    await tick(40);
    for (const img of imgs) img.onload?.(new win.Event('load') as unknown as Event);   // the late load event
    await tick(10);
    assert.equal(root.querySelectorAll('.pf-layer[data-on]').length, 1);
  } finally { m.destroy(); await win.happyDOM.close(); }
});
