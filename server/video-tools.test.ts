import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { convert, framing, makePoster, probe, runTool, sniffVideo, VideoError, type ProbeInfo } from './video-tools.ts';

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const skip = !hasFfmpeg && 'ffmpeg/ffprobe not installed';
const tools = { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' };
let dir = '';
const fx = (name: string) => path.join(dir, name);
const ff = (...args: string[]) => {
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);
  if (r.status !== 0) throw new Error(`fixture failed: ${r.stderr}`);
};

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-vt-'));
  if (!hasFfmpeg) return;
  const h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=60', '-t', '3', ...h264, fx('land60.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30', '-t', '3', ...h264, fx('portrait.mp4'));
  ff('-display_rotation:v:0', '90', '-i', fx('land60.mp4'), '-c', 'copy', fx('rotated.mp4'));   // a phone clip filmed upright
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1440x1080:rate=30', '-t', '2', ...h264, fx('four3.mp4'));
  ff('-f', 'lavfi', '-i', 'sine', '-t', '1', '-c:a', 'aac', fx('audio.m4a'));
  ff('-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30', '-t', '1', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', fx('small.webm'));
  // An iPhone-style HDR clip: 10-bit HEVC, BT.2020 primaries, HLG transfer.
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30', '-t', '2', '-vf', 'format=yuv420p10le', '-c:v', 'libx265', '-preset', 'ultrafast',
    '-x265-params', 'colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc:log-level=error',
    '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc', '-tag:v', 'hvc1', fx('hlg.mp4'));
});
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const head = (f: string) => { const fd = fs.openSync(f, 'r'); const b = Buffer.alloc(16); fs.readSync(fd, b, 0, 16, 0); fs.closeSync(fd); return b; };

test('sniffVideo recognises containers by their first bytes', { skip }, () => {
  assert.equal(sniffVideo(head(fx('land60.mp4'))), 'mov');
  assert.equal(sniffVideo(head(fx('small.webm'))), 'matroska');
  assert.equal(sniffVideo(Buffer.from('RIFF\0\0\0\0AVI LIST')), 'avi');
  assert.equal(sniffVideo(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), null);
  assert.equal(sniffVideo(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), null);
  assert.equal(sniffVideo(Buffer.alloc(3)), null);
});
test('sniffVideo recognises MPEG-TS by sync bytes 188 apart', () => {
  const ts = Buffer.alloc(200);
  ts[0] = 0x47; ts[188] = 0x47;
  assert.equal(sniffVideo(ts), 'mpegts');
});

test('probe reports display size: a rotated phone clip is portrait', { skip }, async () => {
  const land = await probe(fx('land60.mp4'), { ...tools, container: 'mov' });
  assert.deepEqual([land.width, land.height, Math.round(land.fps)], [1920, 1080, 60]);
  assert.ok(Math.abs(land.durationSec - 3) < 0.2);
  assert.equal(land.codec, 'h264');
  const rot = await probe(fx('rotated.mp4'), { ...tools, container: 'mov' });
  assert.deepEqual([rot.width, rot.height], [1080, 1920]);
});
test('probe rejects a file with no video stream', { skip }, async () => {
  await assert.rejects(probe(fx('audio.m4a'), { ...tools, container: 'mov' }), (e: unknown) => e instanceof VideoError && /no video/i.test(e.message));
});

const p = (width: number, height: number): ProbeInfo => ({ width, height, durationSec: 10, fps: 30, codec: 'h264' });
test('framing: near 16:9 fills; other shapes show the whole video; fill always crops', () => {
  assert.equal(framing(p(1920, 1080), 'whole'), 'cover');
  assert.equal(framing(p(1280, 768), 'whole'), 'cover');      // 6.7% off 16:9
  assert.equal(framing(p(1080, 1920), 'whole'), 'blurfill');
  assert.equal(framing(p(1440, 1080), 'whole'), 'blurfill');  // 4:3 is 25% off
  assert.equal(framing(p(1080, 1920), 'fill'), 'cover');
  assert.equal(framing(p(1440, 1080), 'fill'), 'cover');
});

const outProbe = (f: string) => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', f]);
  return JSON.parse(String(r.stdout)).streams as { codec_type: string; codec_name: string; width?: number; height?: number; avg_frame_rate?: string }[];
};

test('convert makes a 1280x720 VP9 WebM, no audio, at most 30 fps, with rising progress', { skip }, async () => {
  const out = fx('out-land.webm');
  const seen: number[] = [];
  const info = await convert(fx('land60.mp4'), 'mov', out, { ...tools, fit: 'whole', onProgress: (f) => seen.push(f) });
  assert.deepEqual([info.codec, info.width, info.height], ['vp9', 1280, 720]);
  assert.ok(info.fps <= 30.01, `fps ${info.fps}`);
  const streams = outProbe(out);
  assert.deepEqual(streams.map((s) => s.codec_type), ['video']);
  assert.ok(seen.length >= 1);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i]! >= seen[i - 1]!, 'progress never goes backwards');
  assert.ok(seen.at(-1)! >= 0.9);
  assert.ok(seen.every((f) => f >= 0 && f <= 1));
});

