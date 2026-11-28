// Photo frame (Plan 5): each Photo frame slide has its own album under DATA_DIR/photos/<slideId>/. Photos are
// made upright and ≤ 2400×1600 on upload. `next` hands the display the next photo (in order, or a shuffle that
// shows every photo before repeating); the place is kept in memory, so a restart starts the album again.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { SlidePartContext, SlideServerPart } from '../../server/slide-servers.ts';
import { ImageError } from '../../server/backgrounds.ts';

const SLIDE_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PHOTO_RE = /^[0-9a-z]{4,12}-[0-9a-f]{10}$/;
const MAX_PHOTOS = 1000;
/** An album whose slide was removed is kept this long (Undo, or the slide re-added), then deleted. */
const ORPHAN_GRACE_MS = 24 * 3_600_000;
const TIDY_EVERY_MS = 3_600_000;

export function createPhotoServer(): SlideServerPart & { tidy(): void } {
  let ctx: SlidePartContext | null = null;
  let root = '';
  const cursors = new Map<string, { order: string; queue: string[]; last: string | null }>();
  const orphanSince = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | null = null;

  /** Delete albums whose slide has been gone for a day. */
  const tidy = () => {
    if (!ctx) return;
    let dirs: string[];
    try { dirs = fs.readdirSync(root).filter((d) => SLIDE_RE.test(d)); } catch { return; }
    const live = new Set(ctx.slideIds());
    const now = ctx.now();
    for (const d of dirs) {
      if (live.has(d)) { orphanSince.delete(d); continue; }
      const since = orphanSince.get(d) ?? now;
      orphanSince.set(d, since);
      if (now - since >= ORPHAN_GRACE_MS) {
        fs.rmSync(albumDir(d), { recursive: true, force: true });
        orphanSince.delete(d);
        cursors.delete(d);
        ctx.log(`removed the album of deleted slide ${d}`);
      }
    }
  };

  const albumDir = (slide: string) => path.join(root, slide);
  const list = (slide: string): string[] => {
    try { return fs.readdirSync(albumDir(slide)).filter((f) => f.endsWith('.jpg')).map((f) => f.slice(0, -4)).filter((id) => PHOTO_RE.test(id)).sort(); }
    catch { return []; }
  };
  const notFound = { status: 404, body: { error: 'not found' } };

  return {
    type: 'photo-frame',
    tidy,
    init(c) {
      ctx = c;
      root = path.join(c.dataDir, 'photos');
      tidy();
      timer = setInterval(tidy, TIDY_EVERY_MS);
      timer.unref?.();
    },
    close() { if (timer) clearInterval(timer); timer = null; },
    async handle(req) {
      if (!ctx) return { status: 503, body: { error: 'not started' } };
      const parts = req.path.split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return ''; } });
      const [what, slide, id] = parts;
      if (!slide || !SLIDE_RE.test(slide)) return notFound;

      if (what === 'album' && parts.length === 2 && req.method === 'GET') return { status: 200, body: { photos: list(slide).map((x) => ({ id: x })) } };
      if (what === 'album' && parts.length === 2 && req.method === 'POST') {
        if (!Buffer.isBuffer(req.body)) return { status: 415, body: { error: 'send the photo itself (image/jpeg, image/png or image/webp)' } };
        if (list(slide).length >= MAX_PHOTOS) return { status: 400, body: { error: `an album holds up to ${MAX_PHOTOS} photos` } };
        let jpeg: Buffer;
        try { jpeg = await ctx.normalizePhoto(req.body); }
        catch (e) {
          if (e instanceof ImageError) return { status: 415, body: { error: e.message } };
          throw e;
        }
        const photo = `${ctx.now().toString(36)}-${crypto.createHash('sha256').update(jpeg).digest('hex').slice(0, 10)}`;
        fs.mkdirSync(albumDir(slide), { recursive: true });
        fs.writeFileSync(path.join(albumDir(slide), `${photo}.jpg`), jpeg);
        return { status: 201, body: { photo: { id: photo } } };
      }
      if (what === 'album' && parts.length === 3 && req.method === 'DELETE') {
        if (!id || !PHOTO_RE.test(id) || !list(slide).includes(id)) return notFound;
        fs.rmSync(path.join(albumDir(slide), `${id}.jpg`), { force: true });
        return { status: 200, body: { ok: true } };
      }
      if (what === 'photo' && parts.length === 3 && req.method === 'GET') {
        if (!id || !PHOTO_RE.test(id)) return notFound;
        try { return { status: 200, bytes: fs.readFileSync(path.join(albumDir(slide), `${id}.jpg`)), contentType: 'image/jpeg', cacheSeconds: 31_536_000 }; }
        catch { return notFound; }
      }
      if (what === 'next' && parts.length === 2 && req.method === 'GET') {
        const photos = list(slide);
        if (!photos.length) return { status: 200, body: { id: null } };
        const order = req.query.get('order') === 'shuffle' ? 'shuffle' : 'order';
        let c = cursors.get(slide);
        if (!c || c.order !== order) { c = { order, queue: [], last: null }; cursors.set(slide, c); }
        c.queue = c.queue.filter((x) => photos.includes(x));   // deleted meanwhile
        if (!c.queue.length) {
          if (order === 'order') {
            const i = c.last ? photos.indexOf(c.last) : -1;
            c.queue = [...photos.slice(i + 1), ...photos.slice(0, i + 1)];
          } else {
            const q = [...photos];
            for (let k = q.length - 1; k > 0; k--) { const j = Math.floor(Math.random() * (k + 1)); [q[k], q[j]] = [q[j]!, q[k]!]; }
            if (q.length > 1 && q[0] === c.last) q.push(q.shift()!);   // never the same photo twice in a row
            c.queue = q;
          }
        }
        const next = c.queue.shift()!;
        c.last = next;
        return { status: 200, body: { id: next } };
      }
      return notFound;
    },
  };
}

export default createPhotoServer();
