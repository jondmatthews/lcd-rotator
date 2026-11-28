// Background image intake: check what an upload really is, then normalise it once with ffmpeg into the
// exact panel size, so the LCD only ever decodes a 1256x696 JPEG.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Theme } from '../shared/themes.ts';

export type ImageKind = 'jpeg' | 'png' | 'webp';
export class ImageError extends Error {}

export const BG_FILE_RE = /^[a-z]+-[0-9a-f]{12}\.jpg$/;
// Crop to the panel's shape first, then scale: scaling first lets a tiny 16000x10 image balloon to
// gigabytes in memory before the crop.
const VF = "crop='min(iw,ih*1256/696)':'min(ih,iw*696/1256)',scale=1256:696";
const DEMUXER: Record<ImageKind, string> = { jpeg: 'jpeg_pipe', png: 'png_pipe', webp: 'webp_pipe' };
const DEFAULT_TIMEOUT_MS = 20_000;

/** The image type from its first bytes (never trust the name or Content-Type), or null. */
export function sniffImage(buf: Buffer): ImageKind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/** `<theme>-<12 hex of sha256>.jpg`: a new image is a new URL, so the LCD never shows a stale cached copy. */
export function backgroundFileName(theme: Theme, jpeg: Buffer): string {
  return `${theme}-${crypto.createHash('sha256').update(jpeg).digest('hex').slice(0, 12)}.jpg`;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Cover-crop and scale to 1256x696 and encode as JPEG. Rejects with ImageError; always removes its temp dir.
 * One ffmpeg at a time, so a burst of uploads can't pile up processes.
 */
export function normalizeImage(input: Buffer, opts: { ffmpegPath?: string; timeoutMs?: number; vf?: string; noAutorotate?: boolean } = {}): Promise<Buffer> {
  const run = queue.then(() => normalizeOne(input, opts));
  queue = run.catch(() => {});
  return run;
}

async function normalizeOne(input: Buffer, opts: { ffmpegPath?: string; timeoutMs?: number; vf?: string; noAutorotate?: boolean }): Promise<Buffer> {
  const kind = sniffImage(input);
  if (!kind) throw new ImageError("that file isn't a JPEG, PNG or WebP image");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-bg-'));
  try {
    const inFile = path.join(dir, 'in');
    const outFile = path.join(dir, 'out.jpg');
    fs.writeFileSync(inFile, input);
    // Name the demuxer we sniffed (ffmpeg doesn't probe for one) and allow only the local file.
    const args = ['-loglevel', 'error', '-y', '-protocol_whitelist', 'file', ...(opts.noAutorotate ? ['-noautorotate'] : []), '-f', DEMUXER[kind], '-i', inFile,
      '-vf', opts.vf ?? VF, '-frames:v', '1', '-q:v', '3', outFile];
    await new Promise<void>((resolve, reject) => {
      const child = spawn(opts.ffmpegPath ?? 'ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (c: Buffer) => { if (stderr.length < 4000) stderr += c.toString(); });
      const timer = setTimeout(() => { child.kill('SIGKILL'); child.stderr.destroy(); reject(new ImageError('image processing timed out')); }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      child.on('error', (e) => { clearTimeout(timer); reject(new ImageError(`can't run ffmpeg (${e.message})`)); });
      // 'exit', not 'close': a killed process's children can keep the stderr pipe open.
      child.on('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new ImageError(`couldn't read that image${stderr.trim() ? ` (${stderr.trim().split('\n').pop()})` : ''}`));
      });
    });
    let out: Buffer;
    try { out = fs.readFileSync(outFile); } catch { throw new ImageError("couldn't read that image (no output)"); }
    if (out.length === 0 || sniffImage(out) !== 'jpeg') throw new ImageError("couldn't read that image (empty output)");
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
