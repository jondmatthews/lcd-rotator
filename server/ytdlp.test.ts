import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { downloadVideo, isYoutubeUrl, listPlaylist,resolveYtdlp, updateYtdlp, ytdlpAsset, ytdlpVersion } from './ytdlp.ts';
import { VideoError } from './video-tools.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-ytdlp-'));

/** A stand-in yt-dlp: a Node script that records its argv and behaves like the real one's output. */
function fake(dir: string, body: string): string {
  const bin = path.join(dir, 'fake-yt-dlp');
  fs.writeFileSync(bin, `#!${process.execPath}\nconst fs = require('node:fs'); const path = require('node:path');\n`
    + `const argv = process.argv.slice(2); fs.writeFileSync(${JSON.stringify(path.join(dir, 'argv.json'))}, JSON.stringify(argv));\n${body}\n`, { mode: 0o755 });
  return bin;
}
const HAPPY = `
if (argv[0] === '--version') { console.log('2026.11.01'); process.exit(0); }
const out = argv[argv.indexOf('-o') + 1].replace('%(ext)s', 'mp4');
console.log('title:Clip');
console.log('pct  40.0%');
console.log('pct  20.0%');   // a later, smaller figure (another stream) is ignored
console.log('pct 100.0%');
fs.writeFileSync(out, 'video');
console.log('file:' + out);
`;

test('isYoutubeUrl accepts YouTube https links only', () => {
  for (const ok of ['https://www.youtube.com/watch?v=x', 'https://youtube.com/watch?v=x', 'https://m.youtube.com/watch?v=x',
    'https://music.youtube.com/watch?v=x', 'https://youtu.be/x', 'https://www.youtube.com/shorts/x']) assert.ok(isYoutubeUrl(ok), ok);
  for (const bad of ['http://youtube.com/watch?v=x', 'https://youtube.com.evil.test/x', 'https://evil.test/?u=youtube.com',
    '-o/tmp/x', 'file:///etc/passwd', 'https://user@evil.test@youtube.com/x', 'https://youtu.be:8080/x', '', 'not a url']) assert.ok(!isYoutubeUrl(bad), bad);
});

test('downloadVideo returns the file and title, reports progress, and passes safe arguments', async () => {
  const dir = tmp();
  const bin = fake(dir, HAPPY);
  const seen: number[] = [];
  const r = await downloadVideo('https://youtu.be/abc', dir, { bin, onProgress: (f) => seen.push(f) });
  assert.deepEqual(r, { file: path.join(dir, 'dl.mp4'), title: 'Clip' });
  assert.deepEqual(seen, [0.4, 1]);
  const argv = JSON.parse(fs.readFileSync(path.join(dir, 'argv.json'), 'utf8')) as string[];
  assert.ok(argv.includes('--ignore-config'));
  assert.ok(argv.includes('--no-playlist'));
  assert.equal(argv.at(-1), 'https://youtu.be/abc');
  assert.equal(argv.at(-2), '--');
  assert.ok(argv.includes('bv*[height<=1080]/b[height<=1080]/bv*/b'));
});

test('downloadVideo refuses a non-YouTube link without running anything', async () => {
  const dir = tmp();
  const bin = fake(dir, HAPPY);
  await assert.rejects(downloadVideo('https://evil.test/x', dir, { bin }), VideoError);
  assert.equal(fs.existsSync(path.join(dir, 'argv.json')), false);
});

test('downloadVideo: a yt-dlp error is a VideoError with its message', async () => {
  const dir = tmp();
  const bin = fake(dir, `console.error('ERROR: [youtube] abc: Video unavailable'); process.exit(1);`);
  await assert.rejects(downloadVideo('https://youtu.be/abc', dir, { bin }),
    (e: unknown) => e instanceof VideoError && /Video unavailable/.test(e.message));
});

test('downloadVideo: success without a file line is an error', async () => {
  const dir = tmp();
  const bin = fake(dir, `console.log('title:Clip');`);
  await assert.rejects(downloadVideo('https://youtu.be/abc', dir, { bin }), VideoError);
});

test('downloadVideo: abort rejects "cancelled"', async () => {
  const dir = tmp();
  const bin = fake(dir, `setTimeout(() => {}, 30000);`);
  const ac = new AbortController();
  const run = downloadVideo('https://youtu.be/abc', dir, { bin, signal: ac.signal });
  setTimeout(() => ac.abort(), 200);
  await assert.rejects(run, (e: unknown) => e instanceof VideoError && e.message === 'cancelled');
});

test('ytdlpVersion: the version line, or null when it cannot run', async () => {
  const dir = tmp();
  assert.equal(await ytdlpVersion(fake(dir, HAPPY)), '2026.11.01');
  assert.equal(await ytdlpVersion('/nonexistent/yt-dlp'), null);
});

