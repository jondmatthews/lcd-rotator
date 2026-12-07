// Typed wrappers for the server's REST API, used by the control page.
import type { SettingField } from '../display/slide-api.ts';
import type { RoleChoices } from '../shared/sensor-roles.ts';
import type { Theme } from '../shared/themes.ts';
import type { VideoInfo, VideoPatch } from '../shared/videos.ts';
import type { YtImportResult, YtPlaylistPreview } from '../shared/youtube.ts';
import type { TrailerFeed, TrailerFeedSettings } from '../shared/trailers.ts';
import type {
  Command, DisplayConfig, Prefs, Role, SensorInfo, SensorMap, SensorRole, SlideInstance, VideoPos,
} from '../shared/protocol.ts';

export interface SlideTypeInfo { type: string; name: string; description?: string; version: string; settings: SettingField[] }
export interface ClientInfo { id: number; role: Role; displayVersion: string; loaderVersion: string; bootPath: string; viewport: [number, number]; connectedAt: number }
export interface CurrentStatus { role: Role; slideId: string | null; paused: boolean; fpsLimit: number | null; videoId?: string | null; video?: VideoPos | null; at: number }
export interface State { config: DisplayConfig; clients: ClientInfo[]; current: CurrentStatus | null; displayVersion: string | null; youtube: boolean }
export interface LogEntry { at: number; role: Role; level: 'debug' | 'info' | 'warn' | 'error'; msg: string; data?: unknown }
export interface SensorsState { catalog: SensorInfo[]; map: SensorMap; hiddenDevices: string[]; choices: Record<SensorRole, RoleChoices> }
export interface Place { name: string; admin1: string; country: string; lat: number; lon: number }

export interface PlaylistInfo { id: string; name: string; count: number }
export interface VideosState {
  /** whether the server downloads from YouTube (its YOUTUBE setting) */
  youtube: boolean;
  /** the playlist these videos belong to, and every playlist */
  playlist: string;
  playlists: PlaylistInfo[];
  videos: VideoInfo[];
  playlistVersion: number;
  active: { id: string; status: 'downloading' | 'converting'; progress: number } | null;
  disk: { videosBytes: number; sourcesBytes: number };
  ytdlp: { version: string | null; managed: boolean };
  /** the playlist's TMDB trailer feed, if it has one */
  trailers: TrailerFeed | null;
  tmdbConfigured: boolean;
  /** every Video slide and the playlist it plays */
  videoSlides: VideoSlideInfo[];
}
export interface VideoSlideInfo { id: string; enabled: boolean; playlist: string; itemsPerVisit: number; durationSec: number }
export interface TmdbKeyState { configured: boolean; hint: string | null }
/** Keys show only their last 4 characters (null: none saved). */
export interface Integrations { unifiHost: string; unifiNetworkKey: string | null; unifiProtectKey: string | null; nasaKey: string | null }
export interface UnifiTest { network: { ok: boolean; text: string }; protect: { ok: boolean; text: string } }

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, message: string, body?: unknown) { super(message); this.status = status; this.body = body; }
}

