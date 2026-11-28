import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide, { camerasFor } from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

test('camerasFor: one camera, a cycle through the chosen ones, or up to four in a grid', () => {
  assert.deepEqual(camerasFor({ mode: 'one', camera: 'c1', cameras: ['c2', 'c3'] }), ['c1']);
  assert.deepEqual(camerasFor({ mode: 'cycle', camera: 'c1', cameras: ['c2', 'c3'] }), ['c2', 'c3']);
  assert.deepEqual(camerasFor({ mode: 'grid', cameras: ['a', 'b', 'c', 'd', 'e'] }), ['a', 'b', 'c', 'd']);
  assert.deepEqual(camerasFor({ mode: 'one', camera: '' }), []);
  assert.deepEqual(camerasFor({ mode: 'cycle', camera: 'c1', cameras: [] }), ['c1'], 'a cycle with nothing chosen shows the one camera');
});

async function mount(settings: Record<string, unknown>) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const ctx = {
    slideId: 'unifi-camera-1', settings, prefs: {}, now: () => 0, thumb: false,
    api: async () => Response.json([{ value: 'c1', label: 'Front door' }, { value: 'c2', label: 'Garage' }, { value: 'c3', label: 'Yard' }]),
    apiUrl: (p: string) => `http://srv/api/slides/unifi-camera${p}`,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  await new Promise((r) => setTimeout(r, 40));
  return { root, m, win };
}

test('one camera: a full-screen tile with its name', async () => {
  const { root, m, win } = await mount({ mode: 'one', camera: 'c1', names: true, refresh: '2' });
  const tiles = root.querySelectorAll('.uc-tile');
  assert.equal(tiles.length, 1);
  assert.equal(tiles[0]!.getAttribute('data-camera'), 'c1');
  assert.match(root.textContent!, /Front door/);
  m.destroy();
  await win.happyDOM.close();
});

test('grid: a tile per chosen camera (up to four)', async () => {
  const { root, m, win } = await mount({ mode: 'grid', cameras: ['c1', 'c2', 'c3'], names: false, refresh: '5' });
  try {
    assert.deepEqual([...root.querySelectorAll('.uc-tile')].map((t) => t.getAttribute('data-camera')), ['c1', 'c2', 'c3']);
    assert.ok([...root.querySelectorAll('.uc-name')].every((n) => (n as HTMLElement).hidden), 'names hidden');
  } finally {
    m.destroy();
    await win.happyDOM.close();
  }
});

test('nothing chosen: says where to pick a camera', async () => {
  const { root, m, win } = await mount({ mode: 'one', camera: '' });
  assert.match(root.textContent!, /Pick a camera/);
  m.destroy();
  await win.happyDOM.close();
});
