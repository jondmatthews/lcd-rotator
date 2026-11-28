import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide, { fitFor } from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

test('fitFor: fills the screen unless that would crop a lot', () => {
  assert.equal(fitFor(1920, 1080), 'cover');
  assert.equal(fitFor(1600, 1000), 'cover');
  assert.equal(fitFor(1000, 1000), 'contain');
  assert.equal(fitFor(800, 1200), 'contain');
});

async function mount(settings: Record<string, unknown>, today: Record<string, unknown> = { date: '2026-11-28', title: 'Orion', explanation: 'A nebula in Orion.', credit: 'Jane Doe', source: 'NASA APOD', image: '/image?d=2026-11-28' }) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const ctx = {
    settings, prefs: { theme: 'instrument' }, now: () => 0, thumb: false,
    api: async () => Response.json(today),
    apiUrl: (p: string) => `http://srv/api/slides/nasa-apod${p}`,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  for (let i = 0; i < 30 && !/Orion/.test(root.textContent ?? ''); i++) await new Promise((r) => setTimeout(r, 10));
  return { root, m, win };
}

test('shows the picture, its title, date and credit, and the caption', async () => {
  const { root, m, win } = await mount({ caption: true });
  assert.equal(root.querySelector('img.ap-img')?.getAttribute('src'), 'http://srv/api/slides/nasa-apod/image?d=2026-11-28');
  assert.match(root.textContent!, /Orion/);
  assert.match(root.textContent!, /November 28, 2026 · © Jane Doe/);
  assert.match(root.textContent!, /A nebula in Orion\./);
  m.destroy();
  await win.happyDOM.close();
});

test('the caption can be turned off', async () => {
  const { root, m, win } = await mount({ caption: false });
  assert.equal((root.querySelector('.ap-expl') as HTMLElement | null)?.hidden ?? true, true);
  m.destroy();
  await win.happyDOM.close();
});

test('a picture from NASA\'s image library says so', async () => {
  const { root, m, win } = await mount({ caption: true }, { date: '2011-08-10', title: 'Orion', explanation: '', credit: 'NASA/JPL', source: 'NASA Image Library', image: '/image?d=2011-08-10' });
  assert.match(root.querySelector('.ap-meta')!.textContent!, /^August 10, 2011 · NASA\/JPL · NASA Image Library$/);
  m.destroy();
  await win.happyDOM.close();
});