test('resolveYtdlp: env path, else the managed copy, else PATH', () => {
  const dir = tmp();
  assert.equal(resolveYtdlp(dir, '/x/yt-dlp'), '/x/yt-dlp');
  assert.equal(resolveYtdlp(dir, null), 'yt-dlp');
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'yt-dlp'), '');
  assert.equal(resolveYtdlp(dir, null), path.join(dir, 'bin', 'yt-dlp'));
});

test('ytdlpAsset per platform', () => {
  assert.equal(ytdlpAsset('darwin', 'arm64'), 'yt-dlp_macos');
  assert.equal(ytdlpAsset('darwin', 'x64'), 'yt-dlp_macos');
  assert.equal(ytdlpAsset('linux', 'x64'), 'yt-dlp_linux');
  assert.equal(ytdlpAsset('linux', 'arm64'), 'yt-dlp_linux_aarch64');
  assert.equal(ytdlpAsset('win32', 'x64'), null);
});

const fakeFetch = (body: string, status = 200) => (async (url: string | URL | Request) => {
  fakeFetch.lastUrl = String(url);
  return new Response(body, { status });
}) as typeof fetch;
fakeFetch.lastUrl = '';

test('updateYtdlp installs a verified copy into DATA_DIR/bin', async () => {
  const dir = tmp();
  const v = await updateYtdlp(dir, { fetchImpl: fakeFetch('#!/bin/sh\necho hi\n'), platform: 'darwin', arch: 'arm64', verify: async () => '2026.11.20' });
  assert.equal(v, '2026.11.20');
  assert.equal(fakeFetch.lastUrl, 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos');
  const bin = path.join(dir, 'bin', 'yt-dlp');
  assert.equal(fs.statSync(bin).mode & 0o777, 0o755);
  assert.equal(fs.readFileSync(bin, 'utf8'), '#!/bin/sh\necho hi\n');
});

test('updateYtdlp keeps the old copy when the new one fails to verify, and leaves no temp file', async () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin', 'yt-dlp'), 'old', { mode: 0o755 });
  await assert.rejects(updateYtdlp(dir, { fetchImpl: fakeFetch('broken'), platform: 'linux', arch: 'x64', verify: async () => null }), VideoError);
  assert.equal(fs.readFileSync(path.join(dir, 'bin', 'yt-dlp'), 'utf8'), 'old');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'bin')), ['yt-dlp']);
});

test('updateYtdlp: an HTTP error or an unsupported platform is a VideoError', async () => {
  const dir = tmp();
  await assert.rejects(updateYtdlp(dir, { fetchImpl: fakeFetch('nope', 404), platform: 'darwin', arch: 'arm64', verify: async () => 'x' }), VideoError);
  await assert.rejects(updateYtdlp(dir, { fetchImpl: fakeFetch('x'), platform: 'win32', arch: 'x64', verify: async () => 'x' }), VideoError);
  assert.equal(fs.existsSync(path.join(dir, 'bin', 'yt-dlp.tmp')), false);
});

// --- Plan 3 review fixes -------------------------------------------------------------------------------
test('isYoutubeUrl refuses a backslash trick that other URL parsers read as another host', () => {
  assert.ok(!isYoutubeUrl('https://youtube.com\\@127.0.0.1:9555/watch?v=x'));
  assert.ok(!isYoutubeUrl('https://www.youtube.com\\watch?v=x'));
});
test('isYoutubeUrl refuses playlist, channel and user pages (one video per link)', () => {
  for (const bad of ['https://www.youtube.com/playlist?list=PL1', 'https://www.youtube.com/@somebody', 'https://www.youtube.com/@somebody/videos',
    'https://www.youtube.com/channel/UC123', 'https://www.youtube.com/c/name', 'https://www.youtube.com/user/name']) assert.ok(!isYoutubeUrl(bad), bad);
  assert.ok(isYoutubeUrl('https://www.youtube.com/watch?v=x&list=PL1'), 'a video opened from a playlist is still one video');
});
test('downloadVideo passes the normalised link and limits yt-dlp to one non-live YouTube video', async () => {
  const dir = tmp();
  const bin = fake(dir, HAPPY);
  await downloadVideo('https://YouTu.be/abc', dir, { bin });
  const argv = JSON.parse(fs.readFileSync(path.join(dir, 'argv.json'), 'utf8')) as string[];
  assert.equal(argv.at(-1), 'https://youtu.be/abc');
  const after = (flag: string) => argv[argv.indexOf(flag) + 1];
  assert.equal(after('--use-extractors'), 'default,-generic');
  assert.equal(after('--playlist-items'), '1');
  assert.equal(after('--match-filters'), '!is_live & live_status!=is_upcoming');
  assert.equal(after('--js-runtimes'), 'node');   // YouTube's JS challenge: use the Node that's already here
});
test('a live stream is refused with a clear message', async () => {
  const dir = tmp();
  const bin = fake(dir, `console.log('[download] abc: does not pass filter (!is_live & live_status!=is_upcoming), skipping ..');`);
  await assert.rejects(downloadVideo('https://youtu.be/abc', dir, { bin }),
    (e: unknown) => e instanceof VideoError && /live streams can't be added/i.test(e.message));
});

const listing = (o: unknown) => `console.log(${JSON.stringify(JSON.stringify(o))});`;
const e = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ _type: 'url', ie_key: 'Youtube', id, title, duration: 61, ...extra });

