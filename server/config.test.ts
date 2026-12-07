import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadConfig } from './config.ts';

test('defaults', () => {
  const c = loadConfig({});
  assert.equal(c.port, 8787);
  assert.equal(c.host, '0.0.0.0');
  assert.ok(path.isAbsolute(c.dataDir) && c.dataDir.endsWith('/data'));
  assert.equal(c.libraryDir, null);
  assert.ok(c.displayBundlePath.endsWith('dist/display/display.js'));
  assert.ok(c.widgetPackagePath.endsWith('dist/widget/lcd-rotator.icuewidget'));
});

test('env overrides', () => {
  const c = loadConfig({ PORT: '9000', DATA_DIR: '/tmp/x', LIBRARY_DIR: '/lib' });
  assert.deepEqual([c.port, c.dataDir, c.libraryDir], [9000, '/tmp/x', '/lib']);
});

test('rejects bad port', () => assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/));

test('video tool paths: env overrides, else found on PATH; yt-dlp null means "decide at use"', () => {
  const d = loadConfig({});
  assert.equal(d.ffmpegPath, 'ffmpeg');
  assert.equal(d.ffprobePath, 'ffprobe');
  assert.equal(d.ytdlpPath, null);
  const c = loadConfig({ FFMPEG_PATH: '/x/ffmpeg', FFPROBE_PATH: '/x/ffprobe', YTDLP_PATH: '/x/yt-dlp' });
  assert.deepEqual([c.ffmpegPath, c.ffprobePath, c.ytdlpPath], ['/x/ffmpeg', '/x/ffprobe', '/x/yt-dlp']);
});

test('access: no extra hosts and no "null" origin unless asked for', () => {
  assert.deepEqual([loadConfig({}).allowedHosts, loadConfig({}).allowNullOrigin], [[], false]);
  const c = loadConfig({ ALLOWED_HOSTS: ' lcd.Example.com, ,b.test', ALLOW_NULL_ORIGIN: '1' });
  assert.deepEqual([c.allowedHosts, c.allowNullOrigin], [['lcd.example.com', 'b.test'], true]);
});

test('YouTube downloads are off unless YOUTUBE=1', () => {
  assert.equal(loadConfig({}).youtube, false);
  assert.equal(loadConfig({ YOUTUBE: '0' }).youtube, false);
  assert.equal(loadConfig({ YOUTUBE: '1' }).youtube, true);
});
