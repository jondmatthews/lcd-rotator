// Trailer feeds in the store (Plan 3e): the TMDB key, each playlist's feed settings, which movies a feed has
// added (and which have no usable trailer), and the tag that marks a video as the feed's.
import type { DatabaseSync } from 'node:sqlite';
import type { MovieHistory, TrailerFeed, TrailerFeedSettings } from '../shared/trailers.ts';
import { youtubeVideoId } from '../shared/youtube.ts';

/** A feed video as stored; the runner adds whether it is in range. */
export interface StoredFeedVideo {
  id: string; movieId: number; createdAt: number; playable: boolean; failed: boolean; error: string | null;
  trailerKey: string | null; releaseDate: string;
}

export interface TrailerStore {
  /** Server-only: never part of the display config or any GET response. */
  tmdbKey(): string | null;
  setTmdbKey(key: string | null): void;
  getTrailerFeed(playlistId: string): TrailerFeed | null;
  listTrailerFeeds(): TrailerFeed[];
  /** Settings must already be validated. Keeps the last run. StoreMissing for an unknown playlist. */
  setTrailerFeed(playlistId: string, s: TrailerFeedSettings): TrailerFeed;
  /** Turns the feed off. Its videos keep their tags and the history stays, so turning it on again carries on
   *  with the same trailers instead of downloading them again. */
  deleteTrailerFeed(playlistId: string): void;
  /** The playlist is gone: its feed, movie history and bad keys go too. */
  forgetTrailerPlaylist(playlistId: string): void;
  setFeedRun(playlistId: string, r: { at: number; error: string | null }): void;
  /** The feed's own videos in this playlist (tagged with a movie), oldest first. */
  feedVideos(playlistId: string): StoredFeedVideo[];
  tagTrailer(videoId: string, movieId: number): void;
  /** The video is no longer the feed's (moved to another playlist). */
  untagTrailer(videoId: string): void;
  /** Which feed movie a video is, or null for an ordinary video. */
  videoMovie(videoId: string): { playlistId: string; movieId: number } | null;
  /** bad: deleted by hand, or no trailer as of the last look (until `noTrailerUntil`). */
  movieHistory(playlistId: string, now: number): Map<number, MovieHistory>;
  noteMovieAdded(playlistId: string, m: { id: number; title: string; releaseDate: string }, at: number): void;
  /** How many trailers the feed added after `since` (counts toward the daily swaps). */
  addedSince(playlistId: string, since: number): number;
  /** No usable trailer yet: look again after `until`. */
  markNoTrailer(playlistId: string, movieId: number, until: number): void;
  /** Deleted by hand: never picked again. */
  banMovie(playlistId: string, movieId: number): void;
  /** A YouTube video that failed for good (unavailable, private…): never tried again. */
  markKeyBad(playlistId: string, key: string): void;
  badKeys(playlistId: string): Set<string>;
}

