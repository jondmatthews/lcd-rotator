// Trailer feeds at work (Plan 3e): once a day each feed asks TMDB for movies in its years, queues trailers
// through the ordinary YouTube download queue, and every 10 minutes trims what's no longer wanted. Only
// videos the feed tagged are ever removed.
import type { Store } from './store.ts';
import type { VideoJobs } from './video-jobs.ts';
import { TmdbError, type Tmdb } from './tmdb.ts';
import {
  chooseTrailer, discoverRanges, isFresh, pickOrder, picksWanted, trimPlan, yearInFeed, type Candidate, type FeedRange,
} from '../shared/trailers.ts';

const HOUR = 3_600_000;
export const FEED_RUN_EVERY_MS = 24 * HOUR;
export const FEED_RETRY_MS = HOUR;
export const FEED_TICK_MS = 10 * 60_000;
/** A movie with no usable trailer is looked at again after this long (upcoming ones get trailers later). */
export const NO_TRAILER_RECHECK_MS = 3 * 24 * HOUR;
const PAGES_PER_RANGE = 5;
export const NO_KEY = 'Add a TMDB key in Settings';

export interface RunResult { added: number; error: string | null }
export interface TrailerFeeds {
  /** Fetch and queue now (shares a run already in progress for this playlist). */
  run(playlistId: string): Promise<RunResult>;
  /** Remove failed, superseded and surplus feed videos (all feeds, or one). No network. */
  trim(playlistId?: string): void;
  /** Trim everything, then run feeds that are due. Never throws: failures are logged. */
  tick(): Promise<void>;
  start(): void;
  close(): void;
}

