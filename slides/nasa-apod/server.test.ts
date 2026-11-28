import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApodServer, easternDate } from './server.ts';
import type { SlidePartContext } from '../../server/slide-servers.ts';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
function setup(entries: Record<string, { media_type: string; title?: string; url?: string; copyright?: string; explanation?: string }>, o: { key?: string | null; now?: number } = {}) {
  const calls: string[] = [];
  let now = o.now ?? Date.parse('2026-11-28T18:00:00Z');
  const fetchImpl = (async (input: string | URL) => {
    const u = new URL(String(input));
    calls.push(u.hostname === 'img.test' ? `img ${u.pathname}` : `apod ${u.searchParams.get('date') ?? 'today'} key=${u.searchParams.get('api_key')}`);
    if (u.hostname === 'img.test') return new Response(new Uint8Array(JPEG), { headers: { 'Content-Type': 'image/jpeg' } });
    const date = u.searchParams.get('date') ?? new Date(now - 5 * 3_600_000).toISOString().slice(0, 10);
    const e = entries[date];
    if (!e) return new Response('{"msg":"no"}', { status: 404 });
    return Response.json({ date, title: e.title ?? `Title ${date}`, explanation: e.explanation ?? 'Stars.', media_type: e.media_type, url: e.url ?? `https://img.test/${date}.jpg`, copyright: e.copyright });
  }) as typeof fetch;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apod-'));
  const part = createApodServer({ baseUrl: 'https://api.test' });
  part.init!({ dataDir, now: () => now, fetch: fetchImpl, secret: (n: string) => (n === 'nasaKey' ? (o.key ?? null) : null), log() {} } as unknown as SlidePartContext);
  const get = (p: string) => part.handle({ method: 'GET', path: p.split('?')[0]!, query: new URLSearchParams(p.split('?')[1] ?? ''), body: undefined });
  return { part, get, calls, dataDir, advance: (ms: number) => { now += ms; } };
}

test('easternDate: the APOD day turns over in US Eastern time', () => {
  assert.equal(easternDate(Date.parse('2026-11-28T03:00:00Z')), '2026-11-27');
  assert.equal(easternDate(Date.parse('2026-11-28T06:00:00Z')), '2026-11-28');
});

test('today: the picture, its title, caption and credit; the image is served from the cache', async () => {
  const s = setup({ '2026-11-28': { media_type: 'image', title: 'Orion', copyright: 'Jane Doe', explanation: 'A nebula.' } });
  const r = await s.get('/today');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { date: '2026-11-28', title: 'Orion', explanation: 'A nebula.', credit: 'Jane Doe', source: 'NASA APOD', image: '/image?d=2026-11-28' });
  const img = await s.get('/image?d=2026-11-28');
  assert.equal(img.contentType, 'image/jpeg');
  assert.deepEqual([...img.bytes!], [...JPEG]);
  assert.ok(s.calls.includes('apod today key=DEMO_KEY'));
});

test('a video day falls back to the most recent picture', async () => {
  const s = setup({ '2026-11-28': { media_type: 'video' }, '2026-11-27': { media_type: 'video' }, '2026-11-26': { media_type: 'image', title: 'Moon' } });
  const r = await s.get('/today');
  assert.equal((r.body as { title: string }).title, 'Moon');
  assert.equal((r.body as { date: string }).date, '2026-11-26');
});

test('fetched once: later requests the same day use the cache; a new day fetches again', async () => {
  const s = setup({ '2026-11-28': { media_type: 'image' }, '2026-11-29': { media_type: 'image', title: 'Next' } });
  await s.get('/today');
  await s.get('/today');
  assert.equal(s.calls.filter((c) => c.startsWith('apod')).length, 1);
  s.advance(24 * 3_600_000);
  const r = await s.get('/today');
  assert.equal((r.body as { title: string }).title, 'Next');
});

test('a saved NASA key is used; NASA unreachable keeps the last picture', async () => {
  const s = setup({ '2026-11-28': { media_type: 'image', title: 'Kept' } }, { key: 'MYKEY' });
  await s.get('/today');
  assert.ok(s.calls.includes('apod today key=MYKEY'));
  const s2 = setup({}, {});
  const r = await s2.get('/today');
  assert.equal(r.status, 503);
});

test('the cache survives a restart', async () => {
  const s = setup({ '2026-11-28': { media_type: 'image', title: 'Orion' } });
  await s.get('/today');
  const again = createApodServer({ baseUrl: 'https://api.test' });
  again.init!({ dataDir: s.dataDir, now: () => Date.parse('2026-11-28T19:00:00Z'), fetch: (async () => { throw new Error('offline'); }) as unknown as typeof fetch, secret: () => null, log() {} } as unknown as SlidePartContext);
  const r = await again.handle({ method: 'GET', path: '/today', query: new URLSearchParams(), body: undefined });
  assert.equal((r.body as { title: string }).title, 'Orion');
});

