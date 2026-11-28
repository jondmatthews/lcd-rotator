// Videos and playlists in the database. Wired into openStore (server/store.ts), which owns the connection.
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PlayItem, Playlist, PlayMode } from '../shared/protocol.ts';
import { PLAY_DEFAULTS, validateVideoPatch, type VideoFit, type VideoInfo, type VideoStatus } from '../shared/videos.ts';

/** The one playlist for now; more can be added later without changing the tables. */
export const MAIN_PLAYLIST = { id: 'main', name: 'Main' } as const;

export interface VideoStore {
  /** Into the given playlist (default Main), at the end. */
  addVideo(v: { title: string; source: 'upload' | 'youtube'; sourceUrl: string | null; playlistId?: string }): VideoInfo;
  getVideo(id: string): VideoInfo | null;
  /** One playlist's videos in order; with no id, every video (playlist by playlist). */
  listVideos(playlistId?: string): VideoInfo[];
  listPlaylists(): { id: string; name: string; count: number }[];
  createPlaylist(name: string): { id: string; name: string };
  /** A name createPlaylist will take: `base` trimmed and cut to fit, with " (2)", " (3)"… on a clash. */
  freePlaylistName(base: string): string;
  renamePlaylist(id: string, name: string): void;
  /** Removes the playlist and its videos' rows (not Main). Returns those videos' ids so the caller can delete files. */
  deletePlaylist(id: string): string[];
  /** Move a video to the end of another playlist. */
  moveVideo(videoId: string, playlistId: string): void;
  playlistOf(videoId: string): string | null;
  /** Job state and progress. Never bumps the config version. */
  setVideoJob(id: string, s: { status: VideoStatus; progress?: number; error?: string | null }): void;
  /** A new converted file. Returns the files it replaces. Bumps the config version. */
  setVideoOutput(id: string, o: { file: string; poster: string; durationSec: number; width: number; height: number; bytes: number }):
    { previous: { file: string | null; poster: string | null } };
  setVideoTitle(id: string, title: string): void;
  /** Title, framing and play settings (validated). `refit`: the framing changed, so the video needs re-converting. */
  patchVideo(id: string, patch: unknown): { video: VideoInfo; refit: boolean };
  deleteVideo(id: string): VideoInfo;
  playlistVersion(): number;
  setPlaylistOrder(playlistId: string, videoIds: string[], expectedVersion: number): void;
  /** For DisplayConfig: playable videos only. */
  playlists(): Playlist[];
}

interface Deps {
  tx(fn: () => void): void;
  bump(): void;
  meta(key: string): string | undefined;
  putMeta(key: string, value: string): void;
  errors: { StoreError: new (m: string) => Error; StoreConflict: new (m: string) => Error; StoreMissing: new (m: string) => Error };
}

