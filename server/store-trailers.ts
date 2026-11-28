// Trailer feeds in the store (Plan 3e): the TMDB key, each playlist's feed settings, which movies a feed has
// added (and which have no usable trailer), and the tag that marks a video as the feed's.
import type { DatabaseSync } from 'node:sqlite';
import type { FeedVideo, MovieHistory, TrailerFeed, TrailerFeedSettings } from '../shared/trailers.ts';

export interface StoredFeedVideo extends FeedVideo { releaseDate: string }

export interface TrailerStore {
  /** Server-only: never part of the display config or any GET response. */
  tmdbKey(): string | null;
  setTmdbKey(key: string | null): void;
  getTrailerFeed(playlistId: string): TrailerFeed | null;
  listTrailerFeeds(): TrailerFeed[];
  /** Settings must already be validated. Keeps the last run. StoreMissing for an unknown playlist. */
  setTrailerFeed(playlistId: string, s: TrailerFeedSettings): TrailerFeed;
  /** Turns the feed off; its videos stay as ordinary videos. Also forgets its movie history. */
  deleteTrailerFeed(playlistId: string): void;
  setFeedRun(playlistId: string, r: { at: number; error: string | null }): void;
  /** The feed's own videos in this playlist (tagged with a movie), oldest first. */
  feedVideos(playlistId: string): StoredFeedVideo[];
  tagTrailer(videoId: string, movieId: number): void;
  movieHistory(playlistId: string): Map<number, MovieHistory>;
  noteMovieAdded(playlistId: string, m: { id: number; title: string; releaseDate: string }, at: number): void;
  markMovieBad(playlistId: string, movieId: number): void;
}

export function trailerTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS trailer_feeds (
      playlist_id TEXT PRIMARY KEY, from_year INTEGER NOT NULL, to_year INTEGER,
      pool_size INTEGER NOT NULL, swaps_per_day INTEGER NOT NULL, last_run_at INTEGER, last_error TEXT
    );
    CREATE TABLE IF NOT EXISTS trailer_movies (
      playlist_id TEXT NOT NULL, movie_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', release_date TEXT NOT NULL DEFAULT '',
      last_added_at INTEGER NOT NULL DEFAULT 0, bad INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (playlist_id, movie_id)
    );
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
    deleteTrailerFeed(id) {
      db.prepare('UPDATE videos SET tmdb_movie_id = NULL WHERE id IN (SELECT video_id FROM playlist_items WHERE playlist_id = ?)').run(id);
      db.prepare('DELETE FROM trailer_feeds WHERE playlist_id = ?').run(id);
      db.prepare('DELETE FROM trailer_movies WHERE playlist_id = ?').run(id);
    },
    setFeedRun(id, r) { db.prepare('UPDATE trailer_feeds SET last_run_at = ?, last_error = ? WHERE playlist_id = ?').run(r.at, r.error, id); },
    feedVideos(id) {
      const rows = db.prepare(`SELECT v.id, v.tmdb_movie_id AS movie_id, v.created_at, v.file, v.status, COALESCE(m.release_date, '') AS release_date
        FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
        LEFT JOIN trailer_movies m ON m.playlist_id = pi.playlist_id AND m.movie_id = v.tmdb_movie_id
        WHERE pi.playlist_id = ? AND v.tmdb_movie_id IS NOT NULL ORDER BY v.created_at, v.rowid`).all(id) as
        { id: string; movie_id: number; created_at: number; file: string | null; status: string; release_date: string }[];
      return rows.map((r) => ({ id: r.id, movieId: r.movie_id, createdAt: r.created_at, playable: r.file !== null, failed: r.status === 'failed', releaseDate: r.release_date }));
    },
    tagTrailer(videoId, movieId) { db.prepare('UPDATE videos SET tmdb_movie_id = ? WHERE id = ?').run(movieId, videoId); },
    movieHistory(id) {
      const rows = db.prepare('SELECT movie_id, last_added_at, bad FROM trailer_movies WHERE playlist_id = ?').all(id) as { movie_id: number; last_added_at: number; bad: number }[];
      return new Map(rows.map((r) => [r.movie_id, { lastAddedAt: r.last_added_at, bad: r.bad === 1 }]));
    },
    noteMovieAdded(id, m, at) {
      db.prepare(`INSERT INTO trailer_movies (playlist_id, movie_id, title, release_date, last_added_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(playlist_id, movie_id) DO UPDATE SET title = excluded.title, release_date = excluded.release_date, last_added_at = excluded.last_added_at`)
        .run(id, m.id, m.title, m.releaseDate, at);
    },
    markMovieBad(id, movieId) {
      db.prepare(`INSERT INTO trailer_movies (playlist_id, movie_id, bad) VALUES (?, ?, 1)
        ON CONFLICT(playlist_id, movie_id) DO UPDATE SET bad = 1`).run(id, movieId);
    },
  };
}
