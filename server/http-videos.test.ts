import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './http.ts';
import { createHub } from './hub.ts';
import { openStore, type Store } from './store.ts';
import { loadConfig } from './config.ts';
import { createVideoJobs, type JobTools, type VideoJobs } from './video-jobs.ts';
import { VideoError } from './video-tools.ts';
import type { VideoInfo } from '../shared/videos.ts';
import type { PlaylistListing } from './ytdlp.ts';
import type { YtImportResult, YtPlaylistPreview } from '../shared/youtube.ts';

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanup.reverse()) await c(); cleanup = []; });

const MP4_HEAD = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(100, 1)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

/** Fake tools: "convert" writes bytes that depend on the framing, and can be held at a gate. */
function fakeTools() {
  let hold: Promise<void> | null = null;
  let release = () => {};
  const tools: Partial<JobTools> = {
    async convert(_in, _c, out, o) {
      if (hold) await hold;
      if (o.signal?.aborted) throw new VideoError('cancelled');
      fs.writeFileSync(out, `webm-${o.fit}`);
      return { durationSec: 10, width: 1280, height: 720, fps: 30, codec: 'vp9' };
    },
    async makePoster(_w, jpg) { fs.writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0])); },
    async download(_u, outDir) { const f = path.join(outDir, 'dl.mp4'); fs.writeFileSync(f, MP4_HEAD); return { file: f, title: 'YT' }; },
  };
  return { tools, holdNext() { hold = new Promise((r) => { release = r; }); }, release: () => { release(); hold = null; } };
}

async function setup(opts: { youtube?: boolean; updateYtdlp?: () => Promise<string>; listYoutubePlaylist?: (listId: string) => Promise<PlaylistListing> } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-httpv-'));
  const config = { ...loadConfig({ DATA_DIR: tmp, PORT: '0', YOUTUBE: opts.youtube === false ? undefined : '1' }), widgetPackagePath: path.join(tmp, 'w'), controlIndexPath: path.join(tmp, 'i.html'),
    controlDistDir: path.join(tmp, 'cd'), geocodeUrl: 'http://geo.test' };
  const store = openStore(path.join(tmp, 'r.db'));
  const hub = createHub({ store });
  const fake = fakeTools();
  const jobs: VideoJobs = createVideoJobs({ store, dataDir: tmp, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', tools: fake.tools, onConfigChange: () => hub.broadcastConfig(), log() {} });
  const server = createServer({ config, store, hub, bundle: { current: () => null, onChange() {}, close() {} }, slideServers: new Map(), jobs,
    updateYtdlp: opts.updateYtdlp, listYoutubePlaylist: opts.listYoutubePlaylist });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(async () => { jobs.close(); hub.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); store.close(); });
  const port = (server.address() as AddressInfo).port;
  return { base: `http://127.0.0.1:${port}`, port, store, jobs, tmp, fake };
}

const upload = (base: string, body: Buffer, name = 'Clip.mp4') =>
  fetch(`${base}/api/videos`, { method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-Filename': encodeURIComponent(name) }, body: new Uint8Array(body) });
const postJson = (base: string, p: string, body: unknown, method = 'POST') =>
  fetch(base + p, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const ls = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d) : []);

test('upload a video: 201 queued, original kept; it becomes ready and is served with ranges', async () => {
  const { base, jobs, tmp } = await setup();
  const r = await upload(base, MP4_HEAD, 'Holiday clip.mp4');
  assert.equal(r.status, 201);
  const { video } = await r.json() as { video: VideoInfo };
  assert.equal(video.title, 'Holiday clip');
  assert.ok(['queued', 'converting', 'ready'].includes(video.status));
  await jobs.idle();
  const list = await (await fetch(`${base}/api/videos`)).json() as { videos: VideoInfo[]; playlistVersion: number; active: unknown; disk: { videosBytes: number; sourcesBytes: number } };
  assert.equal(list.videos[0]!.status, 'ready');
  assert.equal(list.active, null);
  assert.ok(list.disk.videosBytes > 0 && list.disk.sourcesBytes === MP4_HEAD.length);
  assert.equal(typeof list.playlistVersion, 'number');
  const media = await fetch(`${base}/media/videos/${list.videos[0]!.file}`, { headers: { Range: 'bytes=0-3' } });
  assert.equal(media.status, 206);
  assert.equal(media.headers.get('content-type'), 'video/webm');
  assert.equal(await media.text(), 'webm');
  const poster = await fetch(`${base}/media/videos/${list.videos[0]!.poster}`);
  assert.equal(poster.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(ls(path.join(tmp, 'tmp')), []);
});

test('an upload that is not a video is 415 and leaves nothing behind', async () => {
  const { base, tmp } = await setup();
  const r = await upload(base, PNG, 'pic.png');
  assert.equal(r.status, 415);
  assert.deepEqual(ls(path.join(tmp, 'tmp')), []);
  assert.deepEqual(((await (await fetch(`${base}/api/videos`)).json()) as { videos: unknown[] }).videos, []);
});

test('an upload declared over 4 GB is refused before reading it', async () => {
  const { port } = await setup();
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method: 'POST', path: '/api/videos', headers: { 'Content-Type': 'video/mp4', 'Content-Length': '5000000000' } },
      (res) => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject);
    req.write(MP4_HEAD);
  });
  assert.equal(status, 413);
});

