// Video intake tools: what a file really is, its displayed size, and converting it once into what the LCD
// plays (1280x720 VP9 WebM, no audio, at most 30 fps) plus a poster. ffmpeg and ffprobe only ever read the
// one local file named, through a demuxer we picked from its first bytes.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { VideoFit } from '../shared/videos.ts';

/** A problem with a video, worded for the user (shown on the Videos page). */
export class VideoError extends Error {}

export type Container = 'mov' | 'matroska' | 'avi' | 'mpegts';
export interface ProbeInfo {
  durationSec: number; width: number; height: number; fps: number; codec: string;
  /** colour transfer and primaries as ffprobe names them ('' when untagged): HLG/PQ/BT.2020 mean an HDR or wide-gamut source */
  transfer?: string; primaries?: string;
}

export const OUT_W = 1280;
export const OUT_H = 720;
const MAX_FPS = 30;
const NEAR_16_9 = 0.10;   // within 10% of 16:9, cropping to fill loses next to nothing
const NICE = 10;

/** The container from its first bytes (never trust the name or Content-Type), or null. */
export function sniffVideo(head: Buffer): Container | null {
  if (head.length >= 8 && head.toString('latin1', 4, 8) === 'ftyp') return 'mov';
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'matroska';
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'AVI ') return 'avi';
  if (head.length >= 189 && head[0] === 0x47 && head[188] === 0x47) return 'mpegts';
  return null;
}

/** Read the first `n` bytes of a file. */
export function readHead(file: string, n = 192): Buffer {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(n);
    const got = fs.readSync(fd, b, 0, n, 0);
    return b.subarray(0, got);
  } finally { fs.closeSync(fd); }
}

/**
 * Run a tool without a shell, at lower priority, in its own process group (so cancelling kills anything it
 * started too). Rejects VideoError: the last stderr line on failure, "cancelled" on abort.
 */
export function runTool(cmd: string, args: string[], o: { signal?: AbortSignal; onStdoutLine?(line: string): void; onStderrLine?(line: string): void } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) { reject(new VideoError('cancelled')); return; }
    let settled = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      o.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err); else resolve();
    };
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const onAbort = () => {
      try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(new VideoError('cancelled'));
    };
    o.signal?.addEventListener('abort', onAbort);
    if (child.pid) { try { os.setPriority(child.pid, NICE); } catch { /* not allowed: run at normal priority */ } }
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString()).slice(-4000); });
    if (o.onStderrLine) readline.createInterface({ input: child.stderr }).on('line', o.onStderrLine);
    if (o.onStdoutLine) readline.createInterface({ input: child.stdout }).on('line', o.onStdoutLine);
    else child.stdout.resume();
    child.on('error', (e) => finish(new VideoError(`can't run ${cmd} (${e.message})`)));
    child.on('close', (code, sig) => {
      if (code === 0) return finish(null);
      const last = stderr.trim().split('\n').filter(Boolean).at(-1)?.trim();
      finish(new VideoError(last || `${path.basename(cmd)} stopped (${sig ?? `exit ${code}`})`));
    });
  });
}

const fraction = (s: unknown): number => {
  if (typeof s !== 'string') return NaN;
  const [a, b] = s.split('/').map(Number);
  return b ? a! / b : Number(a);
};

/** Duration, displayed size (rotation and pixel aspect applied), frame rate and codec of the first video stream. */
export async function probe(file: string, o: { ffprobePath: string; container?: Container; signal?: AbortSignal }): Promise<ProbeInfo> {
  let out = '';
  const args = ['-v', 'error', '-protocol_whitelist', 'file', ...(o.container ? ['-f', o.container] : []),
    '-show_streams', '-show_format', '-of', 'json', file];
  await runTool(o.ffprobePath, args, { signal: o.signal, onStdoutLine: (l) => { out += l + '\n'; } });
  let j: { streams?: Record<string, unknown>[]; format?: { duration?: string } };
  try { j = JSON.parse(out); } catch { throw new VideoError("couldn't read the video's details"); }
  const v = (j.streams ?? []).find((s) => s.codec_type === 'video' && (s.disposition as { attached_pic?: number } | undefined)?.attached_pic !== 1);
  if (!v) throw new VideoError('this file has no video in it');
  const w = Number(v.width), h = Number(v.height);
  if (!(w > 0 && h > 0)) throw new VideoError("couldn't read the video's size");
  const sarRaw = typeof v.sample_aspect_ratio === 'string' ? v.sample_aspect_ratio.replace(':', '/') : '';
  const sar = fraction(sarRaw) > 0 ? fraction(sarRaw) : 1;
  const side = (v.side_data_list as { rotation?: number }[] | undefined)?.find((d) => typeof d.rotation === 'number');
  const rotation = side?.rotation ?? Number((v.tags as { rotate?: string } | undefined)?.rotate ?? 0);
  const quarterTurn = Math.abs(Math.round(rotation)) % 180 === 90;
  const dw = Math.round(w * sar);
  const durationSec = Number(j.format?.duration ?? v.duration);
  if (!(durationSec > 0)) throw new VideoError("this video has no length (it may be damaged)");
  const fps = fraction(v.avg_frame_rate) > 0 ? fraction(v.avg_frame_rate) : fraction(v.r_frame_rate) > 0 ? fraction(v.r_frame_rate) : MAX_FPS;
  const tag = (x: unknown) => (typeof x === 'string' && x !== 'unknown' ? x : '');
  return { durationSec, width: quarterTurn ? h : dw, height: quarterTurn ? dw : h, fps, codec: String(v.codec_name ?? ''),
    transfer: tag(v.color_transfer), primaries: tag(v.color_primaries) };
}