const watchUrl = (key: string) => `https://www.youtube.com/watch?v=${key}`;
const titleOf = (m: Candidate) => (/^\d{4}/.test(m.releaseDate) ? `${m.title} (${m.releaseDate.slice(0, 4)})` : m.title);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createTrailerFeeds(o: {
  store: Store;
  jobs: Pick<VideoJobs, 'addYoutube' | 'remove'>;
  tmdb: Tmdb;
  now?: () => number;
  rand?: () => number;
  log?: (msg: string) => void;
}): TrailerFeeds {
  const { store, jobs, tmdb } = o;
  const now = o.now ?? Date.now;
  const rand = o.rand ?? Math.random;
  const log = o.log ?? ((m: string) => console.log(m));
  const running = new Map<string, Promise<RunResult>>();
  let interval: ReturnType<typeof setInterval> | null = null;
  let firstTick: ReturnType<typeof setTimeout> | null = null;
  let ticking = false;

  async function candidates(key: string, f: FeedRange, today: Date): Promise<Candidate[]> {
    const byId = new Map<number, Candidate>();
    for (const range of discoverRanges(f, today)) {
      for (let page = 1; page <= PAGES_PER_RANGE; page++) {
        const r = await tmdb.discover(key, range, page);
        for (const m of r.results) if (yearInFeed(m.releaseDate, f)) byId.set(m.id, m);
        if (page >= r.totalPages) break;
      }
    }
    return [...byId.values()].sort((a, b) => b.popularity - a.popularity);
  }

  /** A movie's trailer, or null. One movie TMDB can't answer for (404, 5xx) is skipped, not the whole run. */
  async function trailerOf(key: string, movieId: number, badKeys: ReadonlySet<string>) {
    try { return { trailer: chooseTrailer(await tmdb.videos(key, movieId), badKeys), skipped: false }; }
    catch (e) {
      if (e instanceof TmdbError && e.kind === 'http') return { trailer: null, skipped: true };
      throw e;
    }
  }

  async function runOnce(playlistId: string): Promise<RunResult> {
    const feed = store.getTrailerFeed(playlistId);
    if (!feed) return { added: 0, error: 'this playlist has no trailer feed' };
    const at = now();
    const key = store.tmdbKey();
    if (!key) { store.setFeedRun(playlistId, { at, error: NO_KEY }); return { added: 0, error: NO_KEY }; }
    const today = new Date(at);
    let added = 0;
    try {
      const cands = await candidates(key, feed, today);
      const mine = store.feedVideos(playlistId);
      const history = store.movieHistory(playlistId, at);
      const badKeys = store.badKeys(playlistId);
      const fresh = isFresh(feed, today.getUTCFullYear());
      // Out-of-range trailers (the years changed) don't count toward the pool: trim drops them as the new ones are ready.
      const activeInRange = mine.filter((v) => !v.failed && yearInFeed(v.releaseDate, feed)).length;
      const wanted = picksWanted(feed, activeInRange, store.addedSince(playlistId, at - FEED_RUN_EVERY_MS));
      const order = pickOrder(cands, { fresh, inPlaylist: new Set(mine.map((v) => v.movieId)), history, rand });
      const queue = (m: Candidate, trailerKey: string) => {
        const v = jobs.addYoutube(watchUrl(trailerKey), playlistId, titleOf(m));
        store.noteMovieAdded(playlistId, m, at);
        store.tagTrailer(v.id, m.id);
      };
      let lookups = 0;
      for (const m of order) {
        if (added >= wanted || lookups >= wanted * 3 + 10) break;
        lookups++;
        const { trailer, skipped } = await trailerOf(key, m.id, badKeys);
        if (skipped) continue;
        if (!trailer) { store.markNoTrailer(playlistId, m.id, at + NO_TRAILER_RECHECK_MS); continue; }
        queue(m, trailer.key);
        added++;
      }
      // New trailers matter: a movie in the pool with a newer trailer gets it (trim drops the old one once it plays).
      if (fresh) {
        const byMovie = new Map<number, string[]>();
        for (const v of mine) if (!v.failed && v.trailerKey) byMovie.set(v.movieId, [...(byMovie.get(v.movieId) ?? []), v.trailerKey]);
        const info = new Map(cands.map((m) => [m.id, m]));
        for (const [movieId, keys] of byMovie) {
          const m = info.get(movieId);
          if (!m) continue;
          const { trailer } = await trailerOf(key, movieId, badKeys);
          if (trailer && !keys.includes(trailer.key)) { queue(m, trailer.key); added++; }
        }
      }
      store.setFeedRun(playlistId, { at, error: null });
      if (added) log(`trailers: ${added} queued for playlist ${playlistId}`);
      return { added, error: null };
    } catch (e) {
      const error = e instanceof TmdbError ? e.message : `trailer update failed: ${errText(e)}`;
      if (store.getTrailerFeed(playlistId)) store.setFeedRun(playlistId, { at, error });
      log(`trailers: ${error} (playlist ${playlistId})`);
      return { added, error };
    }
  }

  const feeds: TrailerFeeds = {
    run(playlistId) {
      const inFlight = running.get(playlistId);
      if (inFlight) return inFlight;
      const p = runOnce(playlistId).finally(() => running.delete(playlistId));
      running.set(playlistId, p);
      return p;
    },
    trim(playlistId) {
      for (const f of store.listTrailerFeeds()) {
        if (playlistId !== undefined && f.playlistId !== playlistId) continue;
        const vids = store.feedVideos(f.playlistId).map((v) => ({ ...v, inRange: yearInFeed(v.releaseDate, f) }));
        const plan = trimPlan(vids, f.poolSize);
        for (const b of plan.badKeys) store.markKeyBad(f.playlistId, b.key);
        for (const id of plan.remove) jobs.remove(id);
      }
    },
    async tick() {
      if (ticking) return;
      ticking = true;
      try {
        feeds.trim();
        if (!store.tmdbKey()) return;
        for (const f of store.listTrailerFeeds()) {
          const since = f.lastRunAt === null || f.lastError === NO_KEY ? Infinity : now() - f.lastRunAt;
          if (since >= (f.lastError ? FEED_RETRY_MS : FEED_RUN_EVERY_MS)) await feeds.run(f.playlistId);
        }
      } catch (e) {
        log(`trailers: check failed: ${errText(e)}`);
      } finally { ticking = false; }
    },
    start() {
      if (interval) return;
      interval = setInterval(() => { void feeds.tick(); }, FEED_TICK_MS);
      interval.unref?.();
      firstTick = setTimeout(() => { firstTick = null; void feeds.tick(); }, 30_000);
      firstTick.unref?.();
    },
    close() {
      if (interval) clearInterval(interval);
      if (firstTick) clearTimeout(firstTick);
      interval = null;
      firstTick = null;
    },
  };
  return feeds;
}