test('an upload aborted halfway leaves no file, no video, and logs no error', async () => {
  const { port, base, tmp } = await setup();
  const errors: unknown[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => { errors.push(a); };
  try {
    await new Promise<void>((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(`POST /api/videos HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: video/mp4\r\nContent-Length: 10000000\r\n\r\n`);
        sock.write(Buffer.concat([MP4_HEAD, Buffer.alloc(1024 * 1024)]));
        setTimeout(() => { sock.destroy(); resolve(); }, 150);
      });
    });
    const end = Date.now() + 1000;
    while (ls(path.join(tmp, 'tmp')).length && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(ls(path.join(tmp, 'tmp')), []);
    assert.deepEqual(((await (await fetch(`${base}/api/videos`)).json()) as { videos: unknown[] }).videos, []);
    assert.deepEqual(errors, []);
  } finally { console.error = orig; }
});

test('YouTube links: only YouTube is accepted', async () => {
  const { base, jobs } = await setup();
  assert.equal((await postJson(base, '/api/videos', { url: 'https://evil.test/x' })).status, 400);
  assert.equal((await postJson(base, '/api/videos', { nope: 1 })).status, 400);
  const r = await postJson(base, '/api/videos', { url: 'https://youtu.be/abc' });
  assert.equal(r.status, 201);
  await jobs.idle();
  const list = await (await fetch(`${base}/api/videos`)).json() as { videos: VideoInfo[] };
  assert.equal(list.videos[0]!.title, 'YT');
  assert.equal(list.videos[0]!.status, 'ready');
});

test('PATCH framing re-converts while the old file keeps playing', async () => {
  const { base, store, jobs, fake } = await setup();
  const { video } = await (await upload(base, MP4_HEAD)).json() as { video: VideoInfo };
  await jobs.idle();
  const old = store.getVideo(video.id)!.file;
  fake.holdNext();
  const r = await postJson(base, `/api/videos/${video.id}`, { fit: 'fill' }, 'PATCH');
  assert.equal(r.status, 200);
  assert.ok(['queued', 'converting'].includes(store.getVideo(video.id)!.status));
  assert.equal(store.getConfig().playlists[0]!.items[0]!.file, old);
  fake.release();
  await jobs.idle();
  assert.notEqual(store.getVideo(video.id)!.file, old);
  assert.equal((await postJson(base, `/api/videos/${video.id}`, { playSec: 1 }, 'PATCH')).status, 400);
  assert.equal((await postJson(base, '/api/videos/ffffffffff', { title: 'x' }, 'PATCH')).status, 404);
});

