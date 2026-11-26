import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { BG_FILE_RE, backgroundFileName, ImageError, normalizeImage, sniffImage } from './backgrounds.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const tempDirs = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('rotator-bg-')).sort();
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test('sniffImage recognises JPEG, PNG and WebP by their first bytes', () => {
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'jpeg');
  assert.equal(sniffImage(Buffer.concat([PNG_SIG, Buffer.from('rest')])), 'png');
  assert.equal(sniffImage(Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1')), 'webp');
  assert.equal(sniffImage(Buffer.from('hello')), null);
  assert.equal(sniffImage(Buffer.alloc(0)), null);
  assert.equal(sniffImage(Buffer.from('RIFF\x10\x00\x00\x00AVI LIST', 'latin1')), null);
});

test('backgroundFileName: <theme>-<12 hex>.jpg, stable for the same bytes, different for different bytes', () => {
  const a = backgroundFileName('signal', Buffer.from('one'));
  assert.match(a, BG_FILE_RE);
  assert.ok(a.startsWith('signal-'));
  assert.equal(backgroundFileName('signal', Buffer.from('one')), a);
  assert.notEqual(backgroundFileName('signal', Buffer.from('two')), a);
  assert.doesNotMatch('signal-XYZ.jpg', BG_FILE_RE);
  assert.doesNotMatch('../rotator.db', BG_FILE_RE);
});

test('normalizeImage crops and scales any photo to a 1256x696 JPEG', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const before = tempDirs();
  const png = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=3000x1000', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']).stdout;
  assert.equal(sniffImage(png), 'png');
  const out = await normalizeImage(png);
  assert.equal(sniffImage(out), 'jpeg');
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-'], { input: out });
  assert.equal(probe.stdout.toString().trim(), '1256,696');
  assert.deepEqual(tempDirs(), before);
});

test('normalizeImage rejects a corrupt image with ImageError and cleans up', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const before = tempDirs();
  await assert.rejects(normalizeImage(Buffer.concat([PNG_SIG, Buffer.alloc(4096, 7)])), ImageError);
  assert.deepEqual(tempDirs(), before);
});

test('normalizeImage gives up after its timeout and cleans up', async () => {
  const before = tempDirs();
  const t0 = Date.now();
  // /bin/sleep ignores ffmpeg's arguments' meaning but takes the first numeric one... so give it a fake ffmpeg that hangs.
  const hang = fs.mkdtempSync(os.tmpdir() + '/hang-');
  fs.writeFileSync(hang + '/ffmpeg', '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
  await assert.rejects(normalizeImage(Buffer.concat([PNG_SIG, Buffer.from('x')]), { ffmpegPath: hang + '/ffmpeg', timeoutMs: 200 }), ImageError);
  assert.ok(Date.now() - t0 < 2000, 'took too long');
  assert.deepEqual(tempDirs(), before);
  fs.rmSync(hang, { recursive: true });
});

test('normalizeImage reports a missing ffmpeg as ImageError', async () => {
  await assert.rejects(normalizeImage(Buffer.concat([PNG_SIG, Buffer.from('x')]), { ffmpegPath: '/nonexistent/ffmpeg' }), ImageError);
});
