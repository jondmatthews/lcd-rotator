import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, type Store } from './store.ts';
import { createTrailerFeeds, FEED_RETRY_MS, FEED_RUN_EVERY_MS, NO_TRAILER_RECHECK_MS } from './trailer-feeds.ts';
import { TmdbError, type Tmdb } from './tmdb.ts';
import type { Candidate, DateRange, TmdbVideo } from '../shared/trailers.ts';

const KEY = '0123456789abcdef0123456789abcdef';
const NOW = Date.parse('2027-01-15T12:00:00Z');
const ytKey = (movieId: number, n = 0) => `m${String(movieId).padStart(6, '0')}t${n}`.padEnd(11, '_').slice(0, 11);

/** A fake TMDB: `movies` with release dates and popularity; each has one trailer unless listed in `noTrailer`. */
function fakeTmdb(movies: Candidate[], o: { noTrailer?: number[]; trailerN?: Map<number, number>; fail?: TmdbError; failVideos?: number[] } = {}) {
  const calls: string[] = [];
  const tmdb: Tmdb = {
    async check() {},
    async discover(_k: string, r: DateRange, page: number) {
      calls.push(`discover ${r.gte}..${r.lte} p${page}`);
      if (o.fail) throw o.fail;
      const inRange = movies.filter((m) => m.releaseDate >= r.gte && m.releaseDate <= r.lte).sort((a, b) => b.popularity - a.popularity);
      return { results: inRange.slice((page - 1) * 20, page * 20), totalPages: Math.max(1, Math.ceil(inRange.length / 20)) };
    },
    async videos(_k: string, id: number): Promise<TmdbVideo[]> {
      calls.push(`videos ${id}`);
      if (o.failVideos?.includes(id)) throw new TmdbError('TMDB answered HTTP 404', 'http');
      if (o.noTrailer?.includes(id)) return [{ key: 'clipclipcli', site: 'YouTube', type: 'Clip', official: true, published_at: '' }];
      const n = o.trailerN?.get(id) ?? 0;
      return [{ key: ytKey(id, n), site: 'YouTube', type: 'Trailer', official: true, published_at: `2026-0${n + 1}-01T00:00:00Z` }];
    },
  };
  return { tmdb, calls };
}

function setup(movies: Candidate[], o: Parameters<typeof fakeTmdb>[1] & { key?: string | null; removeThrows?: boolean } = {}) {
  const store: Store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-feeds-')), 'rotator.db'));
  if (o.key !== null) store.setTmdbKey(o.key ?? KEY);
  const pl = store.createPlaylist('Trailers');
  const queued: { url: string; title: string }[] = [];
  const removed: string[] = [];
  const jobs = {
    addYoutube(url: string, playlistId?: string, title?: string) {
      queued.push({ url, title: title ?? '' });
      return store.addVideo({ title: title ?? url, source: 'youtube', sourceUrl: url, playlistId });
    },
    remove(id: string) { if (o.removeThrows) throw new Error('disk on fire'); removed.push(id); store.deleteVideo(id); },
  };
  const { tmdb, calls } = fakeTmdb(movies, o);
  let now = NOW;
  const logs: string[] = [];
  const feeds = createTrailerFeeds({ store, jobs, tmdb, now: () => now, rand: () => 0.5, log: (m) => logs.push(m) });
  /** Pretend every queued video finished converting. */
  const convertAll = () => {
    for (const v of store.listVideos(pl.id)) if (v.file === null && v.status !== 'failed') {
      store.setVideoOutput(v.id, { file: `${v.id}-abcdefabcdef.webm`, poster: `${v.id}-abcdefabcdef.jpg`, durationSec: 150, width: 1280, height: 720, bytes: 1 });
      store.setVideoJob(v.id, { status: 'ready', progress: 1 });
    }
  };
  return { store, pl, feeds, queued, removed, calls, convertAll, logs, advance: (ms: number) => { now += ms; } };
}
const movie = (id: number, releaseDate: string, popularity = 100 - id): Candidate => ({ id, title: `Movie ${id}`, releaseDate, popularity });
const eighties = Array.from({ length: 30 }, (_, i) => movie(i + 1, `198${i % 10}-06-01`));
const S80 = { fromYear: 1980, toYear: 1989, poolSize: 5, swapsPerDay: 2 };