test('listPlaylist returns the title and playable entries in order, with safe arguments', async () => {
  const dir = tmp();
  const bin = fake(dir, listing({ _type: 'playlist', id: 'PLx1', title: 'Road trip', entries: [e('aaaaaaaaaaa', 'One'), e('bbbbbbbbbbb', 'Two', { duration: 7.5 })] }));
  const r = await listPlaylist('PLx1', { bin });
  assert.deepEqual(r, { title: 'Road trip', unavailable: 0, entries: [
    { id: 'aaaaaaaaaaa', title: 'One', durationSec: 61 }, { id: 'bbbbbbbbbbb', title: 'Two', durationSec: 7.5 }] });
  const argv = JSON.parse(fs.readFileSync(path.join(dir, 'argv.json'), 'utf8')) as string[];
  for (const a of ['--ignore-config', '--flat-playlist', '-J']) assert.ok(argv.includes(a), a);
  assert.equal(argv[argv.indexOf('--playlist-items') + 1], '1:500');
  assert.equal(argv.at(-2), '--');
  assert.equal(argv.at(-1), 'https://www.youtube.com/playlist?list=PLx1');
});

test('listPlaylist counts private, deleted, live and upcoming entries as unavailable', async () => {
  const dir = tmp();
  const bin = fake(dir, listing({ title: 'Mixed', entries: [
    e('aaaaaaaaaaa', 'Good'), e('ccccccccccc', '[Private video]', { duration: null }), e('ddddddddddd', '[Deleted video]', { duration: null }),
    e('eeeeeeeeeee', 'Live now', { live_status: 'is_live' }), e('fffffffffff', 'Soon', { live_status: 'is_upcoming' }),
    e('ggggggggggg', 'Members', { availability: 'needs_auth' }), e('bad', 'Odd id'), e('hhhhhhhhhhh', 'Unlisted', { availability: 'unlisted' }),
    null,
  ] }));
  const r = await listPlaylist('PLx1', { bin });
  assert.deepEqual(r.entries.map((x) => x.id), ['aaaaaaaaaaa', 'hhhhhhhhhhh']);
  assert.equal(r.unavailable, 7);
});

test('listPlaylist: a missing duration is null; a missing title becomes ""', async () => {
  const dir = tmp();
  const bin = fake(dir, listing({ entries: [{ id: 'aaaaaaaaaaa' }] }));
  assert.deepEqual(await listPlaylist('PLx1', { bin }), { title: '', unavailable: 0, entries: [{ id: 'aaaaaaaaaaa', title: '', durationSec: null }] });
});

test('listPlaylist refuses a bad list id without running anything', async () => {
  const dir = tmp();
  const bin = fake(dir, listing({ entries: [] }));
  await assert.rejects(listPlaylist('bad id', { bin }), VideoError);
  await assert.rejects(listPlaylist('a', { bin }), VideoError);
  assert.equal(fs.existsSync(path.join(dir, 'argv.json')), false);
});

test('listPlaylist: a yt-dlp error is a VideoError with its message', async () => {
  const dir = tmp();
  const bin = fake(dir, `console.error('ERROR: [youtube:tab] PLx1: The playlist does not exist.'); process.exit(1);`);
  await assert.rejects(listPlaylist('PLx1', { bin }), (err: unknown) => err instanceof VideoError && /does not exist/.test(err.message));
});

test("listPlaylist: output that isn't JSON is a VideoError", async () => {
  const dir = tmp();
  const bin = fake(dir, `console.log('hello');`);
  await assert.rejects(listPlaylist('PLx1', { bin }), VideoError);
});

test('listPlaylist: a hang past the timeout is "reading the playlist took too long"', async () => {
  const dir = tmp();
  const bin = fake(dir, `setTimeout(() => {}, 30000);`);
  await assert.rejects(listPlaylist('PLx1', { bin, timeoutMs: 200 }),
    (err: unknown) => err instanceof VideoError && err.message === 'reading the playlist took too long');
});
