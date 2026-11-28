import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, StoreMissing } from './store.ts';

const tmpDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-tstore-')), 'rotator.db');
const S = { fromYear: 1980, toYear: 1989, poolSize: 20, swapsPerDay: 5 };

test('the TMDB key: none at first, saved, removed; never in the display config', () => {
  const s = openStore(tmpDb());
  assert.equal(s.tmdbKey(), null);
  s.setTmdbKey('0123456789abcdef0123456789abcdef');
  assert.equal(s.tmdbKey(), '0123456789abcdef0123456789abcdef');
  assert.ok(!JSON.stringify(s.getConfig()).includes('0123456789abcdef'));
  s.setTmdbKey(null);
  assert.equal(s.tmdbKey(), null);
  s.close();
});

test('a feed per playlist: saved, listed, run results recorded, turned off; unknown playlist refused', () => {
  const s = openStore(tmpDb());
  const pl = s.createPlaylist('80s trailers');
  assert.equal(s.getTrailerFeed(pl.id), null);
  assert.deepEqual(s.setTrailerFeed(pl.id, S), { playlistId: pl.id, ...S, lastRunAt: null, lastError: null });
  s.setFeedRun(pl.id, { at: 1000, error: 'TMDB refused the key' });
  assert.deepEqual(s.getTrailerFeed(pl.id), { playlistId: pl.id, ...S, lastRunAt: 1000, lastError: 'TMDB refused the key' });
  s.setTrailerFeed(pl.id, { ...S, toYear: null });
  assert.equal(s.getTrailerFeed(pl.id)!.toYear, null);
  assert.equal(s.getTrailerFeed(pl.id)!.lastRunAt, 1000, 'changing settings keeps the last run');
  assert.deepEqual(s.listTrailerFeeds().map((f) => f.playlistId), [pl.id]);
  s.deleteTrailerFeed(pl.id);
  assert.equal(s.getTrailerFeed(pl.id), null);
  assert.throws(() => s.setTrailerFeed('pnope0000', S), StoreMissing);
  s.close();
});

test('feed videos: only tagged videos in that playlist, with their movie and release date', () => {
  const s = openStore(tmpDb());
  const pl = s.createPlaylist('Trailers');
  const mine = s.addVideo({ title: 'My clip', source: 'upload', sourceUrl: null, playlistId: pl.id });
  const t = s.addVideo({ title: 'Aliens (1986)', source: 'youtube', sourceUrl: 'https://www.youtube.com/watch?v=oSeQQlaCZgU', playlistId: pl.id });
  s.noteMovieAdded(pl.id, { id: 679, title: 'Aliens', releaseDate: '1986-07-18' }, 500);
  s.tagTrailer(t.id, 679);
  const fv = s.feedVideos(pl.id);
  assert.deepEqual(fv.map((v) => ({ id: v.id, movieId: v.movieId, releaseDate: v.releaseDate, playable: v.playable, failed: v.failed })),
    [{ id: t.id, movieId: 679, releaseDate: '1986-07-18', playable: false, failed: false }]);
  assert.equal(typeof fv[0]!.createdAt, 'number');
  assert.ok(!fv.some((v) => v.id === mine.id));
  s.setVideoJob(t.id, { status: 'failed', error: 'Video unavailable' });
  assert.equal(s.feedVideos(pl.id)[0]!.failed, true);
  s.close();
});

test('movie history: when each was last added, and which are bad', () => {
  const s = openStore(tmpDb());
  const pl = s.createPlaylist('Trailers');
  s.noteMovieAdded(pl.id, { id: 1, title: 'A', releaseDate: '1981-01-01' }, 100);
  s.noteMovieAdded(pl.id, { id: 1, title: 'A', releaseDate: '1981-01-01' }, 300);
  s.noteMovieAdded(pl.id, { id: 2, title: 'B', releaseDate: '1982-01-01' }, 200);
  s.markMovieBad(pl.id, 2);
  s.markMovieBad(pl.id, 3);   // never added (no trailer found): remembered too
  const h = s.movieHistory(pl.id);
  assert.deepEqual(h.get(1), { lastAddedAt: 300, bad: false });
  assert.deepEqual(h.get(2), { lastAddedAt: 200, bad: true });
  assert.deepEqual(h.get(3), { lastAddedAt: 0, bad: true });
  s.close();
});

test('deleting a playlist deletes its feed and movie history', () => {
  const s = openStore(tmpDb());
  const pl = s.createPlaylist('Trailers');
  s.setTrailerFeed(pl.id, S);
  s.noteMovieAdded(pl.id, { id: 1, title: 'A', releaseDate: '1981-01-01' }, 100);
  s.deletePlaylist(pl.id);
  assert.equal(s.getTrailerFeed(pl.id), null);
  assert.equal(s.movieHistory(pl.id).size, 0);
  s.close();
});
