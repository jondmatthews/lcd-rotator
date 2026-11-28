// Playlists on the display: which video plays next, shared by every video slide, kept across reloads.
import type { PlayItem, Playlist, SlideInstance, VideoPos } from '../shared/protocol.ts';

export interface MediaApi {
  items(playlistId: string): PlayItem[];
  /** The video that plays next, without moving on. */
  peek(playlistId: string): PlayItem | null;
  /** The video that plays now; the one after it becomes next. */
  next(playlistId: string): PlayItem | null;
  url(file: string): string;
  /** The playlist a slide set to `id` plays: itself if it exists, otherwise Main (its playlist was deleted). */
  resolve(id: string): string;
  /**
   * What's on screen (null: no video). Reported in the display's status. With a range (a video just started, or
   * restarted), it's always reported, and its position is tracked from `atSec` (default: the start).
   */
  playing(videoId: string | null, range?: { startSec: number; endSec: number; playlistId: string; atSec?: number }): void;
  onChange(cb: () => void): () => void;
  /** "Play now" moved the cursor: a slide showing this playlist should start over. */
  onJump(cb: (playlistId: string) => void): () => void;
  /** Where a continuing video stopped in this playlist, or null. */
  bookmark(playlistId: string): Bookmark | null;
  /** A continuing video was cut off at atSec: it plays next, from there. Ignored unless `item` is the
   *  video next() last returned for this playlist (Play now since then wins). */
  hold(playlistId: string, item: PlayItem, atSec: number): void;
  clearBookmark(playlistId: string): void;
}
/** Where a continuing video stopped; `file` ties it to one conversion of the video. */
export interface Bookmark { videoId: string; file: string; atSec: number }
export interface Media extends MediaApi {
  setPlaylists(p: Playlist[]): void;
  jumpTo(playlistId: string, videoId: string): boolean;
  nowPlaying(): string | null;
  /** The playing video's range, where it is now, and the playlist's next video (null: no video). */
  videoStatus(): VideoPos | null;
}

const KEY = 'rotator.videoCursor';
interface Cursor { nextId: string | null; nextIndex: number; bookmark?: Bookmark }

/** The playlist a video slide is set to (Main when unset). */
export const playlistSetting = (s: SlideInstance): string => (typeof s.settings.playlist === 'string' && s.settings.playlist ? s.settings.playlist : 'main');

/** The video slide "Play now" goes to: the first enabled one, in rotation order, that plays this playlist. */
export function findVideoSlide(slides: SlideInstance[], playlistId: string, resolve: (id: string) => string): SlideInstance | null {
  return slides.find((s) => s.enabled && s.type === 'video' && resolve(playlistSetting(s)) === playlistId) ?? null;
}

