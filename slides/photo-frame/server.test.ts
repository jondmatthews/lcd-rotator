import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPhotoServer } from './server.ts';
import { ImageError } from '../../server/backgrounds.ts';
import type { SlidePartContext } from '../../server/slide-servers.ts';

const JPEG = (n: number) => Buffer.from([0xff, 0xd8, 0xff, n]);
function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-'));
  let t = 1_000_000;
  const part = createPhotoServer();
  part.init!({ dataDir, now: () => t++, log() {}, slideIds: () => ['photo-frame-1', 'photo-frame-2'],
    normalizePhoto: async (b: Buffer) => { if (b[0] !== 0xff) throw new ImageError("that file isn't a JPEG, PNG or WebP image"); return Buffer.concat([b, Buffer.from('ok')]); },
  } as unknown as SlidePartContext);
  const call = (method: string, p: string, body?: unknown) => part.handle({ method, path: p.split('?')[0]!, query: new URLSearchParams(p.split('?')[1] ?? ''), body });
  return { call, dataDir };
}
const ids = async (s: ReturnType<typeof setup>, slide = 'photo-frame-1') => ((await s.call('GET', `/album/${slide}`)).body as { photos: { id: string }[] }).photos.map((p) => p.id);

test('upload, list in the order added, serve, delete', async () => {
  const s = setup();
  const a = await s.call('POST', '/album/photo-frame-1', JPEG(1));
  assert.equal(a.status, 201);
  await s.call('POST', '/album/photo-frame-1', JPEG(2));
  const list = await ids(s);
  assert.equal(list.length, 2);
  const img = await s.call('GET', `/photo/photo-frame-1/${list[0]}`);
  assert.equal(img.contentType, 'image/jpeg');
  assert.deepEqual([...img.bytes!], [...JPEG(1), ...Buffer.from('ok')]);
  assert.equal(img.cacheSeconds, 31_536_000);
  assert.equal((await s.call('DELETE', `/album/photo-frame-1/${list[0]}`)).status, 200);
  assert.deepEqual(await ids(s), [list[1]]);
});

test('albums are separate per slide; an empty album lists nothing', async () => {
  const s = setup();
  await s.call('POST', '/album/photo-frame-1', JPEG(1));
  assert.deepEqual(await ids(s, 'photo-frame-2'), []);
});

test('not an image: 415 with the reason; nothing saved', async () => {
  const s = setup();
  const r = await s.call('POST', '/album/photo-frame-1', Buffer.from([1, 2, 3]));
  assert.equal(r.status, 415);
  assert.match((r.body as { error: string }).error, /isn't a JPEG/);
  assert.deepEqual(await ids(s), []);
  assert.equal((await s.call('POST', '/album/photo-frame-1', { json: true })).status, 415);
});

test('names are checked before touching disk', async () => {
  const s = setup();
  assert.equal((await s.call('GET', '/album/../../etc')).status, 404);
  assert.equal((await s.call('GET', '/photo/photo-frame-1/..%2F..%2Fx')).status, 404);
  assert.equal((await s.call('DELETE', '/album/photo-frame-1/nope')).status, 404);
});

test('next: in order wraps around; shuffle shows every photo before repeating', async () => {
  const s = setup();
  for (const n of [1, 2, 3]) await s.call('POST', '/album/photo-frame-1', JPEG(n));
  const all = await ids(s);
  const nexts = async (order: string, n: number) => { const out: string[] = []; for (let i = 0; i < n; i++) out.push(((await s.call('GET', `/next/photo-frame-1?order=${order}`)).body as { id: string }).id); return out; };
  assert.deepEqual(await nexts('order', 4), [all[0], all[1], all[2], all[0]]);
  const sh = await nexts('shuffle', 3);
  assert.deepEqual([...sh].sort(), [...all].sort());
  assert.deepEqual((await s.call('GET', '/next/photo-frame-9?order=order')).body, { id: null });
});

test('an album whose slide is gone is removed after a day (Undo in the meantime keeps it)', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-'));
  let now = 1_000_000;
  let slides = ['photo-frame-1', 'photo-frame-2'];
  const part = createPhotoServer() as ReturnType<typeof createPhotoServer> & { tidy(): void };
  part.init!({ dataDir, now: () => now, log() {}, slideIds: () => slides, normalizePhoto: async (b: Buffer) => b } as unknown as SlidePartContext);
  for (const sl of ['photo-frame-1', 'photo-frame-2']) await part.handle({ method: 'POST', path: `/album/${sl}`, query: new URLSearchParams(), body: JEPG() });
  const exists = (sl: string) => fs.existsSync(path.join(dataDir, 'photos', sl));
  slides = ['photo-frame-1'];
  part.tidy();
  now += 23 * 3_600_000;
  part.tidy();
  assert.equal(exists('photo-frame-2'), true, 'still there within the day');
  now += 2 * 3_600_000;
  part.tidy();
  assert.equal(exists('photo-frame-2'), false);
  assert.equal(exists('photo-frame-1'), true);
  part.close!();
});
function JEPG() { return Buffer.from([0xff, 0xd8, 0xff, 9]); }