test('the first run fills the pool: one YouTube job per movie, titled with its year, tagged with the movie', async () => {
  const s = setup(eighties);
  s.store.setTrailerFeed(s.pl.id, S80);
  const r = await s.feeds.run(s.pl.id);
  assert.deepEqual(r, { added: 5, error: null });
  assert.equal(s.queued.length, 5);
  assert.match(s.queued[0]!.url, /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/);
  assert.match(s.queued[0]!.title, /^Movie \d+ \(198\d\)$/);
  assert.equal(s.store.feedVideos(s.pl.id).length, 5);
  assert.deepEqual(s.store.getTrailerFeed(s.pl.id)!.lastRunAt, NOW);
  assert.equal(s.store.getTrailerFeed(s.pl.id)!.lastError, null);
  assert.ok(s.calls.some((c) => c === 'discover 1980-01-01..1989-12-31 p1'));
});

test('a later run swaps: adds the daily number; trim removes the oldest once the new ones are ready', async () => {
  const s = setup(eighties);
  s.store.setTrailerFeed(s.pl.id, S80);
  await s.feeds.run(s.pl.id);
  s.convertAll();
  const first = s.store.feedVideos(s.pl.id).map((v) => v.id);
  s.advance(FEED_RUN_EVERY_MS);
  const r = await s.feeds.run(s.pl.id);
  assert.equal(r.added, 2);
  s.feeds.trim();
  assert.deepEqual(s.removed, [], 'nothing goes while the replacements are converting');
  s.convertAll();
  s.feeds.trim();
  assert.deepEqual(s.removed, first.slice(0, 2));
  assert.equal(s.store.feedVideos(s.pl.id).length, 5);
});

test('movies already in the playlist are not picked again; movies without a trailer are skipped and remembered', async () => {
  const s = setup(eighties.slice(0, 8), { noTrailer: [1, 2] });
  s.store.setTrailerFeed(s.pl.id, { ...S80, poolSize: 6, swapsPerDay: 0 });
  await s.feeds.run(s.pl.id);
  const ids = s.store.feedVideos(s.pl.id).map((v) => v.movieId).sort((a, b) => a - b);
  assert.deepEqual(ids, [3, 4, 5, 6, 7, 8]);
  assert.equal(s.store.movieHistory(s.pl.id, NOW).get(1)!.bad, true);
  const r = await s.feeds.run(s.pl.id);
  assert.equal(r.added, 0, 'pool full, no swaps, nothing left');
});

test('a trailer that is unavailable for good is removed by trim and never tried again', async () => {
  const s = setup(eighties.slice(0, 3));
  s.store.setTrailerFeed(s.pl.id, { ...S80, poolSize: 2, swapsPerDay: 0 });
  await s.feeds.run(s.pl.id);
  const [a] = s.store.feedVideos(s.pl.id);
  s.store.setVideoJob(a!.id, { status: 'failed', error: 'ERROR: [youtube] x: Video unavailable' });
  s.feeds.trim();
  assert.deepEqual(s.removed, [a!.id]);
  assert.ok(s.store.badKeys(s.pl.id).has(a!.trailerKey!));
  await s.feeds.run(s.pl.id);
  assert.ok(!s.store.feedVideos(s.pl.id).some((v) => v.movieId === a!.movieId));
  assert.equal(s.store.feedVideos(s.pl.id).length, 2, 'refilled with the third movie');
});

test('changing the years fills with the new range; the old trailers go only as the new ones are ready', async () => {
  const nineties = Array.from({ length: 8 }, (_, i) => movie(200 + i, `199${i}-03-01`, 50 - i));
  const s = setup([...eighties, ...nineties]);
  s.store.setTrailerFeed(s.pl.id, S80);
  await s.feeds.run(s.pl.id);
  s.convertAll();
  s.store.setTrailerFeed(s.pl.id, { fromYear: 1990, toYear: 1999, poolSize: 5, swapsPerDay: 2 });
  const r = await s.feeds.run(s.pl.id);
  assert.equal(r.added, 5, 'a full pool of the new years, not just the daily swaps');
  s.feeds.trim();
  assert.deepEqual(s.removed, [], 'the 80s trailers keep playing while the 90s ones convert');
  s.convertAll();
  s.feeds.trim();
  const left = s.store.feedVideos(s.pl.id);
  assert.equal(left.length, 5);
  assert.ok(left.every((v) => v.releaseDate.startsWith('199')), JSON.stringify(left));
});