export function createApi(fetchImpl: typeof fetch = (...a) => fetch(...a), base = '') {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const raw = body instanceof Blob;   // an upload goes as-is, with its own type
    let r: Response;
    try {
      r = await fetchImpl(base + path, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': raw ? (body.type || 'application/octet-stream') : 'application/json' },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      });
    } catch (e) {
      throw new ApiError(0, `can't reach the server (${e instanceof Error ? e.message : String(e)})`);
    }
    const data: unknown = await r.json().catch(() => null);
    if (!r.ok) {
      const msg = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : `HTTP ${r.status}`;
      throw new ApiError(r.status, msg, data);
    }
    return data as T;
  }

  /** XHR so the page can show upload progress (fetch can't report it). */
  function upload(file: File, onProgress: (f: number) => void, playlist = 'main'): Promise<{ video: VideoInfo }> {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `${base}/api/videos`);
      x.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      x.setRequestHeader('X-Filename', encodeURIComponent(file.name));
      x.setRequestHeader('X-Playlist', playlist);
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onerror = () => reject(new ApiError(0, "can't reach the server (upload failed)"));
      x.onload = () => {
        let data: unknown = null;
        try { data = JSON.parse(x.responseText); } catch { /* not JSON */ }
        if (x.status >= 200 && x.status < 300) resolve(data as { video: VideoInfo });
        else reject(new ApiError(x.status, data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : `HTTP ${x.status}`, data));
      };
      x.send(file);
    });
  }

  return {
    listVideos: (playlist = 'main') => call<VideosState>('GET', `/api/videos?playlist=${encodeURIComponent(playlist)}`),
    uploadVideo: upload,
    addYoutube: (url: string, playlist = 'main') => call<{ video: VideoInfo }>('POST', '/api/videos', { url, playlist }),
    previewYoutubePlaylist: (url: string, playlist: string) =>
      call<YtPlaylistPreview>('POST', '/api/youtube-playlists/preview', { url, playlist }),
    importYoutubePlaylist: (body: { videos: { id: string; title: string }[]; playlist?: string; newPlaylist?: string }) =>
      call<YtImportResult>('POST', '/api/youtube-playlists/import', body),
    createPlaylist: (name: string) => call<{ playlist: { id: string; name: string } }>('POST', '/api/playlists', { name }),
    renamePlaylist: (id: string, name: string) => call<{ playlists: PlaylistInfo[] }>('PATCH', `/api/playlists/${id}`, { name }),
    deletePlaylist: (id: string) => call<{ playlists: PlaylistInfo[] }>('DELETE', `/api/playlists/${id}`),
    moveVideo: (id: string, playlistId: string) => call<{ video: VideoInfo }>('POST', `/api/videos/${id}/move`, { playlistId }),
    patchVideo: (id: string, p: VideoPatch) => call<{ video: VideoInfo }>('PATCH', `/api/videos/${id}`, p),
    deleteVideo: (id: string) => call<{ ok: true }>('DELETE', `/api/videos/${id}`),
    cancelVideo: (id: string) => call<{ video: VideoInfo }>('POST', `/api/videos/${id}/cancel`),
    retryVideo: (id: string) => call<{ video: VideoInfo }>('POST', `/api/videos/${id}/retry`),
    setVideoOrder: (videoIds: string[], expectedVersion: number, playlist = 'main') =>
      call<VideosState>('PUT', `/api/playlists/${encodeURIComponent(playlist)}/order`, { videoIds, expectedVersion }),
    /** Point a Video slide at this playlist (and turn it on), or add one (slideId null). */
    playOn: (playlist: string, slideId: string | null) => call<VideosState>('POST', `/api/playlists/${encodeURIComponent(playlist)}/play-on`, { slideId }),
    /** A slide type's server part: GET/POST/DELETE /api/slides/<type><path> (an image Blob is sent as-is). */
    slide: <T>(type: string, method: string, path: string, body?: unknown) => call<T>(method, `/api/slides/${encodeURIComponent(type)}${path}`, body),
    getIntegrations: () => call<Integrations>('GET', '/api/integrations'),
    putIntegrations: (p: Partial<Record<keyof Integrations, string | null>>) => call<Integrations>('PUT', '/api/integrations', p),
    testUnifi: () => call<UnifiTest>('POST', '/api/integrations/unifi/test'),
    getTmdb: () => call<TmdbKeyState>('GET', '/api/tmdb'),
    putTmdb: (key: string) => call<TmdbKeyState>('PUT', '/api/tmdb', { key }),
    deleteTmdb: () => call<TmdbKeyState>('DELETE', '/api/tmdb'),
    putTrailers: (playlist: string, s: TrailerFeedSettings) => call<{ trailers: TrailerFeed }>('PUT', `/api/playlists/${encodeURIComponent(playlist)}/trailers`, s),
    deleteTrailers: (playlist: string) => call<{ trailers: null }>('DELETE', `/api/playlists/${encodeURIComponent(playlist)}/trailers`),
    refreshTrailers: (playlist: string) =>
      call<{ added: number; error: string | null; trailers: TrailerFeed | null }>('POST', `/api/playlists/${encodeURIComponent(playlist)}/trailers/refresh`),
    updateYtdlp: () => call<{ version: string }>('POST', '/api/yt-dlp/update'),
    playVideo: (videoId: string) => call<{ reached: number }>('POST', '/api/commands', { name: 'playVideo', videoId }),
    getState: () => call<State>('GET', '/api/state'),
    command: (c: Command) => call<{ reached: number }>('POST', '/api/commands', c),
    getSlideTypes: () => call<SlideTypeInfo[]>('GET', '/api/slide-types'),
    putSlides: (version: number, slides: SlideInstance[]) => call<DisplayConfig>('PUT', '/api/slides', { version, slides }),
    getSensors: () => call<SensorsState>('GET', '/api/sensors'),
    putSensorMap: (patch: Partial<SensorMap>) => call<DisplayConfig>('PUT', '/api/sensors/map', patch),
    putHiddenDevices: (devices: string[]) => call<{ hiddenDevices: string[] }>('PUT', '/api/sensors/hidden-devices', devices),
    patchPrefs: (p: Partial<Prefs>) => call<DisplayConfig>('PATCH', '/api/prefs', p),
    geocode: (q: string) => call<Place[]>('GET', `/api/geocode?q=${encodeURIComponent(q)}`),
    getLogs: (since: number) => call<LogEntry[]>('GET', `/api/logs?since=${since}`),
    putBackground: (theme: Theme, file: Blob) => call<{ config: DisplayConfig }>('PUT', `/api/backgrounds/${theme}`, file),
    patchBackground: (theme: Theme, p: { brightness?: number; blur?: number }) => call<{ config: DisplayConfig }>('PATCH', `/api/backgrounds/${theme}`, p),
    deleteBackground: (theme: Theme) => call<{ config: DisplayConfig }>('DELETE', `/api/backgrounds/${theme}`),
  };
}

export type Api = ReturnType<typeof createApi>;
export const api: Api = createApi();