test('cancel, retry, delete', async () => {
  const { base, store, jobs, fake } = await setup();
  fake.holdNext();
  const { video } = await (await upload(base, MP4_HEAD)).json() as { video: VideoInfo };
  assert.equal((await fetch(`${base}/api/videos/${video.id}/cancel`, { method: 'POST' })).status, 200);
  fake.release();
  await jobs.idle();
  assert.equal(store.getVideo(video.id)!.status, 'failed');
  assert.equal((await fetch(`${base}/api/videos/${video.id}/retry`, { method: 'POST' })).status, 200);
  await jobs.idle();
  assert.equal(store.getVideo(video.id)!.status, 'ready');
  assert.equal((await fetch(`${base}/api/videos/${video.id}`, { method: 'DELETE' })).status, 200);
  assert.equal(store.getVideo(video.id), null);
  assert.equal((await fetch(`${base}/api/videos/${video.id}`, { method: 'DELETE' })).status, 404);
});

test('playlist order: stale version is 409 with the current list', async () => {
  const { base, jobs } = await setup();
  const a = (await (await upload(base, MP4_HEAD, 'a.mp4')).json() as { video: VideoInfo }).video;
  const b = (await (await upload(base, MP4_HEAD, 'b.mp4')).json() as { video: VideoInfo }).video;
  await jobs.idle();
  const { playlistVersion } = await (await fetch(`${base}/api/videos`)).json() as { playlistVersion: number };
  const ok = await postJson(base, '/api/playlists/main/order', { videoIds: [b.id, a.id], expectedVersion: playlistVersion }, 'PUT');
  assert.equal(ok.status, 200);
  const stale = await postJson(base, '/api/playlists/main/order', { videoIds: [a.id, b.id], expectedVersion: playlistVersion }, 'PUT');
  assert.equal(stale.status, 409);
  const body = await stale.json() as { videos: VideoInfo[] };
  assert.deepEqual(body.videos.map((v) => v.id), [b.id, a.id]);
});

test('media names are checked before touching disk', async () => {
  const { base } = await setup();
  for (const p of ['/media/videos/..%2Fr.db', '/media/videos/x.webm', '/media/videos/0123456789-abcdefabcdef.webm']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }
});

test('a write from another site is refused', async () => {
  const { base } = await setup();
  const r = await fetch(`${base}/api/videos`, { method: 'POST', headers: { Origin: 'http://evil.test', 'Content-Type': 'video/mp4' }, body: new Uint8Array(MP4_HEAD) });
  assert.equal(r.status, 403);
});

test('playVideo needs an enabled video slide and a ready video', async () => {
  const { base, store, jobs } = await setup();
  const { video } = await (await upload(base, MP4_HEAD)).json() as { video: VideoInfo };
  await jobs.idle();
  const play = () => postJson(base, '/api/commands', { name: 'playVideo', videoId: video.id });
  const none = await play();
  assert.equal(none.status, 409);
  assert.match((await none.json() as { error: string }).error, /Add a Video slide for Main first/);
  const c = store.getConfig();
  store.setSlides([...c.slides, { id: 'video-1', type: 'video', enabled: true, durationSec: 30, settings: {} }], c.slidesVersion);
  assert.equal((await play()).status, 200);
  const q = store.addVideo({ title: 'q', source: 'upload', sourceUrl: null });
  assert.equal((await postJson(base, '/api/commands', { name: 'playVideo', videoId: q.id })).status, 409);
});