export function videoTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, source TEXT NOT NULL, source_url TEXT,
      status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, error TEXT,
      duration_sec REAL, width INTEGER, height INTEGER, file TEXT, poster TEXT, bytes INTEGER NOT NULL DEFAULT 0,
      fit TEXT NOT NULL DEFAULT 'whole',
      mode TEXT NOT NULL, start_sec REAL NOT NULL, end_sec REAL, play_sec INTEGER NOT NULL, random INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS playlist_items (
      playlist_id TEXT NOT NULL, video_id TEXT NOT NULL, position INTEGER NOT NULL,
      PRIMARY KEY (playlist_id, video_id)
    );
  `);
  // Plan 3b: creation order, so playlists list Main first and then in the order they were made.
  const cols = (db.prepare('PRAGMA table_info(playlists)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('created_at')) db.exec('ALTER TABLE playlists ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0');
  // Plan 3d: a video can continue across visits.
  const vcols = (db.prepare('PRAGMA table_info(videos)').all() as { name: string }[]).map((c) => c.name);
  if (!vcols.includes('resume')) db.exec('ALTER TABLE videos ADD COLUMN resume INTEGER NOT NULL DEFAULT 0');
  db.prepare('INSERT OR IGNORE INTO playlists (id, name) VALUES (?, ?)').run(MAIN_PLAYLIST.id, MAIN_PLAYLIST.name);
}

export const PLAYLIST_NAME_MAX = 40;

interface Row {
  id: string; title: string; source: string; source_url: string | null; status: string; progress: number; error: string | null;
  duration_sec: number | null; width: number | null; height: number | null; file: string | null; poster: string | null; bytes: number;
  fit: string; mode: string; start_sec: number; end_sec: number | null; play_sec: number; random: number; resume: number; created_at: number;
}

const toInfo = (r: Row): VideoInfo => ({
  id: r.id, title: r.title, source: r.source as VideoInfo['source'], sourceUrl: r.source_url, status: r.status as VideoStatus,
  progress: r.progress, error: r.error, durationSec: r.duration_sec, width: r.width, height: r.height, file: r.file, poster: r.poster,
  bytes: r.bytes, fit: r.fit as VideoFit, mode: r.mode as PlayMode, startSec: r.start_sec, endSec: r.end_sec, playSec: r.play_sec,
  random: r.random === 1, resume: r.resume === 1, createdAt: r.created_at,
});

export function videoMethods(db: DatabaseSync, d: Deps): VideoStore {
  const { StoreError, StoreConflict, StoreMissing } = d.errors;
  const ORDERED = `SELECT v.* FROM playlist_items pi JOIN videos v ON v.id = pi.video_id WHERE pi.playlist_id = ? ORDER BY pi.position`;
  const selectOrdered = db.prepare(ORDERED);
  const selectOne = db.prepare('SELECT * FROM videos WHERE id = ?');
  const insert = db.prepare(`INSERT INTO videos (id, title, source, source_url, status, mode, start_sec, end_sec, play_sec, random, created_at)
    VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`);
  const maxPos = db.prepare('SELECT COALESCE(MAX(position), -1) AS p FROM playlist_items WHERE playlist_id = ?');
  const insertItem = db.prepare('INSERT INTO playlist_items (playlist_id, video_id, position) VALUES (?, ?, ?)');
  const setPos = db.prepare('UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND video_id = ?');
  const playlistIds = db.prepare('SELECT video_id FROM playlist_items WHERE playlist_id = ?');
  const playlistRows = db.prepare('SELECT id, name FROM playlists ORDER BY created_at, rowid');
  const selectAll = db.prepare(`SELECT v.* FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
    JOIN playlists p ON p.id = pi.playlist_id ORDER BY p.created_at, p.rowid, pi.position`);
  const countIn = db.prepare('SELECT COUNT(*) AS n FROM playlist_items WHERE playlist_id = ?');
  const playlistOfStmt = db.prepare('SELECT playlist_id FROM playlist_items WHERE video_id = ?');
  const playlistName = (id: string) => (db.prepare('SELECT name FROM playlists WHERE id = ?').get(id) as { name: string } | undefined)?.name;
  const checkName = (raw: unknown, except?: string): string => {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (name.length < 1 || name.length > PLAYLIST_NAME_MAX) throw new StoreError(`playlist names are 1–${PLAYLIST_NAME_MAX} characters`);
    const clash = (playlistRows.all() as { id: string; name: string }[]).find((p) => p.id !== except && p.name.toLowerCase() === name.toLowerCase());
    if (clash) throw new StoreError(`there's already a playlist called "${clash.name}"`);
    return name;
  };
  const mustPlaylist = (id: string) => { if (!hasPlaylist.get(id)) throw new StoreMissing(`no playlist "${id}"`); };
  const hasPlaylist = db.prepare('SELECT 1 FROM playlists WHERE id = ?');

  if (d.meta('playlistVersion') === undefined) d.putMeta('playlistVersion', '1');
  const bumpPlaylist = () => d.putMeta('playlistVersion', String(Number(d.meta('playlistVersion')) + 1));

  const get = (id: string): VideoInfo | null => {
    const r = selectOne.get(id) as Row | undefined;
    return r ? toInfo(r) : null;
  };
  const must = (id: string): VideoInfo => {
    const v = get(id);
    if (!v) throw new StoreMissing(`no video "${id}"`);
    return v;
  };
  const newId = (): string => {
    for (;;) {
      const id = crypto.randomBytes(5).toString('hex');
      if (!get(id)) return id;
    }
  };
  const toItem = (v: VideoInfo): PlayItem => ({
    id: v.id, title: v.title, file: v.file!, poster: v.poster ?? '', durationSec: v.durationSec ?? 0,
    mode: v.mode, startSec: v.startSec, endSec: v.endSec, playSec: v.playSec, random: v.random, resume: v.resume,
  });

  return {
    addVideo({ title, source, sourceUrl, playlistId = MAIN_PLAYLIST.id }) {
      mustPlaylist(playlistId);
      const id = newId();
      const p = PLAY_DEFAULTS;
      d.tx(() => {
        insert.run(id, title, source, sourceUrl, p.mode, p.startSec, p.endSec, p.playSec, p.random ? 1 : 0, Date.now());
        insertItem.run(playlistId, id, (maxPos.get(playlistId) as { p: number }).p + 1);
        bumpPlaylist();
      });
      return must(id);
    },
    getVideo: get,
    listVideos: (playlistId) => ((playlistId === undefined ? selectAll.all() : selectOrdered.all(playlistId)) as unknown as Row[]).map(toInfo),
    listPlaylists: () => (playlistRows.all() as { id: string; name: string }[])
      .map((p) => ({ id: p.id, name: p.name, count: (countIn.get(p.id) as { n: number }).n })),
    createPlaylist(raw) {
      const name = checkName(raw);
      let id: string;
      do { id = `p${crypto.randomBytes(4).toString('hex')}`; } while (hasPlaylist.get(id));
      d.tx(() => {
        db.prepare('INSERT INTO playlists (id, name, created_at) VALUES (?, ?, ?)').run(id, name, Date.now());
        bumpPlaylist();
        d.bump();
      });
      return { id, name };
    },
    freePlaylistName(raw) {
      const base = raw.trim() || 'YouTube playlist';
      const taken = new Set((playlistRows.all() as { name: string }[]).map((p) => p.name.toLowerCase()));
      for (let n = 1; ; n++) {
        const suffix = n === 1 ? '' : ` (${n})`;
        const name = base.slice(0, PLAYLIST_NAME_MAX - suffix.length).trimEnd() + suffix;
        if (!taken.has(name.toLowerCase())) return name;
      }
    },
    renamePlaylist(id, raw) {
      mustPlaylist(id);
      const name = checkName(raw, id);
      d.tx(() => { db.prepare('UPDATE playlists SET name = ? WHERE id = ?').run(name, id); bumpPlaylist(); d.bump(); });
    },
    deletePlaylist(id) {
      if (id === MAIN_PLAYLIST.id) throw new StoreError(`${playlistName(id) ?? 'Main'} can't be deleted`);
      mustPlaylist(id);
      const ids = (playlistIds.all(id) as { video_id: string }[]).map((r) => r.video_id);
      d.tx(() => {
        for (const vid of ids) db.prepare('DELETE FROM videos WHERE id = ?').run(vid);
        db.prepare('DELETE FROM playlist_items WHERE playlist_id = ?').run(id);
        db.prepare('DELETE FROM playlists WHERE id = ?').run(id);
        bumpPlaylist();
        d.bump();
      });
      return ids;
    },
    moveVideo(videoId, playlistId) {
      must(videoId);
      mustPlaylist(playlistId);
      d.tx(() => {
        db.prepare('UPDATE playlist_items SET playlist_id = ?, position = ? WHERE video_id = ?')
          .run(playlistId, (maxPos.get(playlistId) as { p: number }).p + 1, videoId);
        bumpPlaylist();
        d.bump();
      });
    },
    playlistOf: (videoId) => (playlistOfStmt.get(videoId) as { playlist_id: string } | undefined)?.playlist_id ?? null,
    setVideoJob(id, s) {
      const v = must(id);
      db.prepare('UPDATE videos SET status = ?, progress = ?, error = ? WHERE id = ?')
        .run(s.status, s.progress ?? v.progress, s.error === undefined ? v.error : s.error, id);
    },
    setVideoOutput(id, o) {
      const v = must(id);
      d.tx(() => {
        db.prepare('UPDATE videos SET file = ?, poster = ?, duration_sec = ?, width = ?, height = ?, bytes = ? WHERE id = ?')
          .run(o.file, o.poster, o.durationSec, o.width, o.height, o.bytes, id);
        d.bump();
      });
      return { previous: { file: v.file, poster: v.poster } };
    },
    setVideoTitle(id, title) {
      const v = must(id);
      d.tx(() => {
        db.prepare('UPDATE videos SET title = ? WHERE id = ?').run(title, id);
        if (v.file !== null) d.bump();
      });
    },
    patchVideo(id, patch) {
      const v = must(id);
      let p;
      try { p = validateVideoPatch(patch, v.durationSec, v); } catch (e) { throw new StoreError(e instanceof Error ? e.message : String(e)); }
      const next = { ...v, ...p };
      d.tx(() => {
        db.prepare('UPDATE videos SET title = ?, fit = ?, mode = ?, start_sec = ?, end_sec = ?, play_sec = ?, random = ?, resume = ? WHERE id = ?')
          .run(next.title, next.fit, next.mode, next.startSec, next.endSec, next.playSec, next.random ? 1 : 0, next.resume ? 1 : 0, id);
        d.bump();
      });
      return { video: must(id), refit: next.fit !== v.fit };
    },
    deleteVideo(id) {
      const v = must(id);
      d.tx(() => {
        db.prepare('DELETE FROM playlist_items WHERE video_id = ?').run(id);
        db.prepare('DELETE FROM videos WHERE id = ?').run(id);
        bumpPlaylist();
        d.bump();
      });
      return v;
    },
    playlistVersion: () => Number(d.meta('playlistVersion')),
    setPlaylistOrder(playlistId, videoIds, expectedVersion) {
      if (!hasPlaylist.get(playlistId)) throw new StoreMissing(`no playlist "${playlistId}"`);
      if (!Array.isArray(videoIds) || !videoIds.every((x) => typeof x === 'string')) throw new StoreError('videoIds must be an array of ids');
      const have = new Set((playlistIds.all(playlistId) as { video_id: string }[]).map((r) => r.video_id));
      const given = new Set(videoIds);
      if (given.size !== videoIds.length || given.size !== have.size || ![...given].every((x) => have.has(x))) {
        throw new StoreError('videoIds must list every video in the playlist exactly once');
      }
      d.tx(() => {
        if (expectedVersion !== Number(d.meta('playlistVersion'))) {
          throw new StoreConflict(`playlist changed since version ${expectedVersion} (now ${d.meta('playlistVersion')})`);
        }
        videoIds.forEach((vid, i) => setPos.run(i, playlistId, vid));
        bumpPlaylist();
        d.bump();
      });
    },
    playlists() {
      return (playlistRows.all() as { id: string; name: string }[]).map((pl) => ({
        id: pl.id, name: pl.name,
        items: (selectOrdered.all(pl.id) as unknown as Row[]).map(toInfo).filter((v) => v.file !== null).map(toItem),
      }));
    },
  };
}
