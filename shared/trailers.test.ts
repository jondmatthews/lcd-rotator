import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseTrailer, discoverRanges, FEED_DEFAULTS, isFresh, pickOrder, picksWanted, trimPlan, validateFeed, yearInFeed,
  type Candidate, type FeedVideo, type TmdbVideo,
} from './trailers.ts';

const JAN_15_2027 = new Date('2027-01-15T12:00:00Z');

test('defaults: keep 20, swap 5 a day', () => {
  assert.deepEqual(FEED_DEFAULTS, { poolSize: 20, swapsPerDay: 5 });
});

test('validateFeed: years 1900 to this year + 2, From <= To, present is null, pool 1-50, swaps 0-pool', () => {
  assert.deepEqual(validateFeed({ fromYear: 1980, toYear: 1989, poolSize: 20, swapsPerDay: 5 }, 2026), { fromYear: 1980, toYear: 1989, poolSize: 20, swapsPerDay: 5 });
  assert.deepEqual(validateFeed({ fromYear: 2027, toYear: null, poolSize: 10, swapsPerDay: 0 }, 2026), { fromYear: 2027, toYear: null, poolSize: 10, swapsPerDay: 0 });
  assert.throws(() => validateFeed({ fromYear: 1899, toYear: 1950, poolSize: 20, swapsPerDay: 5 }, 2026), /from 1900 to 2028/);
  assert.throws(() => validateFeed({ fromYear: 2000, toYear: 2029, poolSize: 20, swapsPerDay: 5 }, 2026), /from 1900 to 2028/);
  assert.throws(() => validateFeed({ fromYear: 1990, toYear: 1980, poolSize: 20, swapsPerDay: 5 }, 2026), /can't be before/);
  assert.throws(() => validateFeed({ fromYear: 1990.5, toYear: null, poolSize: 20, swapsPerDay: 5 }, 2026), /whole/);
  assert.throws(() => validateFeed({ fromYear: 1990, toYear: null, poolSize: 51, swapsPerDay: 5 }, 2026), /keep 1 to 50/);
  assert.throws(() => validateFeed({ fromYear: 1990, toYear: null, poolSize: 0, swapsPerDay: 0 }, 2026), /keep 1 to 50/);
  assert.throws(() => validateFeed({ fromYear: 1990, toYear: null, poolSize: 10, swapsPerDay: 11 }, 2026), /swap 0 to 10/);
  assert.throws(() => validateFeed({ fromYear: 1990, poolSize: 10, swapsPerDay: 1 }, 2026), /To year/);
  assert.throws(() => validateFeed('nope', 2026), /object/);
});

test('fresh mode: present, or a To year of this year or later', () => {
  assert.equal(isFresh({ fromYear: 1980, toYear: null }, 2027), true);
  assert.equal(isFresh({ fromYear: 2027, toYear: 2027 }, 2027), true);
  assert.equal(isFresh({ fromYear: 1980, toYear: 1989 }, 2027), false);
  assert.equal(isFresh({ fromYear: 2020, toYear: 2026 }, 2027), false);
});

test('ranges for a past decade: one query, with a vote minimum', () => {
  assert.deepEqual(discoverRanges({ fromYear: 1980, toYear: 1989 }, JAN_15_2027), [
    { gte: '1980-01-01', lte: '1989-12-31', minVotes: 100 },
  ]);
});

test('"2027 only" in January 2027: recent releases and upcoming, no vote minimum', () => {
  assert.deepEqual(discoverRanges({ fromYear: 2027, toYear: 2027 }, JAN_15_2027), [
    { gte: '2027-01-01', lte: '2027-01-15', minVotes: null },
    { gte: '2027-01-16', lte: '2027-12-31', minVotes: null },
  ]);
});

test('2000 to present: established with votes, the last 60 days without, and two years of upcoming', () => {
  assert.deepEqual(discoverRanges({ fromYear: 2000, toYear: null }, JAN_15_2027), [
    { gte: '2000-01-01', lte: '2026-11-16', minVotes: 100 },
    { gte: '2026-11-17', lte: '2027-01-15', minVotes: null },
    { gte: '2027-01-16', lte: '2029-01-15', minVotes: null },
  ]);
});

test('a range entirely in the future: upcoming only', () => {
  assert.deepEqual(discoverRanges({ fromYear: 2028, toYear: 2028 }, JAN_15_2027), [{ gte: '2028-01-01', lte: '2028-12-31', minVotes: null }]);
});

test('yearInFeed: release year inside the range; present has no end; no date is outside', () => {
  assert.equal(yearInFeed('1985-07-03', { fromYear: 1980, toYear: 1989 }), true);
  assert.equal(yearInFeed('1990-01-01', { fromYear: 1980, toYear: 1989 }), false);
  assert.equal(yearInFeed('2031-05-01', { fromYear: 2000, toYear: null }), true);
  assert.equal(yearInFeed('', { fromYear: 2000, toYear: null }), false);
});

const c = (id: number, popularity: number): Candidate => ({ id, title: `M${id}`, releaseDate: '2027-03-01', popularity });

test('fresh picks: never-added first by popularity, then least recently added; skips in-playlist and bad', () => {
  const cands = [c(1, 50), c(2, 90), c(3, 70), c(4, 10), c(5, 99), c(6, 80)];
  const history = new Map([[3, { lastAddedAt: 200, bad: false }], [4, { lastAddedAt: 100, bad: false }], [6, { lastAddedAt: 0, bad: true }]]);
  const order = pickOrder(cands, { fresh: true, inPlaylist: new Set([5]), history, rand: () => 0.5 });
  assert.deepEqual(order.map((x) => x.id), [2, 1, 4, 3]);
});

test('past picks: never-added in random order, then least recently added', () => {
  const cands = [c(1, 50), c(2, 90), c(3, 70), c(4, 10)];
  const history = new Map([[3, { lastAddedAt: 200, bad: false }], [4, { lastAddedAt: 100, bad: false }]]);
  const seq = [0.9, 0.1];
  const order = pickOrder(cands, { fresh: false, inPlaylist: new Set(), history, rand: () => seq.shift() ?? 0 });
  assert.deepEqual(order.slice(2).map((x) => x.id), [4, 3]);
  assert.deepEqual(new Set(order.slice(0, 2).map((x) => x.id)), new Set([1, 2]));
});

test('picksWanted: fill to the pool, and always at least the daily swaps', () => {
  assert.equal(picksWanted({ poolSize: 20, swapsPerDay: 5 }, 0), 20);
  assert.equal(picksWanted({ poolSize: 20, swapsPerDay: 5 }, 18), 5);
  assert.equal(picksWanted({ poolSize: 20, swapsPerDay: 5 }, 20), 5);
  assert.equal(picksWanted({ poolSize: 20, swapsPerDay: 0 }, 20), 0);
  assert.equal(picksWanted({ poolSize: 20, swapsPerDay: 0 }, 12), 8);
});

const vid = (key: string, over: Partial<TmdbVideo> = {}): TmdbVideo => ({ key: key.padEnd(11, '_'), site: 'YouTube', type: 'Trailer', official: true, published_at: '2026-06-01T00:00:00.000Z', ...over });

test('chooseTrailer: newest official YouTube trailer; teasers only when there is no trailer', () => {
  assert.equal(chooseTrailer([vid('a', { published_at: '2026-01-01T00:00:00Z' }), vid('b'), vid('c', { type: 'Clip', published_at: '2026-09-01T00:00:00Z' })])?.key[0], 'b');
  assert.equal(chooseTrailer([vid('a', { official: false, published_at: '2026-09-01T00:00:00Z' }), vid('b')])?.key[0], 'b');
  assert.equal(chooseTrailer([vid('a', { official: false })])?.key[0], 'a');
  assert.equal(chooseTrailer([vid('t', { type: 'Teaser' }), vid('f', { type: 'Featurette' })])?.key[0], 't');
  assert.equal(chooseTrailer([vid('v', { site: 'Vimeo' }), vid('x', { type: 'Clip' })]), null);
  assert.equal(chooseTrailer([vid('bad key!')]), null);
  assert.equal(chooseTrailer([]), null);
});

const fv = (id: string, movieId: number, createdAt: number, over: Partial<FeedVideo> = {}): FeedVideo => ({ id, movieId, createdAt, playable: true, failed: false, ...over });

test('trimPlan: failed ones go and their movie is marked bad', () => {
  assert.deepEqual(trimPlan([fv('a', 1, 1), fv('b', 2, 2, { failed: true, playable: false })], 20), { remove: ['b'], bad: [2] });
});

test('trimPlan: an older video of the same movie goes once the newer one plays, not before', () => {
  assert.deepEqual(trimPlan([fv('old', 1, 1), fv('new', 1, 2, { playable: false })], 20), { remove: [], bad: [] });
  assert.deepEqual(trimPlan([fv('old', 1, 1), fv('new', 1, 2)], 20), { remove: ['old'], bad: [] });
});

test('trimPlan: over the pool, the oldest playable ones go; ones still converting do not count', () => {
  const vids = [fv('a', 1, 1), fv('b', 2, 2), fv('c', 3, 3), fv('d', 4, 4, { playable: false }), fv('e', 5, 5)];
  assert.deepEqual(trimPlan(vids, 3), { remove: ['a'], bad: [] });
  assert.deepEqual(trimPlan(vids, 2), { remove: ['a', 'b'], bad: [] });
  assert.deepEqual(trimPlan(vids, 4), { remove: [], bad: [] });
});