test('videos Jon added himself are never touched', async () => {
  const s = setup(eighties);
  const mine = s.store.addVideo({ title: 'Mine', source: 'upload', sourceUrl: null, playlistId: s.pl.id });
  s.store.setTrailerFeed(s.pl.id, { ...S80, poolSize: 1, swapsPerDay: 1 });
  for (let i = 0; i < 3; i++) { await s.feeds.run(s.pl.id); s.convertAll(); s.feeds.trim(); }
  assert.ok(s.store.getVideo(mine.id));
  assert.ok(!s.removed.includes(mine.id));
});

test('present: new movies first by popularity, upcoming ones included', async () => {
  const s = setup([movie(1, '2010-01-01', 999), movie(2, '2027-01-10', 50), movie(3, '2027-08-01', 80), movie(4, '2028-03-01', 70)]);
  s.store.setTrailerFeed(s.pl.id, { fromYear: 2027, toYear: null, poolSize: 3, swapsPerDay: 1 });
  await s.feeds.run(s.pl.id);
  assert.deepEqual(s.queued.map((q) => q.title), ['Movie 3 (2027)', 'Movie 4 (2028)', 'Movie 2 (2027)']);
});

test('present: a newer trailer for a movie in the pool is queued; trim drops the old one once it plays', async () => {
  const trailerN = new Map<number, number>();
  const s = setup([movie(1, '2027-05-01', 90)], { trailerN });
  s.store.setTrailerFeed(s.pl.id, { fromYear: 2027, toYear: null, poolSize: 1, swapsPerDay: 0 });
  await s.feeds.run(s.pl.id);
  s.convertAll();
  const [old] = s.store.feedVideos(s.pl.id);
  trailerN.set(1, 1);
  await s.feeds.run(s.pl.id);
  assert.equal(s.queued.length, 2);
  assert.ok(s.queued[1]!.url.endsWith(ytKey(1, 1)));
  await s.feeds.run(s.pl.id);
  assert.equal(s.queued.length, 2, 'not queued twice while it converts');
  s.convertAll();
  s.feeds.trim();
  assert.deepEqual(s.removed, [old!.id]);
});

test('no key: nothing is fetched and the feed says so', async () => {
  const s = setup(eighties, { key: null });
  s.store.setTrailerFeed(s.pl.id, S80);
  assert.deepEqual(await s.feeds.run(s.pl.id), { added: 0, error: 'Add a TMDB key in Settings' });
  assert.deepEqual(s.calls, []);
  assert.equal(s.store.getTrailerFeed(s.pl.id)!.lastError, 'Add a TMDB key in Settings');
});

test('a TMDB error is recorded on the feed; nothing is removed', async () => {
  const s = setup(eighties, { fail: new TmdbError('TMDB refused the key', 'auth') });
  s.store.setTrailerFeed(s.pl.id, S80);
  assert.deepEqual(await s.feeds.run(s.pl.id), { added: 0, error: 'TMDB refused the key' });
  assert.equal(s.store.getTrailerFeed(s.pl.id)!.lastError, 'TMDB refused the key');
  assert.deepEqual(s.removed, []);
});

test('tick runs a feed once a day, retries an error after an hour, and trims every time', async () => {
  const s = setup(eighties);
  s.store.setTrailerFeed(s.pl.id, S80);
  await s.feeds.tick();
  assert.equal(s.queued.length, 5, 'never run: runs now');
  s.advance(FEED_RUN_EVERY_MS - 1000);
  await s.feeds.tick();
  assert.equal(s.queued.length, 5, 'not yet a day');
  s.advance(1000);
  await s.feeds.tick();
  assert.equal(s.queued.length, 7, 'a day later: the daily swaps');
  s.store.setFeedRun(s.pl.id, { at: Date.parse('2027-01-20T00:00:00Z'), error: "couldn't reach TMDB (the connection failed)" });
  s.advance(Date.parse('2027-01-20T00:00:00Z') + FEED_RETRY_MS - (NOW + FEED_RUN_EVERY_MS));
  await s.feeds.tick();
  assert.equal(s.queued.length, 9, 'an error is retried after an hour');
});

test('two runs of the same feed at once share one run', async () => {
  const s = setup(eighties);
  s.store.setTrailerFeed(s.pl.id, S80);
  const [a, b] = await Promise.all([s.feeds.run(s.pl.id), s.feeds.run(s.pl.id)]);
  assert.deepEqual(a, b);
  assert.equal(s.queued.length, 5);
});

