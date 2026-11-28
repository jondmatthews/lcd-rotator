import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { PhotoAlbum } from './PhotoAlbum.ts';
import type { Api } from './api.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, n = 80) => { for (let i = 0; i < n && !f(); i++) await tick(10); };

async function mount(o: { fail?: boolean } = {}) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, HTMLElement: win.HTMLElement, Blob: win.Blob, File: win.File });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  roots.push(root);
  let photos = [{ id: 'p1' }, { id: 'p2' }];
  const calls: unknown[][] = [];
  const api = {
    slide: async (type: string, method: string, path: string, body?: unknown) => {
      calls.push([type, method, path, body instanceof Blob ? 'blob' : body]);
      if (method === 'GET') return { photos };
      if (method === 'POST') { if (o.fail) throw new Error("that file isn't a JPEG, PNG or WebP image"); photos = [...photos, { id: 'p3' }]; return { photo: { id: 'p3' } }; }
      if (method === 'DELETE') { photos = photos.filter((p) => !path.endsWith(p.id)); return { ok: true }; }
      return {};
    },
  } as unknown as Api;
  render(html`<${PhotoAlbum} api=${api} slideId="photo-frame-1" />`, root as any);
  await until(() => root.querySelectorAll('img').length === 2);
  return { root, calls, win };
}

test('lists the slide\'s photos as thumbnails', async () => {
  const { root, calls } = await mount();
  assert.deepEqual([...root.querySelectorAll('img')].map((i) => i.getAttribute('src')),
    ['/api/slides/photo-frame/photo/photo-frame-1/p1', '/api/slides/photo-frame/photo/photo-frame-1/p2']);
  assert.deepEqual(calls[0], ['photo-frame', 'GET', '/album/photo-frame-1', undefined]);
  assert.match(root.textContent!, /2 photos/);
});

test('choosing files uploads each one to this slide\'s album', async () => {
  const { root, calls, win } = await mount();
  const input = root.querySelector('input[type="file"]') as unknown as HTMLInputElement;
  const file = new win.File([new Uint8Array([0xff, 0xd8, 0xff])], 'a.jpg', { type: 'image/jpeg' });
  Object.defineProperty(input, 'files', { value: [file] });
  input.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  await until(() => root.querySelectorAll('img').length === 3);
  assert.deepEqual(calls.find((c) => c[1] === 'POST'), ['photo-frame', 'POST', '/album/photo-frame-1', 'blob']);
});

test('a refused upload says why', async () => {
  const { root, win } = await mount({ fail: true });
  const input = root.querySelector('input[type="file"]') as unknown as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [new win.File([new Uint8Array([1])], 'x.heic', { type: 'image/heic' })] });
  input.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  await until(() => /isn't a JPEG/.test(root.textContent!));
  assert.match(root.textContent!, /x\.heic: that file isn't a JPEG, PNG or WebP image/);
});

test('a photo can be deleted', async () => {
  const { root, calls } = await mount();
  (root.querySelector('button[aria-label="Delete photo p1"]') as unknown as HTMLButtonElement).click();
  await until(() => root.querySelectorAll('img').length === 1);
  assert.deepEqual(calls.find((c) => c[1] === 'DELETE'), ['photo-frame', 'DELETE', '/album/photo-frame-1/p1', undefined]);
});
