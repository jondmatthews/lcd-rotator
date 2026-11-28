// Weather radar: the NWS NEXRAD base-reflectivity mosaic (N0Q, US only) from the Iowa Environmental Mesonet, over a
// CARTO base map (OpenStreetMap data). The display assembles map tiles; this part lists the radar frames and serves
// only the tiles it can build itself from validated numbers (never an open proxy):
//   GET /frames                          the last hour's radar times (cached 2 min; stale copy if IEM is down)
//   GET /radar/<YYYYMMDDHHMM>/<z>/<x>/<y>.png   one radar tile (immutable per time: kept in memory)
//   GET /base/<dark|light>/<z>/<x>/<y>.png      one base-map tile (kept on disk; maps hardly change)
// Upstream is asked only when the display asks, once per tile, with requests that arrive together sharing a fetch.
import fs from 'node:fs';
import path from 'node:path';
import type { SlideServerPart } from '../../server/slide-servers.ts';

const UA = 'lcd-rotator/1.0 (home display)';
const IEM = 'https://mesonet.agron.iastate.edu';
const FRAMES_TTL_MS = 2 * 60_000;
const FRAMES = 12;
const ZOOMS = new Set([9, 10, 11]);
const RADAR_CACHE_MAX = 600;
const TILE_RE = /^\/(radar|base)\/([^/]+)\/(\d{1,2})\/(\d{1,5})\/(\d{1,5})\.png$/;

type Tile = { body: Buffer; contentType: string };

export function createRadarServer(o: { fetchImpl?: typeof fetch; now?: () => number; dir?: string } = {}): SlideServerPart {
  let fetchImpl = o.fetchImpl;
  let now = o.now ?? (() => Date.now());
  let dir = o.dir;
  let frames: { at: number; list: string[] } | null = null;
  const radar = new Map<string, Tile>();   // insertion order = least recently used first
  const inflight = new Map<string, Promise<Tile>>();

  async function fetchTile(url: string): Promise<Tile> {
    if (!fetchImpl) throw new Error('not started');
    const r = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
    const type = r.headers.get('content-type') ?? '';
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    if (!type.startsWith('image/')) throw new Error('not an image');
    return { body: Buffer.from(await r.arrayBuffer()), contentType: type.split(';')[0]! };
  }
  /** One fetch for identical requests that arrive together. */
  function shared(key: string, load: () => Promise<Tile>): Promise<Tile> {
    let p = inflight.get(key);
    if (!p) { p = load().finally(() => inflight.delete(key)); inflight.set(key, p); }
    return p;
  }

  async function listFrames(): Promise<{ frames: string[]; stale?: boolean }> {
    if (frames && now() - frames.at < FRAMES_TTL_MS) return { frames: frames.list };
    try {
      if (!fetchImpl) throw new Error('not started');
      const iso = (t: number) => new Date(t).toISOString().slice(0, 16) + 'Z';
      const q = new URLSearchParams({ operation: 'list', product: 'N0Q', radar: 'USCOMP', start: iso(now() - 65 * 60_000), end: iso(now()) });
      const r = await fetchImpl(`${IEM}/json/radar.py?${q}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const scans = ((await r.json()) as { scans?: { ts?: unknown }[] }).scans ?? [];
      const list = scans.map((s) => String(s.ts ?? '').replace(/[-T:Z]/g, '')).filter((t) => /^\d{12}$/.test(t)).sort().slice(-FRAMES);
      if (!list.length) throw new Error('no radar frames');
      frames = { at: now(), list };
      return { frames: list };
    } catch (e) {
      if (frames) return { frames: frames.list, stale: true };
      throw e;
    }
  }

  async function radarTile(ts: string, z: number, x: number, y: number): Promise<Tile> {
    const key = `${ts}/${z}/${x}/${y}`;
    const hit = radar.get(key);
    if (hit) { radar.delete(key); radar.set(key, hit); return hit; }
    const tile = await shared(`r:${key}`, () => fetchTile(`${IEM}/c/tile.py/1.0.0/ridge::USCOMP-N0Q-${ts}/${z}/${x}/${y}.png`));
    radar.set(key, tile);
    while (radar.size > RADAR_CACHE_MAX) radar.delete(radar.keys().next().value!);
    return tile;
  }

  async function baseTile(style: 'dark' | 'light', z: number, x: number, y: number): Promise<Tile> {
    const file = dir ? path.join(dir, 'base', style, String(z), String(x), `${y}.png`) : null;
    if (file) {
      try { return { body: await fs.promises.readFile(file), contentType: 'image/png' }; } catch { /* not cached yet */ }
    }
    return shared(`b:${style}/${z}/${x}/${y}`, async () => {
      const sub = 'abcd'[(x + y) % 4];
      const tile = await fetchTile(`https://${sub}.basemaps.cartocdn.com/${style}_all/${z}/${x}/${y}.png`);
      if (file) {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        await fs.promises.writeFile(tmp, tile.body);
        await fs.promises.rename(tmp, file);
      }
      return tile;
    });
  }

  return {
    type: 'weather-radar',
    init(ctx) {
      fetchImpl ??= ctx.fetch;
      if (!o.now) now = ctx.now;
      dir ??= path.join(ctx.dataDir, 'slides', 'weather-radar');
    },
    async handle(req) {
      if (req.method !== 'GET') return { status: 404, body: { error: 'not found' } };
      if (req.path === '/frames') {
        try { return { status: 200, body: await listFrames() }; }
        catch (e) { return { status: 502, body: { error: `radar unavailable: ${e instanceof Error ? e.message : String(e)}` } }; }
      }
      const m = TILE_RE.exec(req.path);
      if (!m) return { status: 404, body: { error: 'not found' } };
      const [, kind, which, zs, xs, ys] = m;
      const z = Number(zs); const x = Number(xs); const y = Number(ys);
      if (!ZOOMS.has(z) || x >= 2 ** z || y >= 2 ** z) return { status: 404, body: { error: 'not found' } };
      try {
        if (kind === 'radar') {
          if (!/^\d{12}$/.test(which!)) return { status: 404, body: { error: 'not found' } };
          const t = await radarTile(which!, z, x, y);
          return { status: 200, bytes: t.body, contentType: t.contentType, cacheSeconds: 86_400 };
        }
        if (which !== 'dark' && which !== 'light') return { status: 404, body: { error: 'not found' } };
        const t = await baseTile(which, z, x, y);
        return { status: 200, bytes: t.body, contentType: t.contentType, cacheSeconds: 30 * 86_400 };
      } catch (e) {
        return { status: 502, body: { error: `tile unavailable: ${e instanceof Error ? e.message : String(e)}` } };
      }
    },
  };
}

export default createRadarServer();
