import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore, StoreConflict, StoreError, StoreMissing } from './store.ts';
import { VIDEO_ID_RE } from '../shared/videos.ts';

const tmpDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-vstore-')), 'rotator.db');
const output = (n: number) => ({
  file: `${'0'.repeat(9)}${n}-abcdefabcdef.webm`, poster: `${'0'.repeat(9)}${n}-abcdefabcdef.jpg`,
  durationSec: 60, width: 1280, height: 720, bytes: 1000,
});
const upload = (title: string) => ({ title, source: 'upload' as const, sourceUrl: null });

test('freePlaylistName: free names pass through; clashes get (2), (3); long names are cut to fit 40', () => {
  const s = openStore(tmpDb());
  assert.equal(s.freePlaylistName('  Hits  '), 'Hits');
  s.createPlaylist('Hits');
  assert.equal(s.freePlaylistName('hits'), 'hits (2)');
  s.createPlaylist('Hits (2)');
  assert.equal(s.freePlaylistName('Hits'), 'Hits (3)');
  const long = 'x'.repeat(40);
  assert.equal(s.freePlaylistName('x'.repeat(55)), long);
  s.createPlaylist(long);
  assert.equal(s.freePlaylistName(long), `${'x'.repeat(36)} (2)`);
  assert.equal(s.freePlaylistName('  '), 'YouTube playlist');
  assert.equal(s.freePlaylistName('main'), 'main (2)');   // Main exists from the start
  for (const n of [s.freePlaylistName(long), s.freePlaylistName('Hits')]) assert.doesNotThrow(() => s.createPlaylist(n));
});

test('addVideo: defaults, a fresh id, queued, appended to main', () => {
  const s = openStore(tmpDb());
  const v = s.addVideo(upload('Clip'));
  assert.match(v.id, VIDEO_ID_RE);
  assert.equal(v.status, 'queued');
  assert.equal(v.progress, 0);
  assert.equal(v.error, null);
  assert.equal(v.file, null);
  assert.equal(v.fit, 'whole');
  assert.deepEqual({ mode: v.mode, startSec: v.startSec, endSec: v.endSec, playSec: v.playSec, random: v.random, resume: v.resume },
    { mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false });
  assert.deepEqual(s.getVideo(v.id), v);
  assert.equal(s.getVideo('ffffffffff'), null);
  s.close();
});

test('listVideos keeps insertion order', () => {
  const s = openStore(tmpDb());
  const a = s.addVideo(upload('A'));
  const b = s.addVideo({ title: 'https://youtu.be/x', source: 'youtube', sourceUrl: 'https://youtu.be/x' });
  assert.deepEqual(s.listVideos().map((v) => v.id), [a.id, b.id]);
  assert.equal(s.listVideos()[1]!.sourceUrl, 'https://youtu.be/x');
  s.close();
});

test('a video is playable only once it has an output; job progress never bumps the config version', () => {
  const s = openStore(tmpDb());
  const v = s.addVideo(upload('Clip'));
  assert.deepEqual(s.getConfig().playlists, [{ id: 'main', name: 'Main', items: [] }]);
  const v0 = s.getConfig().version;
  s.setVideoJob(v.id, { status: 'converting', progress: 0.5 });
  assert.equal(s.getConfig().version, v0);
  assert.equal(s.getVideo(v.id)!.progress, 0.5);
  const { previous } = s.setVideoOutput(v.id, output(1));
  assert.deepEqual(previous, { file: null, poster: null });
  s.setVideoJob(v.id, { status: 'ready', progress: 1 });
  const c = s.getConfig();
  assert.ok(c.version > v0);
  assert.deepEqual(c.playlists[0]!.items, [{
    id: v.id, title: 'Clip', file: output(1).file, poster: output(1).poster, durationSec: 60,
    mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false,
  }]);
  // a re-convert reports the files it replaces
  assert.deepEqual(s.setVideoOutput(v.id, output(2)).previous, { file: output(1).file, poster: output(1).poster });
  s.close();
});

test('setVideoJob records an error', () => {
  const s = openStore(tmpDb());
  const v = s.addVideo(upload('Clip'));
  s.setVideoJob(v.id, { status: 'failed', error: 'cancelled' });
  assert.equal(s.getVideo(v.id)!.status, 'failed');
  assert.equal(s.getVideo(v.id)!.error, 'cancelled');
  s.setVideoJob(v.id, { status: 'queued', progress: 0, error: null });
  assert.equal(s.getVideo(v.id)!.error, null);
  s.close();
});

test('setVideoTitle bumps only when the video is playable', () => {
  const s = openStore(tmpDb());
  const v = s.addVideo({ title: 'https://youtu.be/x', source: 'youtube', sourceUrl: 'https://youtu.be/x' });
  const v0 = s.getConfig().version;
  s.setVideoTitle(v.id, 'Real title');
  assert.equal(s.getVideo(v.id)!.title, 'Real title');
  assert.equal(s.getConfig().version, v0);
  s.setVideoOutput(v.id, output(1));
  const v1 = s.getConfig().version;
  s.setVideoTitle(v.id, 'Again');
  assert.ok(s.getConfig().version > v1);
  s.close();
});

