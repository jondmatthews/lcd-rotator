// Playlists on the display: which video plays next, shared by every video slide, kept across reloads.
import type { PlayItem, Playlist, SlideInstance } from '../shared/protocol.ts';

export interface MediaApi {
  items(playlistId: string): PlayItem[];
  /** The video that plays next, without moving on. */
  peek(playlistId: string): PlayItem | null;
  /** The video that plays now; the one after it becomes next. */
  next(playlistId: string): PlayItem | null;
  url(file: string): string;
  /** The playlist a slide set to `id` plays: itself if it exists, otherwise Main (its playlist was deleted). */
  resolve(id: string): string;
  /** What's on screen (null: no video). Reported in the display's status. */
  playing(videoId: string | null): void;
  onChange(cb: () => void): () => void;
  /** "Play now" moved the cursor: a slide showing this playlist should start over. */
  onJump(cb: (playlistId: string) => void): () => void;
}
export interface Media extends MediaApi {
  setPlaylists(p: Playlist[]): void;
  jumpTo(playlistId: string, videoId: string): boolean;
  nowPlaying(): string | null;
}

const KEY = 'rotator.videoCursor';
interface Cursor { nextId: string | null; nextIndex: number }

/** The playlist a video slide is set to (Main when unset). */
export const playlistSetting = (s: SlideInstance): string => (typeof s.settings.playlist === 'string' && s.settings.playlist ? s.settings.playlist : 'main');

/** The video slide "Play now" goes to: the first enabled one, in rotation order, that plays this playlist. */
export function findVideoSlide(slides: SlideInstance[], playlistId: string, resolve: (id: string) => string): SlideInstance | null {
  return slides.find((s) => s.enabled && s.type === 'video' && resolve(playlistSetting(s)) === playlistId) ?? null;
}

export function createMedia(o: { serverUrl: string; storage: Storage | null; onPlaying(videoId: string | null): void }): Media {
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
      cursors[id] = { nextId: items[after]!.id, nextIndex: after };
      save();
      return items[i]!;
    },
    jumpTo(id, videoId) {
      const items = lists.get(id) ?? [];
      const i = items.findIndex((x) => x.id === videoId);
      if (i < 0) return false;
      cursors[id] = { nextId: videoId, nextIndex: i };
      save();
      for (const cb of jumpCbs) cb(id);
      return true;
    },
    url: (file) => `${o.serverUrl}/media/videos/${encodeURIComponent(file)}`,
    resolve: (id) => (lists.has(id) ? id : 'main'),
    playing(videoId) {
      if (videoId === current) return;
      current = videoId;
      o.onPlaying(videoId);
    },
    nowPlaying: () => current,
    onChange(cb) { changeCbs.add(cb); return () => { changeCbs.delete(cb); }; },
    onJump(cb) { jumpCbs.add(cb); return () => { jumpCbs.delete(cb); }; },
  };
}