export function createMedia(o: { serverUrl: string; storage: Storage | null; onPlaying(videoId: string | null): void; now?: () => number }): Media {
  const clock = o.now ?? Date.now;
  let range: { startSec: number; endSec: number; playlistId: string; startedAt: number; atSec: number } | null = null;
  let lists = new Map<string, PlayItem[]>();
  let listsKey = '';
  let current: string | null = null;
  const changeCbs = new Set<() => void>();
  const jumpCbs = new Set<(p: string) => void>();

  let cursors: Record<string, Cursor> = {};
  try {
    const raw = o.storage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cursors = parsed as Record<string, Cursor>;
  } catch { /* a damaged value: start from the top */ }
  /** The video next() last handed out per playlist; cleared by Play now. In memory only: a reload starts fresh. */
  const taken = new Map<string, string>();
  const isBookmark = (b: unknown): b is Bookmark => typeof b === 'object' && b !== null
    && typeof (b as Bookmark).videoId === 'string' && typeof (b as Bookmark).file === 'string'
    && typeof (b as Bookmark).atSec === 'number' && Number.isFinite((b as Bookmark).atSec);
  const save = () => { try { o.storage?.setItem(KEY, JSON.stringify(cursors)); } catch { /* storage full: keep going in memory */ } };

  /** Index of the next video: the remembered one if it's still there, else whatever now sits at its old position. */
  const nextIndex = (id: string, items: PlayItem[]): number => {
    const c = cursors[id];
    if (!c || !items.length) return 0;
    const at = c.nextId === null ? -1 : items.findIndex((x) => x.id === c.nextId);
    if (at >= 0) return at;
    return Number.isInteger(c.nextIndex) && c.nextIndex >= 0 && c.nextIndex < items.length ? c.nextIndex : 0;
  };

  return {
    setPlaylists(p) {
      const key = JSON.stringify(p);
      if (key === listsKey) return;
      listsKey = key;
      lists = new Map(p.map((pl) => [pl.id, pl.items]));
      for (const cb of changeCbs) cb();
    },
    items: (id) => lists.get(id) ?? [],
    peek(id) {
      const items = lists.get(id) ?? [];
      return items[nextIndex(id, items)] ?? null;
    },
    next(id) {
      const items = lists.get(id) ?? [];
      if (!items.length) return null;
      const i = nextIndex(id, items);
      const after = (i + 1) % items.length;
      const bookmark = cursors[id]?.bookmark;
      cursors[id] = { nextId: items[after]!.id, nextIndex: after, ...(bookmark ? { bookmark } : {}) };
      taken.set(id, items[i]!.id);
      save();
      return items[i]!;
    },
    jumpTo(id, videoId) {
      const items = lists.get(id) ?? [];
      const i = items.findIndex((x) => x.id === videoId);
      if (i < 0) return false;
      const bookmark = cursors[id]?.bookmark;   // Play now restarts its own video; another video keeps its place
      cursors[id] = { nextId: videoId, nextIndex: i, ...(bookmark && bookmark.videoId !== videoId ? { bookmark } : {}) };
      taken.delete(id);
      save();
      for (const cb of jumpCbs) cb(id);
      return true;
    },
    url: (file) => `${o.serverUrl}/media/videos/${encodeURIComponent(file)}`,
    resolve: (id) => (lists.has(id) ? id : 'main'),
    playing(videoId, r) {
      if (videoId === null) range = null;
      if (r) range = { startSec: r.startSec, endSec: r.endSec, playlistId: r.playlistId, startedAt: clock(), atSec: r.atSec ?? r.startSec };
      else if (videoId === current) return;
      current = videoId;
      o.onPlaying(videoId);
    },
    nowPlaying: () => current,
    videoStatus() {
      if (current === null || range === null) return null;
      const pos = Math.min(range.endSec, Math.max(range.startSec, range.atSec + (clock() - range.startedAt) / 1000));
      const items = lists.get(range.playlistId) ?? [];
      return { id: current, posSec: Math.round(pos * 10) / 10, startSec: range.startSec, endSec: range.endSec, nextId: items[nextIndex(range.playlistId, items)]?.id ?? null };
    },
    bookmark(id) {
      const b = cursors[id]?.bookmark;
      return isBookmark(b) ? { videoId: b.videoId, file: b.file, atSec: b.atSec } : null;
    },
    hold(id, item, atSec) {
      if (taken.get(id) !== item.id) return;
      const i = (lists.get(id) ?? []).findIndex((x) => x.id === item.id);
      if (i < 0) return;
      cursors[id] = { nextId: item.id, nextIndex: i, bookmark: { videoId: item.id, file: item.file, atSec } };
      save();
    },
    clearBookmark(id) {
      const c = cursors[id];
      if (!c?.bookmark) return;
      delete c.bookmark;
      save();
    },
    onChange(cb) { changeCbs.add(cb); return () => { changeCbs.delete(cb); }; },
    onJump(cb) { jumpCbs.add(cb); return () => { jumpCbs.delete(cb); }; },
  };
}