export function trailerTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trailer_feeds (
      playlist_id TEXT PRIMARY KEY, from_year INTEGER NOT NULL, to_year INTEGER,
      pool_size INTEGER NOT NULL, swaps_per_day INTEGER NOT NULL, last_run_at INTEGER, last_error TEXT
    );
    CREATE TABLE IF NOT EXISTS trailer_movies (
      playlist_id TEXT NOT NULL, movie_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', release_date TEXT NOT NULL DEFAULT '',
      last_added_at INTEGER NOT NULL DEFAULT 0, banned INTEGER NOT NULL DEFAULT 0, no_trailer_until INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (playlist_id, movie_id)
    );
    CREATE TABLE IF NOT EXISTS trailer_bad_keys (playlist_id TEXT NOT NULL, yt_key TEXT NOT NULL, PRIMARY KEY (playlist_id, yt_key));
  `);
  const cols = (db.prepare('PRAGMA table_info(videos)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('tmdb_movie_id')) db.exec('ALTER TABLE videos ADD COLUMN tmdb_movie_id INTEGER');
}

interface FeedRow { playlist_id: string; from_year: number; to_year: number | null; pool_size: number; swaps_per_day: number; last_run_at: number | null; last_error: string | null }
const toFeed = (r: FeedRow): TrailerFeed => ({
  playlistId: r.playlist_id, fromYear: r.from_year, toYear: r.to_year, poolSize: r.pool_size, swapsPerDay: r.swaps_per_day,
  lastRunAt: r.last_run_at, lastError: r.last_error,
});

export function trailerMethods(db: DatabaseSync, d: {
  meta(key: string): string | undefined;
  putMeta(key: string, value: string): void;
  deleteMeta(key: string): void;
  missing(m: string): Error;
}): TrailerStore {
  const one = db.prepare('SELECT * FROM trailer_feeds WHERE playlist_id = ?');
  const hasPlaylist = db.prepare('SELECT 1 FROM playlists WHERE id = ?');
  return {
    tmdbKey: () => d.meta('tmdbKey') ?? null,
    setTmdbKey(key) { if (key === null) d.deleteMeta('tmdbKey'); else d.putMeta('tmdbKey', key); },
    getTrailerFeed(id) {
      const r = one.get(id) as FeedRow | undefined;
      return r ? toFeed(r) : null;
    },
    listTrailerFeeds: () => (db.prepare('SELECT * FROM trailer_feeds ORDER BY rowid').all() as unknown as FeedRow[]).map(toFeed),
    setTrailerFeed(id, s) {
      if (!hasPlaylist.get(id)) throw d.missing(`no playlist "${id}"`);
      db.prepare(`INSERT INTO trailer_feeds (playlist_id, from_year, to_year, pool_size, swaps_per_day) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(playlist_id) DO UPDATE SET from_year = excluded.from_year, to_year = excluded.to_year,
          pool_size = excluded.pool_size, swaps_per_day = excluded.swaps_per_day`)
        .run(id, s.fromYear, s.toYear, s.poolSize, s.swapsPerDay);
      return toFeed(one.get(id) as unknown as FeedRow);
    },
    deleteTrailerFeed(id) { db.prepare('DELETE FROM trailer_feeds WHERE playlist_id = ?').run(id); },
    forgetTrailerPlaylist(id) {
      for (const t of ['trailer_feeds', 'trailer_movies', 'trailer_bad_keys']) db.prepare(`DELETE FROM ${t} WHERE playlist_id = ?`).run(id);
    },
    setFeedRun(id, r) { db.prepare('UPDATE trailer_feeds SET last_run_at = ?, last_error = ? WHERE playlist_id = ?').run(r.at, r.error, id); },
    feedVideos(id) {
      const rows = db.prepare(`SELECT v.id, v.tmdb_movie_id AS movie_id, v.created_at, v.file, v.status, v.error, v.source_url, COALESCE(m.release_date, '') AS release_date
        FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
        LEFT JOIN trailer_movies m ON m.playlist_id = pi.playlist_id AND m.movie_id = v.tmdb_movie_id
        WHERE pi.playlist_id = ? AND v.tmdb_movie_id IS NOT NULL ORDER BY v.created_at, v.rowid`).all(id) as
        { id: string; movie_id: number; created_at: number; file: string | null; status: string; error: string | null; source_url: string | null; release_date: string }[];
      return rows.map((r) => ({ id: r.id, movieId: r.movie_id, createdAt: r.created_at, playable: r.file !== null, failed: r.status === 'failed',
        error: r.error, trailerKey: r.source_url ? youtubeVideoId(r.source_url) : null, releaseDate: r.release_date }));
    },
    tagTrailer(videoId, movieId) { db.prepare('UPDATE videos SET tmdb_movie_id = ? WHERE id = ?').run(movieId, videoId); },
    untagTrailer(videoId) { db.prepare('UPDATE videos SET tmdb_movie_id = NULL WHERE id = ?').run(videoId); },
    videoMovie(videoId) {
      const r = db.prepare(`SELECT pi.playlist_id, v.tmdb_movie_id FROM videos v JOIN playlist_items pi ON pi.video_id = v.id
        WHERE v.id = ? AND v.tmdb_movie_id IS NOT NULL`).get(videoId) as { playlist_id: string; tmdb_movie_id: number } | undefined;
      return r ? { playlistId: r.playlist_id, movieId: r.tmdb_movie_id } : null;
    },
    movieHistory(id, now) {
      const rows = db.prepare('SELECT movie_id, last_added_at, banned, no_trailer_until FROM trailer_movies WHERE playlist_id = ?').all(id) as
        { movie_id: number; last_added_at: number; banned: number; no_trailer_until: number }[];
      return new Map(rows.map((r) => [r.movie_id, { lastAddedAt: r.last_added_at, bad: r.banned === 1 || r.no_trailer_until > now }]));
    },
    addedSince(id, since) {
      return (db.prepare('SELECT COUNT(*) AS n FROM trailer_movies WHERE playlist_id = ? AND last_added_at > ?').get(id, since) as { n: number }).n;
    },
    noteMovieAdded(id, m, at) {
      db.prepare(`INSERT INTO trailer_movies (playlist_id, movie_id, title, release_date, last_added_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(playlist_id, movie_id) DO UPDATE SET title = excluded.title, release_date = excluded.release_date, last_added_at = excluded.last_added_at`)
        .run(id, m.id, m.title, m.releaseDate, at);
    },
    markNoTrailer(id, movieId, until) {
      db.prepare(`INSERT INTO trailer_movies (playlist_id, movie_id, no_trailer_until) VALUES (?, ?, ?)
        ON CONFLICT(playlist_id, movie_id) DO UPDATE SET no_trailer_until = excluded.no_trailer_until`).run(id, movieId, until);
    },
    banMovie(id, movieId) {
      db.prepare(`INSERT INTO trailer_movies (playlist_id, movie_id, banned) VALUES (?, ?, 1)
        ON CONFLICT(playlist_id, movie_id) DO UPDATE SET banned = 1`).run(id, movieId);
    },
    markKeyBad(id, key) { db.prepare('INSERT OR IGNORE INTO trailer_bad_keys (playlist_id, yt_key) VALUES (?, ?)').run(id, key); },
    badKeys(id) {
      return new Set((db.prepare('SELECT yt_key FROM trailer_bad_keys WHERE playlist_id = ?').all(id) as { yt_key: string }[]).map((r) => r.yt_key));
    },
  };
}