// --- NASA's APOD service sending placeholders: fall back to NASA's image library ---------------------
const BIG = Buffer.alloc(60_000, 7);
function setupBroken() {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const u = new URL(String(input));
    calls.push(`${u.hostname}${u.pathname}`);
    if (u.hostname === 'api.test') return Response.json({ date: '2026-11-28', title: 'NASA Science', explanation: 'Real words.', media_type: 'image',
      url: 'https://science.nasa.gov/wp-content/themes/nasa-child/assets/images/nasa-logo@2x.png' });
    if (u.hostname === 'lib.test' && u.pathname === '/search') return Response.json({ collection: { items: [
      { href: 'https://lib.test/asset/PIA1/collection.json', data: [{ nasa_id: 'PIA1', title: 'Dumbbell Nebula', description: 'A nebula.<br>More.', date_created: '2011-08-10T00:00:00Z', center: 'JPL' }] },
    ] } });
    if (u.pathname === '/asset/PIA1/collection.json') return Response.json(['http://lib.test/img/PIA1~orig.tif', 'http://lib.test/img/PIA1~large.jpg', 'http://lib.test/img/PIA1~thumb.jpg']);
    if (u.pathname === '/img/PIA1~large.jpg') return new Response(new Uint8Array(BIG), { headers: { 'Content-Type': 'image/jpeg' } });
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apod-'));
  const part = createApodServer({ baseUrl: 'https://api.test', libraryUrl: 'https://lib.test' });
  part.init!({ dataDir, now: () => Date.parse('2026-11-28T18:00:00Z'), fetch: fetchImpl, secret: () => null, log() {} } as unknown as SlidePartContext);
  return { part, calls };
}

test('APOD sending its placeholder logo: a NASA image library picture instead, credited as such', async () => {
  const s = setupBroken();
  const r = await s.part.handle({ method: 'GET', path: '/today', query: new URLSearchParams(), body: undefined });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { date: '2011-08-10', title: 'Dumbbell Nebula', explanation: 'A nebula. More.', credit: 'NASA/JPL', source: 'NASA Image Library', image: '/image?d=2011-08-10' });
  assert.ok(!s.calls.some((c) => c.includes('nasa-logo')), 'the placeholder is never downloaded');
});

test('APOD saying "too many requests" is asked once, not once per earlier day', async () => {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const u = new URL(String(input));
    calls.push(u.hostname);
    if (u.hostname === 'api.test') return new Response('{"error":"OVER_RATE_LIMIT"}', { status: 429 });
    return new Response('nope', { status: 503 });
  }) as typeof fetch;
  const part = createApodServer({ baseUrl: 'https://api.test', libraryUrl: 'https://lib.test' });
  part.init!({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'apod-')), now: () => Date.parse('2026-11-28T18:00:00Z'), fetch: fetchImpl, secret: () => null, log() {} } as unknown as SlidePartContext);
  await part.handle({ method: 'GET', path: '/today', query: new URLSearchParams(), body: undefined });
  assert.equal(calls.filter((h) => h === 'api.test').length, 1);
});

test('before today\'s APOD is posted, yesterday\'s shows and today\'s is looked for again later', async () => {
  let posted = false;
  let now = Date.parse('2026-11-28T05:30:00Z');   // 00:30 in New York
  const fetchImpl = (async (input: string | URL) => {
    const u = new URL(String(input));
    if (u.hostname === 'img.test') return new Response(new Uint8Array(JPEG), { headers: { 'Content-Type': 'image/jpeg' } });
    const date = u.searchParams.get('date') ?? (posted ? '2026-11-28' : '2026-11-27');
    return Response.json({ date, title: date === '2026-11-28' ? 'Today' : 'Yesterday', explanation: '', media_type: 'image', url: `https://img.test/${date}.jpg` });
  }) as typeof fetch;
  const part = createApodServer({ baseUrl: 'https://api.test', libraryUrl: 'https://lib.test' });
  part.init!({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'apod-')), now: () => now, fetch: fetchImpl, secret: () => null, log() {} } as unknown as SlidePartContext);
  const get = () => part.handle({ method: 'GET', path: '/today', query: new URLSearchParams(), body: undefined });
  assert.equal(((await get()).body as { title: string }).title, 'Yesterday');
  posted = true;
  now += 31 * 60_000;
  assert.equal(((await get()).body as { title: string }).title, 'Today');
});

test('a garbled APOD reply goes straight to the image library', async () => {
  const calls: string[] = [];
  const part = createApodServer({ baseUrl: 'https://api.test', libraryUrl: 'https://lib.test' });
  part.init!({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'apod-')), now: () => Date.parse('2026-11-28T18:00:00Z'),
    fetch: (async (input: string | URL) => { const u = new URL(String(input)); calls.push(u.hostname); return u.hostname === 'api.test' ? new Response('<html>oops</html>') : new Response('nope', { status: 503 }); }) as typeof fetch,
    secret: () => null, log() {} } as unknown as SlidePartContext);
  await part.handle({ method: 'GET', path: '/today', query: new URLSearchParams(), body: undefined });
  assert.ok(calls.includes('lib.test'), JSON.stringify(calls));
});
