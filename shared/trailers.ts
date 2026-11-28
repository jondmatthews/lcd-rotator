// Movie trailer feeds (Plan 3e): the rules a playlist's TMDB feed follows, kept pure so they can be tested
// without TMDB, a database or a clock. The server does the fetching, queueing and deleting.
import { YT_VIDEO_ID_RE } from './youtube.ts';

/** toYear null: "present", the range moves forward with the calendar. */
export interface FeedRange { fromYear: number; toYear: number | null }
export interface TrailerFeedSettings extends FeedRange { poolSize: number; swapsPerDay: number }
export interface TrailerFeed extends TrailerFeedSettings {
  playlistId: string;
  lastRunAt: number | null;
  lastError: string | null;
}

export const FEED_DEFAULTS = { poolSize: 20, swapsPerDay: 5 } as const;
export const YEAR_MIN = 1900;
export const POOL_MAX = 50;
/** Movies already out longer than this need TMDB votes to count; newer ones don't have many yet. */
export const RECENT_DAYS = 60;
export const MIN_VOTES = 100;
/** "Present" includes movies announced up to this far ahead. */
export const UPCOMING_YEARS = 2;

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Check a feed's settings; messages are written for the control page. */
export function validateFeed(raw: unknown, thisYear: number): TrailerFeedSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('trailer settings must be an object');
  const r = raw as Record<string, unknown>;
  const maxYear = thisYear + 2;
  const year = (v: unknown, what: string) => {
    if (!isInt(v)) throw new Error(`${what} must be a whole year`);
    if (v < YEAR_MIN || v > maxYear) throw new Error(`years run from ${YEAR_MIN} to ${maxYear}`);
    return v;
  };
  const fromYear = year(r.fromYear, 'From');
  if (!('toYear' in r)) throw new Error('To year is missing (null means present)');
  const toYear = r.toYear === null ? null : year(r.toYear, 'To');
  if (toYear !== null && toYear < fromYear) throw new Error("the To year can't be before the From year");
  if (!isInt(r.poolSize) || r.poolSize < 1 || r.poolSize > POOL_MAX) throw new Error(`keep 1 to ${POOL_MAX} trailers`);
  if (!isInt(r.swapsPerDay) || r.swapsPerDay < 0 || r.swapsPerDay > r.poolSize) throw new Error(`swap 0 to ${r.poolSize} a day`);
  return { fromYear, toYear, poolSize: r.poolSize, swapsPerDay: r.swapsPerDay };
}

/** New trailers matter: present, or a range reaching this year or later. */
export const isFresh = (f: FeedRange, thisYear: number): boolean => f.toYear === null || f.toYear >= thisYear;

/** A movie's release date (YYYY-MM-DD) falls in the feed's years. */
export function yearInFeed(releaseDate: string, f: FeedRange): boolean {
  const y = Number(releaseDate.slice(0, 4));
  return /^\d{4}-/.test(releaseDate) && y >= f.fromYear && (f.toYear === null || y <= f.toYear);
}

export interface DateRange { gte: string; lte: string; minVotes: number | null }
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const dayStart = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/**
 * The TMDB release-date windows to ask for: established movies (with a vote minimum, so a decade isn't
 * padded with obscure titles), the last RECENT_DAYS (few votes yet) and upcoming ones (none yet).
 */
export function discoverRanges(f: FeedRange, now: Date): DateRange[] {
  const today = dayStart(now);
  const from = Date.UTC(f.fromYear, 0, 1);
  const to = f.toYear === null
    ? Date.UTC(now.getUTCFullYear() + UPCOMING_YEARS, now.getUTCMonth(), now.getUTCDate())
    : Date.UTC(f.toYear, 11, 31);
  const cutoff = today - RECENT_DAYS * DAY;
  const out: DateRange[] = [];
  const add = (gte: number, lte: number, minVotes: number | null) => { if (gte <= lte) out.push({ gte: iso(gte), lte: iso(lte), minVotes }); };
  add(from, Math.min(to, cutoff), MIN_VOTES);
  add(Math.max(from, cutoff + DAY), Math.min(to, today), null);
  add(Math.max(from, today + DAY), to, null);
  return out;
}

export interface Candidate { id: number; title: string; releaseDate: string; popularity: number }
export interface MovieHistory { lastAddedAt: number; bad: boolean }

/**
 * The order to try movies in. Never-added movies first (fresh: most popular first, so new trailers lead;
 * past: shuffled, for variety), then the rest, least recently added first. Movies in the playlist now,
 * or marked bad, are left out.
 */
