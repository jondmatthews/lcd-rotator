// Trailer feed routes (Plan 3e): the TMDB key (write-only: reads only say whether one is set) and each
// playlist's feed. Writes go through the server's same-origin check like every other write.
import type http from 'node:http';
import type { Store } from './store.ts';
import type { TrailerFeeds } from './trailer-feeds.ts';
import { TmdbError, type Tmdb } from './tmdb.ts';
import { HttpError, readJson, sendJson } from './http-util.ts';
import { validateFeed } from '../shared/trailers.ts';

export interface TrailerDeps { store: Store; tmdb: Tmdb; feeds: TrailerFeeds; now?: () => number }

const KEY_RE = /^[A-Za-z0-9._-]{16,512}$/;

export async function handleTrailers(req: http.IncomingMessage, res: http.ServerResponse, url: URL, d: TrailerDeps): Promise<boolean> {
  const p = url.pathname;
  const method = req.method ?? 'GET';
  const { store, tmdb, feeds } = d;
  const keyState = () => {
    const k = store.tmdbKey();
    return { configured: k !== null, hint: k ? k.slice(-4) : null };
  };

  if (p === '/api/tmdb') {
    if (method === 'GET') { sendJson(res, 200, keyState()); return true; }
    if (method === 'DELETE') { store.setTmdbKey(null); sendJson(res, 200, keyState()); return true; }
    if (method !== 'PUT') throw new HttpError(405, 'method not allowed');
    const body = await readJson(req) as { key?: unknown } | null;
    const key = typeof body?.key === 'string' ? body.key.trim() : '';
    if (!KEY_RE.test(key)) throw new HttpError(400, "that doesn't look like a TMDB API key or read access token");
    try { await tmdb.check(key); } catch (e) {
      if (e instanceof TmdbError) throw new HttpError(e.kind === 'auth' ? 400 : 502, e.message);
      throw e;
    }
    store.setTmdbKey(key);
    void feeds.tick();   // feeds waiting for a key start now
    sendJson(res, 200, keyState());
    return true;
  }

  const m = /^\/api\/playlists\/([a-z0-9]+)\/trailers(\/refresh)?$/.exec(p);
  if (!m) return false;
  const id = m[1]!;
  if (!store.listPlaylists().some((pl) => pl.id === id)) throw new HttpError(404, `no playlist "${id}"`);
  if (m[2]) {
    if (method !== 'POST') throw new HttpError(405, 'method not allowed');
    if (!store.getTrailerFeed(id)) throw new HttpError(404, 'this playlist has no trailer feed');
    const r = await feeds.run(id);
    sendJson(res, 200, { ...r, trailers: store.getTrailerFeed(id) });
    return true;
  }
  if (method === 'DELETE') { store.deleteTrailerFeed(id); sendJson(res, 200, { trailers: null }); return true; }
  if (method !== 'PUT') throw new HttpError(405, 'method not allowed');
  let settings;
  try { settings = validateFeed(await readJson(req), new Date((d.now ?? Date.now)()).getUTCFullYear()); }
  catch (e) { throw e instanceof HttpError ? e : new HttpError(400, e instanceof Error ? e.message : String(e)); }
  const feed = store.setTrailerFeed(id, settings);
  void feeds.run(id);   // fill or re-pick now; the page polls for progress
  sendJson(res, 200, { trailers: feed });
  return true;
}