test('yt-dlp update reports the new version, or the error as 422', async () => {
  const good = await setup({ updateYtdlp: async () => '2026.11.20' });
  const r = await fetch(`${good.base}/api/yt-dlp/update`, { method: 'POST' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { version: '2026.11.20' });
  const bad = await setup({ updateYtdlp: async () => { throw new VideoError("couldn't download yt-dlp (HTTP 404)"); } });
  const r2 = await fetch(`${bad.base}/api/yt-dlp/update`, { method: 'POST' });
  assert.equal(r2.status, 422);
  assert.match((await r2.json() as { error: string }).error, /HTTP 404/);
});

// --- Plan 3b: multiple playlists ------------------------------------------------------------------
type ListBody = { videos: VideoInfo[]; playlists: { id: string; name: string; count: number }[]; playlist: string };
const listOf = async (base: string, pl?: string) => (await (await fetch(`${base}/api/videos${pl ? `?playlist=${pl}` : ''}`)).json()) as ListBody;
const newPlaylist = async (base: string, name: string) => (await (await postJson(base, '/api/playlists', { name })).json() as { playlist: { id: string } }).playlist.id;

test('the list names the playlists and shows one (Main by default); an unknown one is 404', async () => {
  const { base } = await setup();
  const l = await listOf(base);
  assert.equal(l.playlist, 'main');
  assert.deepEqual(l.playlists, [{ id: 'main', name: 'Main', count: 0 }]);
  assert.equal((await fetch(`${base}/api/videos?playlist=pffffffff`)).status, 404);
});

test('create a playlist; uploads and links go into the playlist named', async () => {
  const { base, jobs } = await setup();
  const r = await postJson(base, '/api/playlists', { name: 'Game day' });
  assert.equal(r.status, 201);
  const id = (await r.json() as { playlist: { id: string } }).playlist.id;
  const up = await fetch(`${base}/api/videos`, { method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-Filename': 'a.mp4', 'X-Playlist': id }, body: new Uint8Array(MP4_HEAD) });
  assert.equal(up.status, 201);
  assert.equal((await postJson(base, '/api/videos', { url: 'https://youtu.be/abc', playlist: id })).status, 201);
  await jobs.idle();
  assert.equal((await listOf(base, id)).videos.length, 2);
  assert.equal((await listOf(base)).videos.length, 0);
  assert.equal((await fetch(`${base}/api/videos`, { method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-Playlist': 'pffffffff' }, body: new Uint8Array(MP4_HEAD) })).status, 404);
  assert.equal((await postJson(base, '/api/playlists', { name: 'game DAY' })).status, 400);
});

test('rename a playlist', async () => {
  const { base } = await setup();
  const id = await newPlaylist(base, 'Game day');
  assert.equal((await postJson(base, `/api/playlists/${id}`, { name: 'Sundays' }, 'PATCH')).status, 200);
  assert.equal((await listOf(base)).playlists[1]!.name, 'Sundays');
  assert.equal((await postJson(base, '/api/playlists/main', { name: 'sundays' }, 'PATCH')).status, 400);
});

test('deleting a playlist while one of its videos converts cancels the job and removes everything; Main stays', async () => {
  const { base, store, jobs, fake, tmp } = await setup();
  const id = await newPlaylist(base, 'Game day');
  fake.holdNext();
  const up = await fetch(`${base}/api/videos`, { method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-Filename': 'a.mp4', 'X-Playlist': id }, body: new Uint8Array(MP4_HEAD) });
  const { video } = await up.json() as { video: VideoInfo };
  assert.equal((await fetch(`${base}/api/playlists/${id}`, { method: 'DELETE' })).status, 200);
  fake.release();
  await jobs.idle();
  assert.equal(store.getVideo(video.id), null);
  assert.deepEqual((await listOf(base)).playlists.map((p) => p.id), ['main']);
  assert.deepEqual(ls(path.join(tmp, 'sources')), []);
  assert.deepEqual(ls(path.join(tmp, 'media/videos')), []);
  assert.deepEqual(ls(path.join(tmp, 'tmp')), []);
  assert.equal((await fetch(`${base}/api/playlists/main`, { method: 'DELETE' })).status, 400);
});

test('move a video to another playlist', async () => {
  const { base, jobs } = await setup();
  const id = await newPlaylist(base, 'Game day');
  const { video } = await (await upload(base, MP4_HEAD)).json() as { video: VideoInfo };
  await jobs.idle();
  assert.equal((await postJson(base, `/api/videos/${video.id}/move`, { playlistId: id })).status, 200);
  assert.deepEqual((await listOf(base, id)).videos.map((v) => v.id), [video.id]);
  assert.equal((await postJson(base, `/api/videos/${video.id}/move`, { playlistId: 'pffffffff' })).status, 404);
});

test('play now needs a Video slide for that video\'s playlist and names it otherwise', async () => {
  const { base, store, jobs } = await setup();
  const id = await newPlaylist(base, 'Game day');
  const up = await fetch(`${base}/api/videos`, { method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-Filename': 'a.mp4', 'X-Playlist': id }, body: new Uint8Array(MP4_HEAD) });
  const { video } = await up.json() as { video: VideoInfo };
  await jobs.idle();
  const c = store.getConfig();
  store.setSlides([...c.slides, { id: 'video-1', type: 'video', enabled: true, durationSec: 30, settings: {} }], c.slidesVersion);
  const r = await postJson(base, '/api/commands', { name: 'playVideo', videoId: video.id });
  assert.equal(r.status, 409);
  assert.match((await r.json() as { error: string }).error, /Add a Video slide for Game day first/);
  const c2 = store.getConfig();
  store.setSlides([...c2.slides, { id: 'video-2', type: 'video', enabled: true, durationSec: 30, settings: { playlist: id } }], c2.slidesVersion);
  assert.equal((await postJson(base, '/api/commands', { name: 'playVideo', videoId: video.id })).status, 200);
});

test('a slide whose playlist was deleted counts as Main for play now', async () => {
  const { base, store, jobs } = await setup();
  const gone = await newPlaylist(base, 'Old');
  const { video } = await (await upload(base, MP4_HEAD)).json() as { video: VideoInfo };
  await jobs.idle();
  const c = store.getConfig();
  store.setSlides([...c.slides, { id: 'video-1', type: 'video', enabled: true, durationSec: 30, settings: { playlist: gone } }], c.slidesVersion);
  await fetch(`${base}/api/playlists/${gone}`, { method: 'DELETE' });
  assert.equal((await postJson(base, '/api/commands', { name: 'playVideo', videoId: video.id })).status, 200);
});

// ---- YouTube playlist import

const ytId = (n: number) => `v${String(n).padStart(10, '0')}`;
const listingOf = (ids: string[], title = 'Road trip'): PlaylistListing =>
  ({ title, unavailable: 0, entries: ids.map((id, i) => ({ id, title: `Song ${i + 1}`, durationSec: 60 })) });
const preview = (base: string, url: string, playlist = 'main') => postJson(base, '/api/youtube-playlists/preview', { url, playlist });
const importPl = (base: string, body: unknown) => postJson(base, '/api/youtube-playlists/import', body);

test('playlist preview lists entries, marks ones already here, and builds nothing from the pasted text', async () => {
  const asked: string[] = [];
  const { base, jobs } = await setup({ listYoutubePlaylist: async (id) => { asked.push(id); return listingOf(['aaaaaaaaaaa', 'bbbbbbbbbbb']); } });
  jobs.addYoutube('https://youtu.be/aaaaaaaaaaa', 'main');
  await jobs.idle();
  const r = await preview(base, 'https://www.youtube.com/watch?v=bbbbbbbbbbb&list=PLx1');
  assert.equal(r.status, 200);
  const p = await r.json() as YtPlaylistPreview;
  assert.deepEqual(asked, ['PLx1']);
  assert.equal(p.listId, 'PLx1');
  assert.equal(p.title, 'Road trip');
  assert.equal(p.videoId, 'bbbbbbbbbbb');
  assert.equal(p.truncated, false);
  assert.deepEqual(p.entries.map((e) => [e.id, e.here]), [['aaaaaaaaaaa', true], ['bbbbbbbbbbb', false]]);
});

test('preview keeps the first 100 and says truncated; duplicate entries appear once', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => ytId(i));
  const { base } = await setup({ listYoutubePlaylist: async () => listingOf([ids[0]!, ...ids, ids[0]!]) });
  const p = await (await preview(base, 'https://www.youtube.com/playlist?list=PLx1')).json() as YtPlaylistPreview;
  assert.equal(p.entries.length, 100);
  assert.equal(p.truncated, true);
  assert.equal(new Set(p.entries.map((e) => e.id)).size, 100);
  assert.deepEqual(p.entries.slice(0, 2).map((e) => e.id), [ids[0], ids[1]]);
});

test('a second paste of a long playlist offers the next 100 not yet here (and still the first 100 for a new playlist)', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => ytId(i));
  const { base, store } = await setup({ listYoutubePlaylist: async () => listingOf(ids) });
  for (const id of ids.slice(0, 100)) store.addVideo({ title: id, source: 'youtube', sourceUrl: `https://www.youtube.com/watch?v=${id}`, playlistId: 'main' });
  const p = await (await preview(base, 'https://www.youtube.com/playlist?list=PLx1')).json() as YtPlaylistPreview;
  assert.deepEqual(p.entries.filter((e) => !e.here).map((e) => e.id), ids.slice(100));
  assert.deepEqual(p.entries.slice(0, 100).map((e) => e.id), ids.slice(0, 100));
  assert.equal(p.truncated, false);
});

test('preview: Mix 400,a non-playlist link 400, unknown playlist 404, listing failure 422, nothing playable 422', async () => {
  let listing: () => Promise<PlaylistListing> = async () => listingOf(['aaaaaaaaaaa']);
  const { base } = await setup({ listYoutubePlaylist: () => listing() });
  const mix = await preview(base, 'https://www.youtube.com/playlist?list=RDabc');
  assert.equal(mix.status, 400);
  assert.match((await mix.json() as { error: string }).error, /Mixes can't be added; open the playlist itself/);
  assert.equal((await preview(base, 'https://youtu.be/aaaaaaaaaaa')).status, 400);
  assert.equal((await preview(base, 'https://evil.test/playlist?list=PLx1')).status, 400);
  assert.equal((await preview(base, 'https://www.youtube.com/playlist?list=PLx1', 'pnope0000')).status, 404);
  listing = async () => { throw new VideoError('The playlist does not exist.'); };
  const bad = await preview(base, 'https://www.youtube.com/playlist?list=PLx1');
  assert.equal(bad.status, 422);
  assert.match((await bad.json() as { error: string }).error, /does not exist/);
  listing = async () => ({ title: 'Empty', unavailable: 3, entries: [] });
  const none = await preview(base, 'https://www.youtube.com/playlist?list=PLx1');
  assert.equal(none.status, 422);
  assert.match((await none.json() as { error: string }).error, /no videos that can be added/);
});

test('import into the viewed playlist queues watch links in order with their titles, skipping ones already there', async () => {
  const { base, jobs, store } = await setup();
  jobs.addYoutube('https://youtu.be/bbbbbbbbbbb', 'main', 'Old');
  const r = await importPl(base, { playlist: 'main', videos: [
    { id: 'aaaaaaaaaaa', title: 'One' }, { id: 'bbbbbbbbbbb', title: 'Two' }, { id: 'ccccccccccc', title: 'Three' }, { id: 'aaaaaaaaaaa', title: 'One again' }] });
  assert.equal(r.status, 201);
  const res = await r.json() as YtImportResult;
  assert.deepEqual(res, { playlist: { id: 'main', name: 'Main' }, added: 2, skipped: 2 });
  await jobs.idle();
  const vs = store.listVideos('main');
  assert.deepEqual(vs.map((v) => v.title), ['Old', 'One', 'Three']);
  assert.deepEqual(vs.slice(1).map((v) => v.sourceUrl), ['https://www.youtube.com/watch?v=aaaaaaaaaaa', 'https://www.youtube.com/watch?v=ccccccccccc']);
});

test('import into a new playlist names it after the YouTube playlist, with (2) on a clash', async () => {
  const { base, store } = await setup();
  store.createPlaylist('Road trip');
  const r = await importPl(base, { newPlaylist: 'Road trip', videos: [{ id: 'aaaaaaaaaaa', title: 'One' }] });
  assert.equal(r.status, 201);
  const res = await r.json() as YtImportResult;
  assert.equal(res.playlist.name, 'Road trip (2)');
  assert.equal(res.added, 1);
  assert.deepEqual(store.listVideos(res.playlist.id).map((v) => v.title), ['One']);
});

test('import refuses bad ids, an empty list, more than 100, and both or neither of playlist/newPlaylist', async () => {
  const { base, store } = await setup();
  const one = [{ id: 'aaaaaaaaaaa', title: 'One' }];
  for (const body of [
    { playlist: 'main', videos: [{ id: '-o/tmp/evil', title: 'x' }] },
    { playlist: 'main', videos: [{ id: 'aaaaaaaaaaa&x', title: 'x' }] },
    { playlist: 'main', videos: [] },
    { playlist: 'main', videos: Array.from({ length: 101 }, (_, i) => ({ id: ytId(i), title: 'x' })) },
    { playlist: 'main', newPlaylist: 'Both', videos: one },
    { videos: one },
    { playlist: 'main', videos: 'nope' },
    { playlist: 'main', videos: [{ id: 'aaaaaaaaaaa', title: 5 }] },
  ]) assert.equal((await importPl(base, body)).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal((await importPl(base, { playlist: 'pnope0000', videos: one })).status, 404);
  assert.equal(store.listVideos().length, 0);
  assert.equal(store.listPlaylists().length, 1);
});

test('a playlist import from another site is refused', async () => {
  const { base, store } = await setup();
  const r = await fetch(`${base}/api/youtube-playlists/import`, { method: 'POST', headers: { Origin: 'http://evil.test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ playlist: 'main', videos: [{ id: 'aaaaaaaaaaa', title: 'One' }] }) });
  assert.equal(r.status, 403);
  assert.equal(store.listVideos().length, 0);
});

// --- Plan 4: which slide plays which playlist -----------------------------------------------------
test('the list says which Video slides play which playlist (a missing playlist counts as Main)', async () => {
  const { base, store } = await setup();
  const p1 = store.createPlaylist('Hackers');
  const cfg = store.getConfig();
  store.setSlides([...cfg.slides,
    { id: 'video-1', type: 'video', enabled: true, durationSec: 60, settings: { playlist: p1.id, itemsPerVisit: 2 } },
    { id: 'video-2', type: 'video', enabled: false, durationSec: 30, settings: { playlist: 'gone' } }]);
  const list = await (await fetch(`${base}/api/videos`)).json() as { videoSlides: unknown[] };
  assert.deepEqual(list.videoSlides, [
    { id: 'video-1', enabled: true, playlist: p1.id, itemsPerVisit: 2, durationSec: 60 },
    { id: 'video-2', enabled: false, playlist: 'main', itemsPerVisit: 1, durationSec: 30 },
  ]);
});

test('play-on points a Video slide at a playlist (and turns it on), or adds one', async () => {
  const { base, store } = await setup();
  const p1 = store.createPlaylist('Trailers');
  store.setSlides([...store.getConfig().slides, { id: 'video-1', type: 'video', enabled: false, durationSec: 60, settings: { playlist: 'main', itemsPerVisit: 2 } }]);
  const r = await postJson(base, `/api/playlists/${p1.id}/play-on`, { slideId: 'video-1' });
  assert.equal(r.status, 200);
  const v1 = store.getConfig().slides.find((s) => s.id === 'video-1')!;
  assert.equal(v1.settings.playlist, p1.id);
  assert.equal(v1.settings.itemsPerVisit, 2, 'its other settings stay');
  assert.equal(v1.enabled, true);
  assert.equal((await r.json() as { videoSlides: { id: string; playlist: string }[] }).videoSlides[0]!.playlist, p1.id);
  const add = await postJson(base, '/api/playlists/main/play-on', { slideId: null });
  assert.equal(add.status, 200);
  const v2 = store.getConfig().slides.find((s) => s.id === 'video-2')!;
  assert.deepEqual({ enabled: v2.enabled, type: v2.type, playlist: v2.settings.playlist, durationSec: v2.durationSec }, { enabled: true, type: 'video', playlist: 'main', durationSec: 60 });
  assert.equal(v2.settings.itemsPerVisit, 1, 'the slide type defaults');
});

test('play-on refuses an unknown playlist, an unknown slide, and a slide that is not a Video slide', async () => {
  const { base } = await setup();
  assert.equal((await postJson(base, '/api/playlists/pnope0000/play-on', { slideId: null })).status, 404);
  assert.equal((await postJson(base, '/api/playlists/main/play-on', { slideId: 'nope' })).status, 404);
  assert.equal((await postJson(base, '/api/playlists/main/play-on', { slideId: 'clock-1' })).status, 400);
  assert.equal((await postJson(base, '/api/playlists/main/play-on', { slideId: 5 })).status, 400);
});

// ---- YouTube is opt-in (YOUTUBE=1) ----
const YT_OFF = { error: 'YouTube downloads are off on this server (set YOUTUBE=1)' };
test('with YouTube off, nothing can be downloaded; uploads still work', async () => {
  const { base, store } = await setup({ youtube: false });
  for (const [method, p, body] of [
    ['POST', '/api/videos', { url: 'https://youtu.be/oSeQQlaCZgU' }],
    ['POST', '/api/youtube-playlists/preview', { url: 'https://www.youtube.com/playlist?list=PLx1', playlist: 'main' }],
    ['POST', '/api/youtube-playlists/import', { videos: [{ id: 'oSeQQlaCZgU', title: 'x' }], playlist: 'main' }],
    ['POST', '/api/yt-dlp/update', {}],
    ['PUT', '/api/tmdb', { key: '0123456789abcdef0123456789abcdef' }],
    ['PUT', '/api/playlists/main/trailers', { fromYear: 1986, toYear: 1986, poolSize: 1, swapsPerDay: 0 }],
    ['POST', '/api/playlists/main/trailers/refresh', {}],
  ] as const) {
    const r = await postJson(base, p, body, method);
    assert.deepEqual([r.status, await r.json()], [403, YT_OFF], `${method} ${p}`);
  }
  assert.deepEqual(store.listVideos(), []);
  assert.equal((await upload(base, MP4_HEAD)).status, 201);
  assert.equal((await postJson(base, '/api/playlists/main/trailers', undefined, 'DELETE')).status, 200, 'a feed can still be removed');
});

test('the pages can tell whether YouTube is on', async () => {
  for (const youtube of [true, false]) {
    const { base } = await setup({ youtube });
    assert.equal((await (await fetch(`${base}/api/videos`)).json()).youtube, youtube);
    assert.equal((await (await fetch(`${base}/api/state`)).json()).youtube, youtube);
  }
});

test('with YouTube off, a video queued while it was on fails and says why', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-httpv-'));
  const store = openStore(path.join(tmp, 'r.db'));
  const { id } = store.addVideo({ title: 'x', source: 'youtube', sourceUrl: 'https://youtu.be/oSeQQlaCZgU' });
  const hub = createHub({ store });
  const server = createServer({ config: loadConfig({ DATA_DIR: tmp, PORT: '0', YTDLP_PATH: '/nonexistent/yt-dlp' }), store, hub,
    bundle: { current: () => null, onChange() {}, close() {} }, slideServers: new Map() });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(async () => { hub.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); store.close(); });
  for (let i = 0; i < 100 && store.getVideo(id)!.status !== 'failed'; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual([store.getVideo(id)!.status, store.getVideo(id)!.error], ['failed', YT_OFF.error]);
});
