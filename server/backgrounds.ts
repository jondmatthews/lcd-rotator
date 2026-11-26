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
const VF = 'scale=1256:696:force_original_aspect_ratio=increase,crop=1256:696';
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

/** Cover-crop and scale to 1256x696 and encode as JPEG. Rejects with ImageError; always removes its temp dir. */
export async function normalizeImage(input: Buffer, opts: { ffmpegPath?: string; timeoutMs?: number } = {}): Promise<Buffer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-bg-'));
  try {
    const inFile = path.join(dir, 'in');
    const outFile = path.join(dir, 'out.jpg');
    fs.writeFileSync(inFile, input);
    const args = ['-loglevel', 'error', '-y', '-i', inFile, '-vf', VF, '-frames:v', '1', '-q:v', '3', outFile];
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