export function pickOrder(cands: Candidate[], o: { fresh: boolean; inPlaylist: Set<number>; history: Map<number, MovieHistory>; rand: () => number }): Candidate[] {
  const open = cands.filter((m) => !o.inPlaylist.has(m.id) && !o.history.get(m.id)?.bad);
  const unseen = open.filter((m) => !o.history.has(m.id));
  const seen = open.filter((m) => o.history.has(m.id)).sort((a, b) => o.history.get(a.id)!.lastAddedAt - o.history.get(b.id)!.lastAddedAt);
  if (o.fresh) unseen.sort((a, b) => b.popularity - a.popularity);
  else for (let i = unseen.length - 1; i > 0; i--) {
    const j = Math.floor(o.rand() * (i + 1));
    [unseen[i], unseen[j]] = [unseen[j]!, unseen[i]!];
  }
  return [...unseen, ...seen];
}

/**
 * How many movies a run adds: enough to fill the pool (counting only trailers still in range), and the
 * daily swaps less what the feed already added in the last 24 h, so Refresh now, re-saving or retries
 * never add more than the daily number.
 */
export const picksWanted = (f: { poolSize: number; swapsPerDay: number }, activeInRange: number, addedLastDay: number): number =>
  Math.max(0, f.poolSize - activeInRange, f.swapsPerDay - addedLastDay);

export interface TmdbVideo { key: string; site: string; type: string; official: boolean; published_at: string }

/** The movie's trailer: a YouTube Trailer (a Teaser only if there's none), official first, newest first. Keys that failed for good are skipped. */
export function chooseTrailer(videos: TmdbVideo[], badKeys: ReadonlySet<string> = new Set()): TmdbVideo | null {
  const yt = videos.filter((v) => v.site === 'YouTube' && YT_VIDEO_ID_RE.test(v.key) && !badKeys.has(v.key));
  const of = (type: string) => yt.filter((v) => v.type === type)
    .sort((a, b) => Number(b.official) - Number(a.official) || Date.parse(b.published_at) - Date.parse(a.published_at));
  return of('Trailer')[0] ?? of('Teaser')[0] ?? null;
}

/**
 * A video the feed added. playable: it has a converted file; failed: its download or conversion failed (error
 * says why); inRange: its movie is within the feed's years; trailerKey: the YouTube video it came from.
 */
export interface FeedVideo {
  id: string; movieId: number; createdAt: number; playable: boolean; failed: boolean; inRange: boolean;
  trailerKey: string | null; error: string | null;
}

/** A download that will fail the same way every time (so that trailer is never tried again). Restarts, network
 *  trouble and YouTube's bot check are not: those trailers can come back. */
export function isPermanentFailure(error: string | null): boolean {
  return error !== null && /video unavailable|private video|has been removed|account .*terminated|confirm your age|age[- ]restricted|not made this video available|not available in your country|copyright/i.test(error);
}

/**
 * What to delete: failed videos (a permanent failure marks that trailer bad), an older video of a movie once a
 * newer one plays, and playable ones beyond the pool size: out-of-range ones first, then the oldest. Videos
 * still downloading/converting stay, so the pool never empties during a swap or a change of years.
 */
export function trimPlan(videos: FeedVideo[], poolSize: number): { remove: string[]; badKeys: { movieId: number; key: string }[] } {
  const remove: string[] = [];
  const badKeys: { movieId: number; key: string }[] = [];
  for (const v of videos) if (v.failed) {
    remove.push(v.id);
    if (v.trailerKey && isPermanentFailure(v.error)) badKeys.push({ movieId: v.movieId, key: v.trailerKey });
  }
  let live = videos.filter((v) => !v.failed);
  const newestPlayable = new Map<number, number>();
  for (const v of live) if (v.playable) newestPlayable.set(v.movieId, Math.max(newestPlayable.get(v.movieId) ?? -Infinity, v.createdAt));
  for (const v of live) {
    const n = newestPlayable.get(v.movieId);
    if (n !== undefined && v.createdAt < n) remove.push(v.id);
  }
  live = live.filter((v) => !remove.includes(v.id));
  const playable = live.filter((v) => v.playable).sort((a, b) => Number(a.inRange) - Number(b.inRange) || a.createdAt - b.createdAt);
  for (const v of playable.slice(0, Math.max(0, playable.length - poolSize))) remove.push(v.id);
  return { remove, badKeys };
}
