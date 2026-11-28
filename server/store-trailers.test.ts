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
  assert.deepEqual(fv.map((v) => ({ id: v.id, movieId: v.movieId, releaseDate: v.releaseDate, playable: v.playable, failed: v.failed, trailerKey: v.trailerKey, error: v.error })),
    [{ id: t.id, movieId: 679, releaseDate: '1986-07-18', playable: false, failed: false, trailerKey: 'oSeQQlaCZgU', error: null }]);
  assert.equal(typeof fv[0]!.createdAt, 'number');
  assert.ok(!fv.some((v) => v.id === mine.id));
  s.setVideoJob(t.id, { status: 'failed', error: 'Video unavailable' });
  assert.equal(s.feedVideos(pl.id)[0]!.failed, true);
  assert.equal(s.feedVideos(pl.id)[0]!.error, 'Video unavailable');
  assert.deepEqual(s.videoMovie(t.id), { playlistId: pl.id, movieId: 679 });
  assert.equal(s.videoMovie(mine.id), null);
  s.close();
});

test('movie history: last added; "no trailer yet" only until a date; deleted by hand for good; bad trailer keys', () => {
  const s = openStore(tmpDb());
  const pl = s.createPlaylist('Trailers');
  s.noteMovieAdded(pl.id, { id: 1, title: 'A', releaseDate: '1981-01-01' }, 100);
  s.noteMovieAdded(pl.id, { id: 1, title: 'A', releaseDate: '1981-01-01' }, 300);
  s.noteMovieAdded(pl.id, { id: 2, title: 'B', releaseDate: '1982-01-01' }, 200);
  s.banMovie(pl.id, 2);
  s.markNoTrailer(pl.id, 3, 1000);   // never added: remembered too
  assert.deepEqual(s.movieHistory(pl.id, 500).get(1), { lastAddedAt: 300, bad: false });
  assert.deepEqual(s.movieHistory(pl.id, 500).get(2), { lastAddedAt: 200, bad: true });
  assert.deepEqual(s.movieHistory(pl.id, 500).get(3), { lastAddedAt: 0, bad: true });
  assert.deepEqual(s.movieHistory(pl.id, 1000).get(3), { lastAddedAt: 0, bad: false }, 'looked again after the date');
  assert.equal(s.addedSince(pl.id, 150), 2);
  assert.equal(s.addedSince(pl.id, 250), 1);
  s.markKeyBad(pl.id, 'oSeQQlaCZgU');
  assert.deepEqual([...s.badKeys(pl.id)], ['oSeQQlaCZgU']);
  s.close();
});

test('moving a trailer to another playlist makes it an ordinary video there', () => {
  const s = openStore(tmpDb());
  const a = s.createPlaylist('A');
  const b = s.createPlaylist('B');
  const t = s.addVideo({ title: 'Aliens (1986)', source: 'youtube', sourceUrl: 'https://www.youtube.com/watch?v=oSeQQlaCZgU', playlistId: a.id });
  s.tagTrailer(t.id, 679);
  s.moveVideo(t.id, b.id);
  assert.equal(s.videoMovie(t.id), null);
  assert.equal(s.feedVideos(b.id).length, 0);
  s.close();
});

test('deleting a playlist deletes its feed, movie history and bad keys', () => {
  const s = openStore(tmpDb());
  const pl = s.createPlaylist('Trailers');
  s.setTrailerFeed(pl.id, S);
  s.noteMovieAdded(pl.id, { id: 1, title: 'A', releaseDate: '1981-01-01' }, 100);
  s.markKeyBad(pl.id, 'oSeQQlaCZgU');
  s.deletePlaylist(pl.id);
  assert.equal(s.getTrailerFeed(pl.id), null);
  assert.equal(s.movieHistory(pl.id, 0).size, 0);
  assert.equal(s.badKeys(pl.id).size, 0);
  s.close();
});

test('turning a feed off keeps the tags and history, so turning it on again picks up the same trailers', () => {
  const s = openStore(tmpDb());
  const pl = s.createPlaylist('Trailers');
  s.setTrailerFeed(pl.id, S);
  const t = s.addVideo({ title: 'Aliens (1986)', source: 'youtube', sourceUrl: 'https://www.youtube.com/watch?v=oSeQQlaCZgU', playlistId: pl.id });
  s.noteMovieAdded(pl.id, { id: 679, title: 'Aliens', releaseDate: '1986-07-18' }, 100);
  s.tagTrailer(t.id, 679);
  s.deleteTrailerFeed(pl.id);
  assert.equal(s.getTrailerFeed(pl.id), null);
  assert.equal(s.feedVideos(pl.id).length, 1);
  assert.equal(s.movieHistory(pl.id, 0).size, 1);
  s.close();
});
