import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openStore, type Store } from './store.ts';
import { createVideoJobs, type JobTools } from './video-jobs.ts';
import { convert, VideoError } from './video-tools.ts';
import { MEDIA_FILE_RE } from '../shared/videos.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const skip = !hasFfmpeg && 'ffmpeg not installed';
let fixtures = '';
const clip = () => path.join(fixtures, 'clip.mp4');

before(() => {
  fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-jobsfx-'));
  if (!hasFfmpeg) return;
  spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', clip()]);
});
after(() => fs.rmSync(fixtures, { recursive: true, force: true }));

function setup(tools: Partial<JobTools> = {}, existing?: { dataDir: string; store: Store }) {
  const dataDir = existing?.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-jobs-'));
  const store = existing?.store ?? openStore(path.join(dataDir, 'rotator.db'));
  let changes = 0;
  const jobs = createVideoJobs({ store, dataDir, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', tools, onConfigChange: () => { changes++; } });
  return { dataDir, store, jobs, changes: () => changes };
}
/** Copy the fixture into the temp dir, like an upload landing. */
function landed(dataDir: string): string {
  const f = path.join(dataDir, 'tmp', `upload-${Math.random().toString(16).slice(2)}`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.copyFileSync(clip(), f);
  return f;
}
const ls = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d) : []);
const fakeDownload = (title = 'From YouTube'): JobTools['download'] => async (_url, outDir) => {
  const file = path.join(outDir, 'dl.mp4');
  fs.copyFileSync(clip(), file);
  return { file, title };
};
/** A convert that waits until the test lets it go (or it's cancelled), then runs the real one. */
function gatedConvert() {
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  let started!: () => void;
  const running = new Promise<void>((r) => { started = r; });
  const fn: JobTools['convert'] = async (input, container, output, o) => {
    started();
    await new Promise<void>((resolve, reject) => {
      if (o.signal?.aborted) return reject(new VideoError('cancelled'));
      o.signal?.addEventListener('abort', () => reject(new VideoError('cancelled')));
      void gate.then(resolve);
    });
    return convert(input, container, output, o);
  };
  return { fn, open, running };
}

test('an upload becomes ready: converted file and poster in media/videos, source kept, config told', { skip }, async () => {
  const { dataDir, store, jobs, changes } = setup();
  const v = jobs.addUpload(landed(dataDir), 'My Clip.mp4', 'mov');
  assert.equal(v.title, 'My Clip');
  await jobs.idle();
  const r = store.getVideo(v.id)!;
  assert.equal(r.status, 'ready', r.error ?? '');
  assert.equal(r.progress, 1);
  assert.match(r.file!, MEDIA_FILE_RE);
  assert.match(r.poster!, MEDIA_FILE_RE);
  assert.ok(r.file!.startsWith(v.id) && r.file!.endsWith('.webm') && r.poster!.endsWith('.jpg'));
  assert.deepEqual(ls(path.join(dataDir, 'media/videos')).sort(), [r.file, r.poster].sort());
  assert.deepEqual(ls(path.join(dataDir, 'sources')), [`${v.id}.mp4`]);
  assert.ok(Math.abs(r.durationSec! - 2) < 0.2);
  assert.ok(r.bytes > 0);
  assert.ok(changes() >= 1);
  assert.equal(store.getConfig().playlists[0]!.items[0]!.id, v.id);
  assert.deepEqual(ls(path.join(dataDir, 'tmp')), []);
  jobs.close();
});

test('a nameless upload is called "Untitled video"', { skip }, async () => {
  const { dataDir, jobs } = setup();
  assert.equal(jobs.addUpload(landed(dataDir), '', 'mov').title, 'Untitled video');
  assert.equal(jobs.addUpload(landed(dataDir), '.mp4', 'mov').title, 'Untitled video');
  await jobs.idle();
  jobs.close();
});

test('a YouTube link downloads, converts, and takes the video title', { skip }, async () => {
  const { store, jobs } = setup({ download: fakeDownload('Me at the zoo') });
  const v = jobs.addYoutube('https://youtu.be/abc');
  assert.equal(v.title, 'https://youtu.be/abc');
  await jobs.idle();
  const r = store.getVideo(v.id)!;
  assert.equal(r.status, 'ready', r.error ?? '');
  assert.equal(r.title, 'Me at the zoo');
  jobs.close();
});

test('addYoutube with a title starts with it and keeps it after download', { skip }, async () => {
  const { store, jobs } = setup({ download: fakeDownload('YT') });
  const v = jobs.addYoutube('https://www.youtube.com/watch?v=aaaaaaaaaaa', 'main', '  One  ');
  assert.equal(v.title, 'One');
  await jobs.idle();
  assert.equal(store.getVideo(v.id)!.status, 'ready', store.getVideo(v.id)!.error ?? '');
  assert.equal(store.getVideo(v.id)!.title, 'One');
  jobs.close();
});

test('addYoutube: a blank title falls back to the link; a long one is cut to 120', async () => {
  const { jobs } = setup({ download: async () => { throw new VideoError('Video unavailable'); } });
  assert.equal(jobs.addYoutube('https://youtu.be/aaaaaaaaaaa', 'main', '   ').title, 'https://youtu.be/aaaaaaaaaaa');
  assert.equal(jobs.addYoutube('https://youtu.be/bbbbbbbbbbb', 'main', 'x'.repeat(200)).title, 'x'.repeat(120));
  await jobs.idle();
  jobs.close();
});

test('a failed download shows its reason', async () => {
  const { store, jobs } = setup({ download: async () => { throw new VideoError('Video unavailable'); } });
  const v = jobs.addYoutube('https://youtu.be/abc');
  await jobs.idle();
  assert.equal(store.getVideo(v.id)!.status, 'failed');
  assert.equal(store.getVideo(v.id)!.error, 'Video unavailable');
  jobs.close();
});

test('a download that is not a video fails clearly', async () => {
  const { store, jobs } = setup({
    download: async (_u, outDir) => { const f = path.join(outDir, 'dl.html'); fs.writeFileSync(f, '<html>'); return { file: f, title: 't' }; },
  });
  const v = jobs.addYoutube('https://youtu.be/abc');
  await jobs.idle();
  assert.equal(store.getVideo(v.id)!.status, 'failed');
  assert.match(store.getVideo(v.id)!.error!, /video/i);
  jobs.close();
});

test('one job at a time: the second waits queued while the first converts', { skip }, async () => {
  const g = gatedConvert();
  const { dataDir, store, jobs } = setup({ convert: g.fn });
  const a = jobs.addUpload(landed(dataDir), 'a.mp4', 'mov');
  const b = jobs.addUpload(landed(dataDir), 'b.mp4', 'mov');
  await g.running;
  assert.equal(store.getVideo(a.id)!.status, 'converting');
  assert.equal(store.getVideo(b.id)!.status, 'queued');
  assert.deepEqual(jobs.active(), { id: a.id, status: 'converting', progress: 0 });
  g.open();
  await jobs.idle();
  assert.equal(store.getVideo(a.id)!.status, 'ready');
  assert.equal(store.getVideo(b.id)!.status, 'ready');
  assert.equal(jobs.active(), null);
  jobs.close();
});

test('cancel while converting: failed "cancelled", tmp emptied; retry then converts it', { skip }, async () => {
  const g = gatedConvert();
  const { dataDir, store, jobs } = setup({ convert: g.fn });
  const v = jobs.addUpload(landed(dataDir), 'a.mp4', 'mov');
  await g.running;
  jobs.cancel(v.id);
  await jobs.idle();
  assert.equal(store.getVideo(v.id)!.status, 'failed');
  assert.equal(store.getVideo(v.id)!.error, 'cancelled');
  assert.deepEqual(ls(path.join(dataDir, 'tmp')), []);
  g.open();
  jobs.retry(v.id);
  assert.equal(store.getVideo(v.id)!.status !== 'failed', true);
  await jobs.idle();
  assert.equal(store.getVideo(v.id)!.status, 'ready');
  jobs.close();
});

test('cancel a queued job: it never runs', { skip }, async () => {
  const g = gatedConvert();
  let calls = 0;
  const { dataDir, store, jobs } = setup({ convert: async (...a) => { calls++; return g.fn(...a); } });
  const a = jobs.addUpload(landed(dataDir), 'a.mp4', 'mov');
  const b = jobs.addUpload(landed(dataDir), 'b.mp4', 'mov');
  await g.running;
  jobs.cancel(b.id);
  assert.equal(store.getVideo(b.id)!.status, 'failed');
  assert.equal(store.getVideo(b.id)!.error, 'cancelled');
  g.open();
  await jobs.idle();
  assert.equal(calls, 1);
  assert.equal(store.getVideo(a.id)!.status, 'ready');
  jobs.close();
});

test('re-convert keeps the old file playable until the new one is ready, then deletes the old one', { skip }, async () => {
  const { dataDir, store, jobs } = setup();
  const v = jobs.addUpload(landed(dataDir), 'a.mp4', 'mov');
  await jobs.idle();
  const old = store.getVideo(v.id)!;
  const g = gatedConvert();
  const j2 = createVideoJobs({ store, dataDir, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', tools: { convert: g.fn }, onConfigChange() {} });
  jobs.close();
  store.patchVideo(v.id, { fit: 'fill' });
  j2.reconvert(v.id);
  await g.running;
  assert.equal(store.getConfig().playlists[0]!.items[0]!.file, old.file);
  g.open();
  await j2.idle();
  const now = store.getVideo(v.id)!;
  assert.equal(now.status, 'ready');
  assert.notEqual(now.file, old.file);   // same source, new framing -> different bytes -> new name
  assert.deepEqual(ls(path.join(dataDir, 'media/videos')).sort(), [now.file, now.poster].sort());
  j2.close();
});

test('a failed re-convert keeps the old file playable', { skip }, async () => {
  const { dataDir, store, jobs } = setup();
  const v = jobs.addUpload(landed(dataDir), 'a.mp4', 'mov');
  await jobs.idle();
  const old = store.getVideo(v.id)!;
  jobs.close();
  const j2 = createVideoJobs({ store, dataDir, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe',
    tools: { convert: async () => { throw new VideoError('boom'); } }, onConfigChange() {} });
  j2.reconvert(v.id);
  await j2.idle();
  assert.equal(store.getVideo(v.id)!.status, 'failed');
  assert.equal(store.getConfig().playlists[0]!.items[0]!.file, old.file);
  assert.ok(fs.existsSync(path.join(dataDir, 'media/videos', old.file!)));
  j2.close();
});

test('remove during convert: row gone, nothing left on disk', { skip }, async () => {
  const g = gatedConvert();
  const { dataDir, store, jobs, changes } = setup({ convert: g.fn });
  const v = jobs.addUpload(landed(dataDir), 'a.mp4', 'mov');
  await g.running;
  const before = changes();
  jobs.remove(v.id);
  g.open();
  await jobs.idle();
  assert.equal(store.getVideo(v.id), null);
  assert.deepEqual(ls(path.join(dataDir, 'media/videos')), []);
  assert.deepEqual(ls(path.join(dataDir, 'sources')), []);
  assert.deepEqual(ls(path.join(dataDir, 'tmp')), []);
  assert.ok(changes() > before);
  jobs.close();
});

test('remove a ready video deletes its files', { skip }, async () => {
  const { dataDir, store, jobs } = setup();
  const v = jobs.addUpload(landed(dataDir), 'a.mp4', 'mov');
  await jobs.idle();
  jobs.remove(v.id);
  assert.equal(store.getVideo(v.id), null);
  assert.deepEqual(ls(path.join(dataDir, 'media/videos')), []);
  assert.deepEqual(ls(path.join(dataDir, 'sources')), []);
  assert.deepEqual(store.getConfig().playlists[0]!.items, []);
  jobs.close();
});

test('a server restart mid-job: that video is failed "interrupted", queued ones run, tmp is emptied', { skip }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-jobs-'));
  const store = openStore(path.join(dataDir, 'rotator.db'));
  // State as a crashed server left it.
  const a = store.addVideo({ title: 'a', source: 'upload', sourceUrl: null });
  const b = store.addVideo({ title: 'b', source: 'upload', sourceUrl: null });
  for (const v of [a, b]) { fs.mkdirSync(path.join(dataDir, 'sources'), { recursive: true }); fs.copyFileSync(clip(), path.join(dataDir, 'sources', `${v.id}.mp4`)); }
  store.setVideoJob(a.id, { status: 'converting', progress: 0.4 });
  fs.mkdirSync(path.join(dataDir, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'tmp', `${a.id}.webm`), 'partial');
  const { jobs } = setup({}, { dataDir, store });
  assert.equal(store.getVideo(a.id)!.status, 'failed');
  assert.equal(store.getVideo(a.id)!.error, 'interrupted by a server restart');
  await jobs.idle();
  assert.equal(store.getVideo(b.id)!.status, 'ready');
  assert.deepEqual(ls(path.join(dataDir, 'tmp')), []);
  jobs.retry(a.id);
  await jobs.idle();
  assert.equal(store.getVideo(a.id)!.status, 'ready');
  jobs.close();
});

test('retry of a YouTube video whose download failed downloads again', { skip }, async () => {
  let tries = 0;
  const { store, jobs } = setup({
    download: async (u, outDir, o) => { if (++tries === 1) throw new VideoError('network'); return fakeDownload()(u, outDir, o); },
  });
  const v = jobs.addYoutube('https://youtu.be/abc');
  await jobs.idle();
  assert.equal(store.getVideo(v.id)!.status, 'failed');
  jobs.retry(v.id);
  await jobs.idle();
  assert.equal(store.getVideo(v.id)!.status, 'ready');
  assert.equal(tries, 2);
  jobs.close();
});