test('patchVideo validates, bumps, and says when framing changed (re-convert)', () => {
  const s = openStore(tmpDb());
  const v = s.addVideo(upload('Clip'));
  s.setVideoOutput(v.id, output(1));
  const v0 = s.getConfig().version;
  const r1 = s.patchVideo(v.id, { title: 'New' });
  assert.equal(r1.refit, false);
  assert.equal(r1.video.title, 'New');
  assert.ok(s.getConfig().version > v0);
  assert.equal(s.patchVideo(v.id, { fit: 'fill' }).refit, true);
  assert.equal(s.patchVideo(v.id, { fit: 'fill' }).refit, false);   // unchanged
  const r = s.patchVideo(v.id, { mode: 'segment', startSec: 5, endSec: 20 });
  assert.deepEqual([r.video.mode, r.video.startSec, r.video.endSec], ['segment', 5, 20]);
  assert.equal(s.getConfig().playlists[0]!.items[0]!.endSec, 20);
  assert.throws(() => s.patchVideo(v.id, { endSec: 61 }), StoreError);          // past the 60 s video
  assert.throws(() => s.patchVideo(v.id, { random: true }), StoreError);
  assert.throws(() => s.patchVideo('ffffffffff', { title: 'x' }), StoreMissing);
  s.close();
});

test('setPlaylistOrder: conflicts on a stale version, needs exactly the same ids', () => {
  const s = openStore(tmpDb());
  const a = s.addVideo(upload('A')), b = s.addVideo(upload('B')), c = s.addVideo(upload('C'));
  const pv = s.playlistVersion();
  assert.throws(() => s.setPlaylistOrder('main', [c.id, b.id], pv), StoreError);
  assert.throws(() => s.setPlaylistOrder('main', [c.id, b.id, b.id], pv), StoreError);
  assert.throws(() => s.setPlaylistOrder('nope', [c.id, b.id, a.id], pv), StoreMissing);
  const v0 = s.getConfig().version;
  s.setPlaylistOrder('main', [c.id, a.id, b.id], pv);
  assert.deepEqual(s.listVideos().map((v) => v.id), [c.id, a.id, b.id]);
  assert.ok(s.playlistVersion() > pv);
  assert.ok(s.getConfig().version > v0);
  assert.throws(() => s.setPlaylistOrder('main', [a.id, b.id, c.id], pv), StoreConflict);
  s.close();
});

test('adding or deleting a video moves the playlist version (a reorder based on the old list conflicts)', () => {
  const s = openStore(tmpDb());
  const a = s.addVideo(upload('A'));
  const pv = s.playlistVersion();
  const b = s.addVideo(upload('B'));
  assert.throws(() => s.setPlaylistOrder('main', [b.id, a.id], pv), StoreConflict);
  const pv2 = s.playlistVersion();
  s.deleteVideo(a.id);
  assert.ok(s.playlistVersion() > pv2);
  s.close();
});

test('deleteVideo removes it from the list and the playlist; unknown id is StoreMissing', () => {
  const s = openStore(tmpDb());
  const a = s.addVideo(upload('A'));
  s.setVideoOutput(a.id, output(1));
  const v0 = s.getConfig().version;
  const gone = s.deleteVideo(a.id);
  assert.equal(gone.id, a.id);
  assert.deepEqual(s.listVideos(), []);
  assert.deepEqual(s.getConfig().playlists[0]!.items, []);
  assert.ok(s.getConfig().version > v0);
  assert.throws(() => s.deleteVideo(a.id), StoreMissing);
  s.close();
});

test('an existing (pre-video) database keeps its slides and prefs and gains an empty Main playlist', () => {
  const db = tmpDb();
  const s1 = openStore(db);
  s1.setSlides([{ id: 'x', type: 'clock-weather', enabled: true, durationSec: 9, settings: { a: 1 } }]);
  s1.patchPrefs({ theme: 'signal' });
  s1.close();
  // Make it look like a schema-2 database from before this plan.
  const raw = new DatabaseSync(db);
  raw.exec("DROP TABLE playlist_items; DROP TABLE playlists; DROP TABLE videos; UPDATE meta SET value = '2' WHERE key = 'schema'; DELETE FROM meta WHERE key = 'playlistVersion';");
  raw.close();
  const s2 = openStore(db);
  const c = s2.getConfig();
  assert.deepEqual(c.slides.map((x) => x.id), ['x']);
  assert.equal(c.prefs.theme, 'signal');
  assert.deepEqual(c.playlists, [{ id: 'main', name: 'Main', items: [] }]);
  assert.equal(typeof s2.playlistVersion(), 'number');
  s2.addVideo(upload('A'));
  assert.equal(s2.listVideos().length, 1);
  s2.close();
});

