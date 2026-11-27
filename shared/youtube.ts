// YouTube links, read the same way by the control page and the server: which links are a playlist, which video
// a link names, and the shapes of a playlist import.

export const YT_HOSTS: ReadonlySet<string> = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
/** Most videos one import adds; a longer playlist offers its first this-many. */
export const IMPORT_MAX = 100;
export const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const YT_LIST_ID_RE = /^[A-Za-z0-9_-]{2,64}$/;

export type PlaylistLink = { kind: 'playlist'; listId: string; videoId: string | null } | { kind: 'mix' } | null;

export interface YtPlaylistEntry { id: string; title: string; durationSec: number | null; here: boolean }
/**
 * `entries` covers both choices: the first IMPORT_MAX overall (for a new playlist) and the first IMPORT_MAX not
 * `here` (for the viewed one), so it can be longer than IMPORT_MAX. `truncated`: the playlist has more beyond them.
 */
export interface YtPlaylistPreview {
  listId: string; title: string; videoId: string | null;
  entries: YtPlaylistEntry[]; unavailable: number; truncated: boolean;
}
export interface YtImportResult { playlist: { id: string; name: string }; added: number; skipped: number }

/**
 * An https link on a YouTube host with no port or credentials, or null. A backslash is refused outright:
 * this parser reads it as "/", Python's (yt-dlp) as part of the host.
 */
function youtubeUrl(s: string): URL | null {
  if (s.includes('\\')) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  return u.protocol === 'https:' && YT_HOSTS.has(u.hostname) && u.port === '' && u.username === '' && u.password === '' ? u : null;
}

function videoIdOf(u: URL): string | null {
  const id = u.hostname === 'youtu.be' ? u.pathname.slice(1)
    : u.pathname === '/watch' ? u.searchParams.get('v') ?? ''
    : /^\/shorts\/([^/]+)\/?$/.exec(u.pathname)?.[1] ?? '';
  return YT_VIDEO_ID_RE.test(id) ? id : null;
}

/** The video a single-video link names (watch, youtu.be, shorts), or null. */
export function youtubeVideoId(s: string): string | null {
  const u = youtubeUrl(s);
  return u ? videoIdOf(u) : null;
}

/**
 * A playlist page, or a video inside a playlist. A Mix page is `mix` (refused); a video inside a Mix is
 * just that video (null), since Mixes are endless and made per viewer.
 */
export function parsePlaylistLink(s: string): PlaylistLink {
  const u = youtubeUrl(s);
  if (!u) return null;
  const listId = u.searchParams.get('list') ?? '';
  if (!YT_LIST_ID_RE.test(listId)) return null;
  const isMix = listId.startsWith('RD');
  if (u.pathname === '/playlist') return isMix ? { kind: 'mix' } : { kind: 'playlist', listId, videoId: null };
  const videoId = videoIdOf(u);
  if (!videoId || isMix) return null;
  return { kind: 'playlist', listId, videoId };
}
