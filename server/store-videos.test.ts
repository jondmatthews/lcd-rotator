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

test('addVideo: defaults, a fresh id, queued, appended to main', () => {
  const s = openStore(tmpDb());
  const v = s.addVideo(upload('Clip'));
  assert.match(v.id, VIDEO_ID_RE);
  assert.equal(v.status, 'queued');
  assert.equal(v.progress, 0);
  assert.equal(v.error, null);
  assert.equal(v.file, null);
  assert.equal(v.fit, 'whole');
  assert.deepEqual({ mode: v.mode, startSec: v.startSec, endSec: v.endSec, playSec: v.playSec, random: v.random },
    { mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false });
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
    mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false,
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
