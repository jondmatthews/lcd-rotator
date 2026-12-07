import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './http.ts';
import { createHub } from './hub.ts';
import { openStore } from './store.ts';
import { loadConfig } from './config.ts';
import { TmdbError, type Tmdb } from './tmdb.ts';
import type { VideoJobs } from './video-jobs.ts';

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanup.reverse()) await c(); cleanup = []; });

const KEY = '0123456789abcdef0123456789abcdef';

async function setup(o: { refuse?: boolean } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-httpt-'));
  const config = { ...loadConfig({ DATA_DIR: tmp, PORT: '0', YOUTUBE: '1' }), controlIndexPath: path.join(tmp, 'i.html'), controlDistDir: path.join(tmp, 'cd') };
  const store = openStore(path.join(tmp, 'r.db'));
  const hub = createHub({ store });
  const queued: string[] = [];
  const jobs = {
    addYoutube(url: string, playlistId?: string, title?: string) { queued.push(url); return store.addVideo({ title: title ?? url, source: 'youtube', sourceUrl: url, playlistId }); },
    remove(id: string) { store.deleteVideo(id); },
    addUpload() { throw new Error('unused'); }, cancel() {}, retry() {}, reconvert() {}, active: () => null, idle: async () => {}, close() {},
  } as unknown as VideoJobs;
  const checked: string[] = [];
  const tmdb: Tmdb = {
    async check(k) { checked.push(k); if (o.refuse) throw new TmdbError('TMDB refused the key', 'auth'); },
    async discover() { return { totalPages: 1, results: [{ id: 679, title: 'Aliens', releaseDate: '1986-07-18', popularity: 50 }] }; },
    async videos() { return [{ key: 'oSeQQlaCZgU', site: 'YouTube', type: 'Trailer', official: true, published_at: '2016-01-01T00:00:00Z' }]; },
  };
  const server = createServer({ config, store, hub, bundle: { current: () => null, onChange() {}, close() {} }, slideServers: new Map(), jobs, tmdb });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(async () => { hub.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); store.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(base + p, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() as Record<string, unknown> };
  };
  return { store, call, queued, checked, base };
}

test('TMDB key: checked with TMDB before saving; GET only says it is set and its last 4 characters', async () => {
  const s = await setup();
  assert.deepEqual((await s.call('GET', '/api/tmdb')).body, { configured: false, hint: null });
  const put = await s.call('PUT', '/api/tmdb', { key: `  ${KEY}  ` });
  assert.equal(put.status, 200);
  assert.deepEqual(put.body, { configured: true, hint: 'cdef' });
  assert.deepEqual(s.checked, [KEY]);
  assert.equal(s.store.tmdbKey(), KEY);
  const got = await s.call('GET', '/api/tmdb');
  assert.ok(!JSON.stringify(got.body).includes(KEY));
  assert.ok(!JSON.stringify((await s.call('GET', '/api/state')).body).includes(KEY));
  assert.deepEqual((await s.call('DELETE', '/api/tmdb')).body, { configured: false, hint: null });
  assert.equal(s.store.tmdbKey(), null);
});

test('TMDB key: a refused key is not saved; a malformed one is refused without asking TMDB', async () => {
  const s = await setup({ refuse: true });
  const r = await s.call('PUT', '/api/tmdb', { key: KEY });
  assert.equal(r.status, 400);
  assert.match(String(r.body.error), /TMDB refused the key/);
  assert.equal(s.store.tmdbKey(), null);
  const bad = await s.call('PUT', '/api/tmdb', { key: 'has spaces in it' });
  assert.equal(bad.status, 400);
  assert.deepEqual(s.checked, [KEY]);
});

test('a playlist feed: saved (validated), shown with the videos list, refreshed, turned off', async () => {
  const s = await setup();
  s.store.setTmdbKey(KEY);
  const pl = s.store.createPlaylist('80s');
  const bad = await s.call('PUT', `/api/playlists/${pl.id}/trailers`, { fromYear: 1990, toYear: 1980, poolSize: 5, swapsPerDay: 1 });
  assert.equal(bad.status, 400);
  assert.match(String(bad.body.error), /can't be before/);
  const put = await s.call('PUT', `/api/playlists/${pl.id}/trailers`, { fromYear: 1980, toYear: 1989, poolSize: 5, swapsPerDay: 1 });
  assert.equal(put.status, 200);
  assert.equal((put.body.trailers as { fromYear: number }).fromYear, 1980);
  const list = await s.call('GET', `/api/videos?playlist=${pl.id}`);
  assert.equal((list.body.trailers as { playlistId: string }).playlistId, pl.id);
  assert.equal(list.body.tmdbConfigured, true);
  const refresh = await s.call('POST', `/api/playlists/${pl.id}/trailers/refresh`);
  assert.equal(refresh.status, 200);
  assert.equal(refresh.body.error, null);
  assert.ok(s.queued.includes('https://www.youtube.com/watch?v=oSeQQlaCZgU'));
  const off = await s.call('DELETE', `/api/playlists/${pl.id}/trailers`);
  assert.equal(off.body.trailers, null);
  assert.equal((await s.call('GET', `/api/videos?playlist=${pl.id}`)).body.trailers, null);
});

test('feeds on an unknown playlist are 404; the videos list of a plain playlist has trailers null', async () => {
  const s = await setup();
  assert.equal((await s.call('PUT', '/api/playlists/pnope0000/trailers', { fromYear: 1980, toYear: 1989, poolSize: 5, swapsPerDay: 1 })).status, 404);
  assert.equal((await s.call('POST', '/api/playlists/pnope0000/trailers/refresh')).status, 404);
  const list = await s.call('GET', '/api/videos');
  assert.equal(list.body.trailers, null);
  assert.equal(list.body.tmdbConfigured, false);
});

test('writes from another site are refused', async () => {
  const s = await setup();
  const r = await fetch(`${s.base}/api/tmdb`, { method: 'PUT', headers: { Origin: 'http://evil.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ key: KEY }) });
  assert.equal(r.status, 403);
  assert.equal(s.store.tmdbKey(), null);
});

test('a trailer deleted by hand is never picked again for that playlist', async () => {
  const s = await setup();
  const pl = s.store.createPlaylist('80s');
  const v = s.store.addVideo({ title: 'Aliens (1986)', source: 'youtube', sourceUrl: 'https://www.youtube.com/watch?v=oSeQQlaCZgU', playlistId: pl.id });
  s.store.noteMovieAdded(pl.id, { id: 679, title: 'Aliens', releaseDate: '1986-07-18' }, 1);
  s.store.tagTrailer(v.id, 679);
  assert.equal((await s.call('DELETE', `/api/videos/${v.id}`)).status, 200);
  assert.equal(s.store.movieHistory(pl.id, Date.now()).get(679)!.bad, true);
});
