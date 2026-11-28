import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRadarServer } from './server.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const SCANS = { scans: Array.from({ length: 14 }, (_, i) => ({ ts: new Date(Date.parse('2026-11-28T17:35:00Z') + i * 300_000).toISOString().slice(0, 16) + 'Z' })) };   // 17:35 … 18:40

function setup(o: { fail?: boolean; notImage?: boolean } = {}) {
  const calls: { url: URL; ua: string | null }[] = [];
  let now = Date.parse('2026-11-28T18:42:00Z');
  let fail = o.fail ?? false;
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, ua: new Headers(init?.headers).get('user-agent') });
    if (fail) throw new Error('offline');
    if (url.pathname.endsWith('/json/radar.py')) return Response.json(SCANS);
    if (o.notImage) return new Response('<html>nope</html>', { headers: { 'content-type': 'text/html' } });
    return new Response(PNG, { headers: { 'content-type': 'image/png' } });
  }) as typeof fetch;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-'));
  const part = createRadarServer({ fetchImpl, now: () => now, dir });
  const get = (p: string) => part.handle({ method: 'GET', path: p, query: new URLSearchParams(), body: undefined });
  return { get, calls, dir, advance: (ms: number) => { now += ms; }, setFail: (f: boolean) => { fail = f; } };
}

test('frames: the last 12 radar times from IEM, oldest first, asked politely', async () => {
  const s = setup();
  const r = await s.get('/frames');
  assert.equal(r.status, 200);
  const frames = (r.body as { frames: string[] }).frames;
  assert.equal(frames.length, 12);
  assert.equal(frames[0], '202611281745');
  assert.equal(frames.at(-1), '202611281840');
  const c = s.calls[0]!;
  assert.equal(c.url.hostname, 'mesonet.agron.iastate.edu');
  assert.equal(c.url.searchParams.get('product'), 'N0Q');
  assert.equal(c.url.searchParams.get('radar'), 'USCOMP');
  assert.match(c.ua ?? '', /^lcd-rotator\//);
});

test('frames: cached two minutes; stale on failure; 502 with nothing', async () => {
  const s = setup();
  await s.get('/frames');
  s.advance(90_000);
  await s.get('/frames');
  assert.equal(s.calls.length, 1);
  s.advance(60_000);
  s.setFail(true);
  const r = await s.get('/frames');
  assert.equal(r.status, 200);
  assert.equal((r.body as { stale?: boolean }).stale, true);
  assert.equal((await setup({ fail: true }).get('/frames')).status, 502);
});

test('radar tiles: IEM\'s timestamped N0Q tile, kept in memory, one fetch for requests together', async () => {
  const s = setup();
  const [a, b] = await Promise.all([s.get('/radar/202611281840/11/467/843.png'), s.get('/radar/202611281840/11/467/843.png')]);
  assert.equal(a.status, 200);
  assert.deepEqual(a.bytes, PNG);
  assert.equal(a.contentType, 'image/png');
  assert.ok((a.cacheSeconds ?? 0) >= 86_400);
  assert.deepEqual(b.bytes, PNG);
  await s.get('/radar/202611281840/11/467/843.png');
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0]!.url.href, 'https://mesonet.agron.iastate.edu/c/tile.py/1.0.0/ridge::USCOMP-N0Q-202611281840/11/467/843.png');
});

test('base map tiles: OpenStreetMap, saved on disk and served from there for a week', async () => {
  const s = setup();
  const r = await s.get('/base/11/467/843.png');
  assert.equal(r.status, 200);
  assert.deepEqual(r.bytes, PNG);
  assert.equal(s.calls[0]!.url.href, 'https://tile.openstreetmap.org/11/467/843.png');
  assert.match(s.calls[0]!.ua ?? '', /^lcd-rotator\//);
  const file = path.join(s.dir, 'base', '11', '467', '843.png');
  assert.ok(fs.existsSync(file));
  assert.deepEqual((await s.get('/base/11/467/843.png')).bytes, PNG);
  assert.equal(s.calls.length, 1);
  // a week on, it's fetched again (OpenStreetMap's tile policy); if that fails the old copy is served
  const weekAgo = (Date.parse('2026-11-28T18:42:00Z') - 8 * 86_400_000) / 1000;
  fs.utimesSync(file, weekAgo, weekAgo);
  s.setFail(true);
  assert.deepEqual((await s.get('/base/11/467/843.png')).bytes, PNG);
  assert.equal(s.calls.length, 2);
});

test('only tiles it knows how to build: anything else is 404, never fetched', async () => {
  const s = setup();
  for (const p of ['/radar/2026112818/11/1/1.png', '/radar/202611281840/12/1/1.png', '/radar/202611281840/8/1/1.png',
    '/radar/202611281840/11/2048/1.png', '/radar/202611281840/11/1/-1.png', '/base/dark/11/1/1.png', '/base/11/1/1.jpg',
    '/base/../../etc/1.png', '/base/8/1/1.png', '/other', '/radar/202611281840/11/1/1.png/x']) {
    assert.equal((await s.get(p)).status, 404, p);
  }
  assert.equal(s.calls.length, 0);
});

test('an upstream failure or a non-image is a 502, and nothing is cached', async () => {
  const s = setup({ notImage: true });
  assert.equal((await s.get('/base/11/467/843.png')).status, 502);
  assert.ok(!fs.existsSync(path.join(s.dir, 'base', '11', '467', '843.png')));
  assert.equal((await s.get('/radar/202611281840/11/467/843.png')).status, 502);
  const f = setup({ fail: true });
  assert.equal((await f.get('/radar/202611281840/11/467/843.png')).status, 502);
});

test('a failed weekly refresh isn\'t retried on every request (OSM tile policy): the old copy counts as fresh again', async () => {
  const s = setup();
  await s.get('/base/11/467/843.png');
  const file = path.join(s.dir, 'base', '11', '467', '843.png');
  const weekAgo = (Date.parse('2026-11-28T18:42:00Z') - 8 * 86_400_000) / 1000;
  fs.utimesSync(file, weekAgo, weekAgo);
  s.setFail(true);
  await s.get('/base/11/467/843.png');
  await s.get('/base/11/467/843.png');
  assert.equal(s.calls.length, 2, 'one refresh attempt, not one per request');
});
