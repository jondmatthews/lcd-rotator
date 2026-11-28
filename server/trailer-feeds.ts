// Trailer feeds at work (Plan 3e): once a day each feed asks TMDB for movies in its years, queues trailers
// through the ordinary YouTube download queue, and every 10 minutes trims what's no longer wanted. Only
// videos the feed tagged are ever removed.
import type { Store } from './store.ts';
import type { VideoJobs } from './video-jobs.ts';
import { TmdbError, type Tmdb } from './tmdb.ts';
import { youtubeVideoId } from '../shared/youtube.ts';
import {
  chooseTrailer, discoverRanges, isFresh, pickOrder, picksWanted, trimPlan, yearInFeed, type Candidate,
} from '../shared/trailers.ts';

export const FEED_RUN_EVERY_MS = 24 * 3_600_000;
export const FEED_RETRY_MS = 3_600_000;
export const FEED_TICK_MS = 10 * 60_000;
const PAGES_PER_RANGE = 5;
export const NO_KEY = 'Add a TMDB key in Settings';

export interface RunResult { added: number; error: string | null }
export interface TrailerFeeds {
  /** Fetch and queue now (shares a run already in progress for this playlist). */
  run(playlistId: string): Promise<RunResult>;
  /** Remove failed, superseded and surplus feed videos (all feeds, or one). No network. */
  trim(playlistId?: string): void;
  /** Trim everything, then run feeds that are due. */
  tick(): Promise<void>;
  start(): void;
  close(): void;
}

const watchUrl = (key: string) => `https://www.youtube.com/watch?v=${key}`;
const titleOf = (m: Candidate) => (/^\d{4}/.test(m.releaseDate) ? `${m.title} (${m.releaseDate.slice(0, 4)})` : m.title);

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
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;

  async function candidates(key: string, f: { fromYear: number; toYear: number | null }, today: Date): Promise<Candidate[]> {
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
      // Years changed: the feed's trailers outside them go.
      for (const v of store.feedVideos(playlistId)) if (!yearInFeed(v.releaseDate, feed)) jobs.remove(v.id);
      const mine = store.feedVideos(playlistId);
      const history = store.movieHistory(playlistId);
      const fresh = isFresh(feed, today.getUTCFullYear());
      const wanted = picksWanted(feed, mine.filter((v) => !v.failed).length);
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
        const t = chooseTrailer(await tmdb.videos(key, m.id));
        if (!t) { store.markMovieBad(playlistId, m.id); continue; }
        queue(m, t.key);
        added++;
      }
      // New trailers matter: a movie in the pool with a newer trailer gets it (trim drops the old one later).
      if (fresh) {
        const byMovie = new Map<number, string[]>();
        for (const v of mine) {
          const k = youtubeVideoId(store.getVideo(v.id)?.sourceUrl ?? '');
          if (k && !v.failed) byMovie.set(v.movieId, [...(byMovie.get(v.movieId) ?? []), k]);
        }
        const info = new Map(cands.map((m) => [m.id, m]));
        for (const [movieId, keys] of byMovie) {
          const m = info.get(movieId);
          if (!m || history.get(movieId)?.bad) continue;
          const t = chooseTrailer(await tmdb.videos(key, movieId));
          if (t && !keys.includes(t.key)) { queue(m, t.key); added++; }
        }
      }
      store.setFeedRun(playlistId, { at, error: null });
      if (added) log(`trailers: ${added} queued for playlist ${playlistId}`);
      return { added, error: null };
    } catch (e) {
      const error = e instanceof TmdbError ? e.message : `trailer update failed: ${e instanceof Error ? e.message : String(e)}`;
      store.setFeedRun(playlistId, { at, error });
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
        const plan = trimPlan(store.feedVideos(f.playlistId), f.poolSize);
        for (const m of plan.bad) store.markMovieBad(f.playlistId, m);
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
          const since = f.lastRunAt === null ? Infinity : now() - f.lastRunAt;
          if (since >= (f.lastError ? FEED_RETRY_MS : FEED_RUN_EVERY_MS)) await feeds.run(f.playlistId);
        }
      } finally { ticking = false; }
    },
    start() {
      if (timer) return;
      timer = setInterval(() => { void feeds.tick(); }, FEED_TICK_MS);
      timer.unref?.();
      setTimeout(() => { void feeds.tick(); }, 30_000).unref?.();
    },
    close() { if (timer) clearInterval(timer); timer = null; },
  };
  return feeds;
}
