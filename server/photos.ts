// Photos for the Photo frame slide (Plan 5): upright (EXIF orientation applied by us, ffmpeg's own autorotate
// off, so nothing is turned twice), aspect kept, at most 2400×1600 so pan and zoom have room on the LCD.
import { normalizeImage } from './backgrounds.ts';

/** The JPEG's EXIF Orientation (1–8), or 1 when there is none or it can't be read. */
export function exifOrientation(buf: Buffer): number {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 <= buf.length && buf[i] === 0xff) {
    const marker = buf[i + 1]!;
    if (marker === 0xd9 || marker === 0xda) break;   // end of image, or the image data itself
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) break;
    if (marker === 0xe1 && buf.toString('latin1', i + 4, i + 10) === 'Exif\0\0') {
      const t = i + 10;
      const little = buf.toString('latin1', t, t + 2) === 'II';
      const u16 = (o: number) => (little ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
      const u32 = (o: number) => (little ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
      try {
        const ifd = t + u32(t + 4);
        const n = u16(ifd);
        for (let k = 0; k < n; k++) {
          const e = ifd + 2 + k * 12;
          if (u16(e) === 0x0112) { const o = u16(e + 8); return o >= 1 && o <= 8 ? o : 1; }
        }
      } catch { return 1; }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

/** ffmpeg filters (with a trailing comma) that turn a photo with this EXIF orientation upright. */
export function orientationFilter(o: number): string {
  switch (o) {
    case 2: return 'hflip,';
    case 3: return 'hflip,vflip,';
    case 4: return 'vflip,';
    case 5: return 'transpose=0,';
    case 6: return 'transpose=1,';
    case 7: return 'transpose=3,';
    case 8: return 'transpose=2,';
    default: return '';
  }
}

const FIT = "scale='min(2400,iw)':'min(1600,ih)':force_original_aspect_ratio=decrease";

/** A JPEG/PNG/WebP as an upright JPEG, aspect kept, ≤ 2400×1600. ImageError when it isn't one of those. */
export function normalizePhoto(input: Buffer, opts: { ffmpegPath?: string } = {}): Promise<Buffer> {
  return normalizeImage(input, { ...opts, vf: `${orientationFilter(exifOrientation(input))}${FIT}`, noAutorotate: true });
}
