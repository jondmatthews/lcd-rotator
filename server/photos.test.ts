import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exifOrientation, orientationFilter } from './photos.ts';

/** A minimal JPEG: SOI, an APP1 Exif segment with one IFD0 entry (Orientation), then EOI. */
function jpegWithOrientation(o: number, little = true): Buffer {
  const u16 = (n: number) => (little ? Buffer.from([n & 255, n >> 8]) : Buffer.from([n >> 8, n & 255]));
  const u32 = (n: number) => { const b = Buffer.alloc(4); if (little) b.writeUInt32LE(n); else b.writeUInt32BE(n); return b; };
  const tiff = Buffer.concat([Buffer.from(little ? 'II' : 'MM'), u16(42), u32(8), u16(1),
    u16(0x0112), u16(3), u32(1), u16(o), u16(0), u32(0)]);
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.from([(app1.length + 2) >> 8, (app1.length + 2) & 255]), app1, Buffer.from([0xff, 0xd9])]);
}

test('exifOrientation reads the Orientation tag, either byte order; 1 when there is none', () => {
  assert.equal(exifOrientation(jpegWithOrientation(6)), 6);
  assert.equal(exifOrientation(jpegWithOrientation(8, false)), 8);
  assert.equal(exifOrientation(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), 1);
  assert.equal(exifOrientation(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 1);
  assert.equal(exifOrientation(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 4, 1, 2])), 1, 'a broken segment is ignored');
});

test('orientationFilter: the ffmpeg steps that make the photo upright', () => {
  assert.equal(orientationFilter(1), '');
  assert.equal(orientationFilter(3), 'hflip,vflip,');
  assert.equal(orientationFilter(6), 'transpose=1,');
  assert.equal(orientationFilter(8), 'transpose=2,');
  assert.equal(orientationFilter(99), '');
});