test('turning a feed off keeps its videos; turning it on again does not download them again', async () => {
  const s = setup(eighties);
  s.store.setTrailerFeed(s.pl.id, S80);
  await s.feeds.run(s.pl.id);
  s.store.deleteTrailerFeed(s.pl.id);
  s.feeds.trim();
  assert.equal(s.store.listVideos(s.pl.id).length, 5);
  s.store.setTrailerFeed(s.pl.id, S80);
  const r = await s.feeds.run(s.pl.id);
  assert.equal(r.added, 0, 'pool already full, and today\'s additions count');
  const urls = s.store.listVideos(s.pl.id).map((v) => v.sourceUrl);
  assert.equal(new Set(urls).size, urls.length, 'no duplicates');
});

test('Refresh now, re-saving or retries never add more than the daily swaps', async () => {
  const s = setup(eighties);
  s.store.setTrailerFeed(s.pl.id, S80);
  await s.feeds.run(s.pl.id);
  s.advance(FEED_RUN_EVERY_MS);
  assert.equal((await s.feeds.run(s.pl.id)).added, 2);
  assert.equal((await s.feeds.run(s.pl.id)).added, 0);
  assert.equal((await s.feeds.run(s.pl.id)).added, 0);
  s.advance(FEED_RUN_EVERY_MS);
  assert.equal((await s.feeds.run(s.pl.id)).added, 2);
});

test('an upcoming movie without a trailer yet is looked at again later, and gets in once it has one', async () => {
  const noTrailer = [3];
  const s = setup([movie(3, '2027-09-01', 99), movie(4, '2027-05-01', 10)], { noTrailer });
  s.store.setTrailerFeed(s.pl.id, { fromYear: 2027, toYear: null, poolSize: 2, swapsPerDay: 0 });
  await s.feeds.run(s.pl.id);
  assert.deepEqual(s.queued.map((q) => q.title), ['Movie 4 (2027)']);
  noTrailer.length = 0;   // its trailer comes out
  s.advance(FEED_RUN_EVERY_MS);
  await s.feeds.run(s.pl.id);
  assert.equal(s.queued.length, 1, 'not looked at again straight away');
  s.advance(NO_TRAILER_RECHECK_MS);
  await s.feeds.run(s.pl.id);
  assert.deepEqual(s.queued.map((q) => q.title), ['Movie 4 (2027)', 'Movie 3 (2027)']);
});

test('a download interrupted by a restart is removed without blaming the trailer; it can come back', async () => {
  const s = setup(eighties.slice(0, 1));
  s.store.setTrailerFeed(s.pl.id, { ...S80, poolSize: 1, swapsPerDay: 0 });
  await s.feeds.run(s.pl.id);
  const [a] = s.store.feedVideos(s.pl.id);
  s.store.setVideoJob(a!.id, { status: 'failed', error: 'interrupted by a server restart' });
  s.feeds.trim();
  assert.deepEqual(s.removed, [a!.id]);
  assert.equal(s.store.badKeys(s.pl.id).size, 0);
  await s.feeds.run(s.pl.id);
  assert.equal(s.queued.length, 2, 'queued again');
});

test('one movie TMDB can\'t look up is skipped; the run carries on', async () => {
  const s = setup(eighties.slice(0, 4), { failVideos: [1] });
  s.store.setTrailerFeed(s.pl.id, { ...S80, poolSize: 3, swapsPerDay: 0 });
  const r = await s.feeds.run(s.pl.id);
  assert.deepEqual(r, { added: 3, error: null });
});

test('a feed waiting for a key runs at the next tick once the key is there', async () => {
  const s = setup(eighties, { key: null });
  s.store.setTrailerFeed(s.pl.id, S80);
  await s.feeds.run(s.pl.id);
  s.store.setTmdbKey(KEY);
  await s.feeds.tick();
  assert.equal(s.queued.length, 5);
});

test('tick never throws: a failure is logged', async () => {
  const s = setup(eighties.slice(0, 3), { removeThrows: true });
  s.store.setTrailerFeed(s.pl.id, { ...S80, poolSize: 1, swapsPerDay: 0 });
  await s.feeds.run(s.pl.id);
  const [a] = s.store.feedVideos(s.pl.id);
  s.store.setVideoJob(a!.id, { status: 'failed', error: 'x' });
  await s.feeds.tick();
  assert.ok(s.logs.some((l) => /disk on fire/.test(l)), JSON.stringify(s.logs));
});