// Mean absolute horizontal difference between neighbouring pixels in a column band of a grey frame.
function detail(gray: Buffer, x0: number, x1: number): number {
  let sum = 0, n = 0;
  for (let y = 100; y < 620; y += 2) for (let x = x0; x < x1 - 1; x++) { sum += Math.abs(gray[y * 1280 + x]! - gray[y * 1280 + x + 1]!); n++; }
  return sum / n;
}
const midFrame = (f: string) => spawnSync('ffmpeg', ['-loglevel', 'error', '-ss', '1', '-i', f, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).stdout as Buffer;

test('a rotated phone clip is shown whole and upright: sharp centre strip over a blurred fill', { skip }, async () => {
  const out = fx('out-rot.webm');
  await convert(fx('rotated.mp4'), 'mov', out, { ...tools, fit: 'whole' });
  const g = midFrame(out);
  assert.equal(g.length, 1280 * 720);
  const centre = detail(g, 560, 720), edge = detail(g, 40, 200);
  assert.ok(centre > edge * 3, `centre ${centre.toFixed(2)} should be much sharper than edge ${edge.toFixed(2)}`);
});
test('fill crops a portrait clip to the whole screen (sharp edges too)', { skip }, async () => {
  const out = fx('out-fill.webm');
  await convert(fx('portrait.mp4'), 'mov', out, { ...tools, fit: 'fill' });
  const g = midFrame(out);
  // The test pattern's colour bars reach the left edge, so a sharp bar boundary sits near x=213 (a blurred
  // fill would smear it into a gentle ramp).
  let sharpest = 0;
  for (let y = 100; y < 300; y++) for (let x = 150; x < 280; x++) sharpest = Math.max(sharpest, Math.abs(g[y * 1280 + x]! - g[y * 1280 + x + 1]!));
  assert.ok(sharpest > 25, `sharpest step near the left edge ${sharpest}`);
});

const ffmpegRunningFor = (needle: string) => spawnSync('pgrep', ['-f', needle]).status === 0;
test('aborting a conversion rejects "cancelled" quickly and leaves no ffmpeg behind', { skip }, async () => {
  const out = fx('out-cancel.webm');
  const ac = new AbortController();
  const run = convert(fx('land60.mp4'), 'mov', out, { ...tools, fit: 'whole', signal: ac.signal });
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  ac.abort();
  await assert.rejects(run, (e: unknown) => e instanceof VideoError && e.message === 'cancelled');
  assert.ok(Date.now() - t0 < 1000);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(ffmpegRunningFor(out), false);
});
test('an already-aborted signal never starts ffmpeg', { skip }, async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(convert(fx('land60.mp4'), 'mov', fx('never.webm'), { ...tools, fit: 'whole', signal: ac.signal }), /cancelled/);
  assert.equal(fs.existsSync(fx('never.webm')), false);
});

test('makePoster writes a JPEG', { skip }, async () => {
  const jpg = fx('poster.jpg');
  await makePoster(fx('small.webm'), jpg, 0.5, tools);
  assert.deepEqual([...fs.readFileSync(jpg).subarray(0, 3)], [0xff, 0xd8, 0xff]);
});

test('runTool: a missing binary is a VideoError naming it', async () => {
  await assert.rejects(runTool('/nonexistent/ffmpeg', []), (e: unknown) => e instanceof VideoError && /can't run \/nonexistent\/ffmpeg/.test(e.message));
});
test('runTool: a non-zero exit rejects with the last stderr line', async () => {
  await assert.rejects(runTool(process.execPath, ['-e', 'console.error("noise"); console.error("the real reason"); process.exit(3)']),
    (e: unknown) => e instanceof VideoError && /the real reason/.test(e.message));
});
test('runTool streams stdout lines', async () => {
  const lines: string[] = [];
  await runTool(process.execPath, ['-e', 'console.log("a"); console.log("b")'], { onStdoutLine: (l) => lines.push(l) });
  assert.deepEqual(lines, ['a', 'b']);
});
test('runTool streams stderr lines too', async () => {
  const lines: string[] = [];
  await runTool(process.execPath, ['-e', 'console.error("x")'], { onStderrLine: (l) => lines.push(l) });
  assert.deepEqual(lines, ['x']);
});

// --- Plan 3 review fix: HDR phone clips --------------------------------------------------------------
const colourTags = (f: string) => {
  const s = JSON.parse(String(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', f]).stdout)).streams[0];
  return [s.color_space, s.color_transfer, s.color_primaries];
};
/** Mean distance of the chroma planes from neutral: how colourful the frame is. */
function chroma(f: string): number {
  const raw = spawnSync('ffmpeg', ['-loglevel', 'error', '-ss', '1', '-i', f, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'yuv444p', '-'], { maxBuffer: 16 * 1024 * 1024 }).stdout as Buffer;
  const n = 1280 * 720;
  let sum = 0;
  for (let i = n; i < 3 * n; i++) sum += Math.abs(raw[i]! - 128);
  return sum / (2 * n);
}

test('probe reads the colour transfer, so HDR is recognised', { skip }, async () => {
  const p = await probe(fx('hlg.mp4'), { ...tools, container: 'mov' });
  assert.equal(p.transfer, 'arib-std-b67');
  assert.equal((await probe(fx('land60.mp4'), { ...tools, container: 'mov' })).transfer, '');
});

test('every output is tagged BT.709', { skip }, async () => {
  const out = fx('out-tags.webm');
  await convert(fx('portrait.mp4'), 'mov', out, { ...tools, fit: 'fill' });
  assert.deepEqual(colourTags(out), ['bt709', 'bt709', 'bt709']);
});

test('an HLG (iPhone HDR) clip is converted to BT.709 colour instead of coming out washed out', { skip }, async () => {
  const out = fx('out-hlg.webm');
  await convert(fx('hlg.mp4'), 'mov', out, { ...tools, fit: 'whole' });
  assert.deepEqual(colourTags(out), ['bt709', 'bt709', 'bt709']);
  // What it looked like before: the BT.2020 values copied straight into an 8-bit file.
  const naive = fx('naive-hlg.webm');
  ff('-i', fx('hlg.mp4'), '-vf', 'scale=1280:720,format=yuv420p', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-an', naive);
  assert.ok(chroma(out) > chroma(naive) * 1.15, `converted ${chroma(out).toFixed(1)} vs naive ${chroma(naive).toFixed(1)}`);
});