// --- Plan 3b: multiple playlists ------------------------------------------------------------------
test('playlists: create, rename, list with counts; Main first', () => {
  const s = openStore(tmpDb());
  const p = s.createPlaylist('  Game day ');
  assert.match(p.id, /^p[0-9a-f]{8}$/);
  assert.equal(p.name, 'Game day');
  s.addVideo({ ...upload('A'), playlistId: p.id });
  assert.deepEqual(s.listPlaylists(), [{ id: 'main', name: 'Main', count: 0 }, { id: p.id, name: 'Game day', count: 1 }]);
  s.renamePlaylist('main', 'Chill');
  assert.equal(s.listPlaylists()[0]!.name, 'Chill');
  assert.deepEqual(s.getConfig().playlists.map((x) => x.name), ['Chill', 'Game day']);
  s.close();
});

test('playlist names: 1-40 characters, unique ignoring case', () => {
  const s = openStore(tmpDb());
  s.createPlaylist('Game day');
  assert.throws(() => s.createPlaylist('game DAY'), StoreError);
  assert.throws(() => s.createPlaylist('   '), StoreError);
  assert.throws(() => s.createPlaylist('x'.repeat(41)), StoreError);
  assert.throws(() => s.renamePlaylist('main', 'GAME day'), StoreError);
  s.renamePlaylist('main', 'main');   // renaming to its own name (any case) is fine
  assert.throws(() => s.renamePlaylist('pffffffff', 'x'), StoreMissing);
  s.close();
});

test('deletePlaylist: Main is refused; another removes its videos and returns their ids', () => {
  const s = openStore(tmpDb());
  const p = s.createPlaylist('Game day');
  const a = s.addVideo({ ...upload('A'), playlistId: p.id });
  const b = s.addVideo(upload('B'));
  assert.throws(() => s.deletePlaylist('main'), StoreError);
  assert.throws(() => s.deletePlaylist('pffffffff'), StoreMissing);
  const v0 = s.getConfig().version;
  assert.deepEqual(s.deletePlaylist(p.id), [a.id]);
  assert.equal(s.getVideo(a.id), null);
  assert.deepEqual(s.listVideos().map((v) => v.id), [b.id]);
  assert.deepEqual(s.listPlaylists().map((x) => x.id), ['main']);
  assert.ok(s.getConfig().version > v0);
  s.close();
});

test('moveVideo appends to the other playlist; playlistOf follows it', () => {
  const s = openStore(tmpDb());
  const p = s.createPlaylist('Game day');
  const x = s.addVideo({ ...upload('X'), playlistId: p.id });
  const a = s.addVideo(upload('A'));
  s.setVideoOutput(a.id, output(1));
  assert.equal(s.playlistOf(a.id), 'main');
  const v0 = s.getConfig().version;
  s.moveVideo(a.id, p.id);
  assert.equal(s.playlistOf(a.id), p.id);
  assert.deepEqual(s.listVideos(p.id).map((v) => v.id), [x.id, a.id]);
  assert.deepEqual(s.listVideos('main'), []);
  assert.ok(s.getConfig().version > v0);
  assert.deepEqual(s.getConfig().playlists.find((pl) => pl.id === p.id)!.items.map((i) => i.id), [a.id]);
  assert.throws(() => s.moveVideo(a.id, 'pffffffff'), StoreMissing);
  assert.throws(() => s.moveVideo('ffffffffff', 'main'), StoreMissing);
  s.close();
});

test('listVideos() with no playlist lists every video; addVideo into an unknown playlist is refused', () => {
  const s = openStore(tmpDb());
  const p = s.createPlaylist('Game day');
  const a = s.addVideo(upload('A'));
  const b = s.addVideo({ ...upload('B'), playlistId: p.id });
  assert.deepEqual(s.listVideos().map((v) => v.id).sort(), [a.id, b.id].sort());
  assert.deepEqual(s.listVideos('main').map((v) => v.id), [a.id]);
  assert.throws(() => s.addVideo({ ...upload('C'), playlistId: 'pffffffff' }), StoreMissing);
  s.close();
});

test('resume: stored, sent on the PlayItem, and an existing videos table gains the column', () => {
  const db = tmpDb();
  const s = openStore(db);
  const v = s.addVideo(upload('Long'));
  s.setVideoOutput(v.id, output(1));
  s.setVideoJob(v.id, { status: 'ready', progress: 1 });
  assert.equal(s.getVideo(v.id)!.resume, false);
  s.patchVideo(v.id, { resume: true });
  assert.equal(s.getVideo(v.id)!.resume, true);
  assert.equal(s.getConfig().playlists[0]!.items[0]!.resume, true);
  assert.throws(() => s.patchVideo(v.id, { resume: true, mode: 'duration' }), StoreError);
  s.close();
  // A database from before the column existed: the video reads back with resume off.
  const raw = new DatabaseSync(db);
  raw.exec('ALTER TABLE videos DROP COLUMN resume');
  raw.close();
  const s2 = openStore(db);
  assert.equal(s2.getVideo(v.id)!.resume, false);
  s2.patchVideo(v.id, { resume: true });
  assert.equal(s2.getVideo(v.id)!.resume, true);
  s2.close();
});
