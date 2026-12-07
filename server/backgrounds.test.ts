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

// A stand-in "ffmpeg" that runs the real one but records its arguments, timing and peak memory.
function recordingFfmpeg(): { path: string; log: () => string; dir: string } {
  const dir = fs.mkdtempSync(os.tmpdir() + '/rec-');
  const log = dir + '/log';
  fs.writeFileSync(dir + '/ffmpeg', `#!/bin/sh
echo "args: $*" >> "${log}"
echo "start: $(date +%s%N 2>/dev/null || date +%s)" >> "${log}"
${isMac ? '/usr/bin/time -l ' : ''}ffmpeg "$@" 2>> "${log}"
code=$?
echo "end: $(date +%s%N 2>/dev/null || date +%s)" >> "${log}"
exit $code
`, { mode: 0o755 });
  return { path: dir + '/ffmpeg', log: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), dir };
}
const isMac = process.platform === 'darwin';

test('normalizeImage: a tiny image with an extreme shape stays small in memory', { skip: (!hasFfmpeg || !isMac) && 'needs ffmpeg and macOS /usr/bin/time' }, async () => {
  const wide = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=16000x10', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']).stdout;
  assert.ok(wide.length < 2000, `fixture is ${wide.length} bytes`);
  const rec = recordingFfmpeg();
  const out = await normalizeImage(wide, { ffmpegPath: rec.path });
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', '-'], { input: out });
  assert.equal(probe.stdout.toString().trim(), '1256,696');
  const rss = Number(/(\d+)\s+maximum resident set size/.exec(rec.log())?.[1]);
  assert.ok(rss > 0 && rss < 300 * 1024 * 1024, `ffmpeg peaked at ${Math.round(rss / 1048576)} MB`);
  fs.rmSync(rec.dir, { recursive: true });
});

test('normalizeImage tells ffmpeg the sniffed format and allows only local files', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const png = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x36', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']).stdout;
  const rec = recordingFfmpeg();
  await normalizeImage(png, { ffmpegPath: rec.path });
  const args = /args: (.*)/.exec(rec.log())![1]!;
  assert.match(args, /-f png_pipe -i /);
  assert.match(args, /-protocol_whitelist file /);
  fs.rmSync(rec.dir, { recursive: true });
});

test('normalizeImage runs one ffmpeg at a time', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const png = spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x36', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']).stdout;
  const dir = fs.mkdtempSync(os.tmpdir() + '/conc-');
  fs.writeFileSync(dir + '/ffmpeg', `#!/bin/sh
mkdir "${dir}/running" 2>/dev/null || echo overlap >> "${dir}/overlaps"
sleep 0.3
rmdir "${dir}/running"
exec ffmpeg "$@"
`, { mode: 0o755 });
  await Promise.all([1, 2, 3].map(() => normalizeImage(png, { ffmpegPath: dir + '/ffmpeg' })));
  assert.equal(fs.existsSync(dir + '/overlaps'), false, 'two ffmpeg runs overlapped');
  fs.rmSync(dir, { recursive: true });
});