/** How the video is framed in 1280x720: cropped to fill, or whole over a blurred copy of itself. */
export function framing(p: ProbeInfo, fit: VideoFit): 'cover' | 'blurfill' {
  if (fit === 'fill') return 'cover';
  return Math.abs(p.width / p.height / (16 / 9) - 1) <= NEAR_16_9 ? 'cover' : 'blurfill';
}

// Square pixels first; crop to 16:9 before scaling (scaling a very odd shape first can balloon memory).
const SQUARE = "scale='trunc(iw*sar/2)*2':'trunc(ih/2)*2',setsar=1";
const CROP_16_9 = "crop='min(iw,ih*16/9)':'min(ih,iw*9/16)'";

/** HDR (HLG, PQ) or BT.2020 sources, e.g. iPhone clips since the iPhone 12. */
export const isWideColour = (p: ProbeInfo): boolean =>
  p.transfer === 'arib-std-b67' || p.transfer === 'smpte2084' || p.primaries === 'bt2020';
// BT.2020 -> BT.709 colour (8-bit). This ffmpeg has no zscale for a real tone map; HLG is built to look right on
// an SDR curve, so converting its colours is enough. PQ (rarer on phones) comes out somewhat dark but not washed out.
const TO_709 = 'colorspace=all=bt709:iall=bt2020:itrc=bt2020-10:fast=0:format=yuv420p,';

// Tag every frame BT.709 (the encoder flags alone don't reach the WebM for transfer and primaries).
const TAG_709 = ',setparams=colorspace=bt709:color_trc=bt709:color_primaries=bt709:range=tv';

export function filterGraph(p: ProbeInfo, fit: VideoFit): string {
  const fps = (p.fps > MAX_FPS + 0.5 ? `,fps=${MAX_FPS}` : '') + TAG_709;
  const colour = isWideColour(p) ? TO_709 : '';
  if (framing(p, fit) === 'cover') return `[0:v]${colour}${SQUARE},${CROP_16_9},scale=${OUT_W}:${OUT_H},setsar=1${fps}[v]`;
  return `[0:v]${colour}${SQUARE},split=2[a][b];`
    + `[a]${CROP_16_9},scale=320:180,boxblur=10:2,eq=brightness=-0.12,scale=${OUT_W}:${OUT_H}[bg];`
    + `[b]scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];`
    + `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1${fps}[v]`;
}

export function convertArgs(input: string, container: Container, output: string, p: ProbeInfo, fit: VideoFit): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats',
    '-protocol_whitelist', 'file', '-f', container, '-i', input,
    '-filter_complex', filterGraph(p, fit), '-map', '[v]', '-an', '-sn', '-dn', '-map_metadata', '-1',
    '-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '4', '-g', '60',
    '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-cues_to_front', '1', '-f', 'webm', output,
  ];
}

/** Convert, verify the result, and return the result's details. Removes a partial output on failure. */
export async function convert(input: string, container: Container, output: string,
  o: { ffmpegPath: string; ffprobePath: string; fit: VideoFit; signal?: AbortSignal; onProgress?(f: number): void }): Promise<ProbeInfo> {
  try {
    const src = await probe(input, { ffprobePath: o.ffprobePath, container, signal: o.signal });
    let last = -1;
    const report = (f: number) => {
      const v = Math.min(1, Math.max(0, f));
      if (v > last) { last = v; o.onProgress?.(v); }
    };
    await runTool(o.ffmpegPath, convertArgs(input, container, output, src, o.fit), {
      signal: o.signal,
      onStdoutLine(line) {
        if (line.startsWith('out_time_us=')) { const us = Number(line.slice(12)); if (us >= 0) report(us / 1e6 / src.durationSec); }
        else if (line === 'progress=end') report(1);
      },
    });
    const out = await probe(output, { ffprobePath: o.ffprobePath, container: 'matroska', signal: o.signal });
    if (out.codec !== 'vp9' || out.width !== OUT_W || out.height !== OUT_H) throw new VideoError('the converted file failed its check');
    return out;
  } catch (e) {
    fs.rmSync(output, { force: true });
    throw e instanceof VideoError ? e : new VideoError(`conversion failed (${e instanceof Error ? e.message : String(e)})`);
  }
}

/** A JPEG still from the converted file at `atSec`. */
export async function makePoster(webm: string, jpg: string, atSec: number, o: { ffmpegPath: string; signal?: AbortSignal }): Promise<void> {
  await runTool(o.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-protocol_whitelist', 'file', '-f', 'matroska',
    '-ss', String(Math.max(0, atSec)), '-i', webm, '-frames:v', '1', '-q:v', '3', '-update', '1', jpg], { signal: o.signal });
  if (!fs.existsSync(jpg)) throw new VideoError("couldn't make a poster image");
}
