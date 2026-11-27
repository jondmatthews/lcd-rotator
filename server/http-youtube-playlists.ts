// Importing a YouTube playlist: preview what's in it (yt-dlp lists it, nothing is downloaded), then queue the
// chosen videos as ordinary YouTube jobs. The server builds every link it hands yt-dlp from checked ids.
import type http from 'node:http';
import type { Hub } from './hub.ts';
import type { Store } from './store.ts';
import type { VideoJobs } from './video-jobs.ts';
import type { PlaylistListing } from './ytdlp.ts';
import { HttpError, readJson, sendJson } from './http-util.ts';
import {
  IMPORT_MAX, parsePlaylistLink, youtubeVideoId, YT_VIDEO_ID_RE,
  type YtImportResult, type YtPlaylistPreview,
} from '../shared/youtube.ts';

export interface YoutubePlaylistDeps {
  store: Store;
  jobs: VideoJobs;
  hub: Hub;
  listYoutubePlaylist(listId: string): Promise<PlaylistListing>;
}

const watchLink = (id: string) => `https://www.youtube.com/watch?v=${id}`;

/** Handles the request if it's a playlist-import route; false otherwise. */
export async function handleYoutubePlaylists(req: http.IncomingMessage, res: http.ServerResponse, url: URL, d: YoutubePlaylistDeps): Promise<boolean> {
  const p = url.pathname;
  if (p !== '/api/youtube-playlists/preview' && p !== '/api/youtube-playlists/import') return false;
  if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
  const { store, jobs, hub } = d;
  const mustPlaylist = (id: unknown): string => {
    if (typeof id !== 'string' || !store.listPlaylists().some((pl) => pl.id === id)) throw new HttpError(404, `no playlist "${String(id)}"`);
    return id;
  };
  /** YouTube ids of the videos already in a playlist. */
  const idsIn = (playlistId: string) => new Set(store.listVideos(playlistId).flatMap((v) => {
    const id = v.source === 'youtube' && v.sourceUrl ? youtubeVideoId(v.sourceUrl) : null;
    return id ? [id] : [];
  }));
  const body = await readJson(req) as Record<string, unknown> | null;

  if (p === '/api/youtube-playlists/preview') {
    const link = parsePlaylistLink(typeof body?.url === 'string' ? body.url.trim() : '');
    if (link?.kind === 'mix') throw new HttpError(400, "Mixes can't be added; open the playlist itself");
    if (!link) throw new HttpError(400, "that isn't a YouTube playlist link");
    const here = idsIn(mustPlaylist(body?.playlist ?? 'main'));
    const listing = await d.listYoutubePlaylist(link.listId);
    const seen = new Set<string>();
    const unique = listing.entries.filter((e) => !seen.has(e.id) && seen.add(e.id));
    if (!unique.length) throw new HttpError(422, 'that playlist has no videos that can be added');
    // Enough entries for both choices: the first IMPORT_MAX overall (a new playlist) and the first IMPORT_MAX not
    // already in the viewed playlist, so pasting a long playlist again offers the next ones.
    let end = 0, fresh = 0;
    while (end < unique.length && (end < IMPORT_MAX || fresh < IMPORT_MAX)) { if (!here.has(unique[end]!.id)) fresh++; end++; }
    const out: YtPlaylistPreview = {
      listId: link.listId, title: listing.title, videoId: link.videoId, unavailable: listing.unavailable,
      truncated: unique.length > end,
      entries: unique.slice(0, end).map((e) => ({ ...e, here: here.has(e.id) })),
    };
    sendJson(res, 200, out);
    return true;
  }

  const videos = body?.videos;
  if (!Array.isArray(videos) || videos.length < 1 || videos.length > IMPORT_MAX) throw new HttpError(400, `videos must be a list of 1–${IMPORT_MAX}`);
  for (const v of videos as { id?: unknown; title?: unknown }[]) {
    if (typeof v?.id !== 'string' || !YT_VIDEO_ID_RE.test(v.id) || typeof v.title !== 'string') throw new HttpError(400, 'each video must be {id, title} with a YouTube video id');
  }
  const hasPl = body?.playlist !== undefined, hasNew = body?.newPlaylist !== undefined;
  if (hasPl === hasNew) throw new HttpError(400, 'give either playlist or newPlaylist');
  if (hasNew && typeof body?.newPlaylist !== 'string') throw new HttpError(400, 'newPlaylist must be a name');
  const target = hasPl ? (() => { const id = mustPlaylist(body?.playlist); return { id, name: store.listPlaylists().find((pl) => pl.id === id)!.name }; })()
    : store.createPlaylist(store.freePlaylistName(body!.newPlaylist as string));
  const skip = idsIn(target.id);
  let added = 0;
  for (const v of videos as { id: string; title: string }[]) {
    if (skip.has(v.id)) continue;
    skip.add(v.id);
    jobs.addYoutube(watchLink(v.id), target.id, v.title);
    added++;
  }
  hub.broadcastConfig();
  const out: YtImportResult = { playlist: { id: target.id, name: target.name }, added, skipped: videos.length - added };
  sendJson(res, 201, out);
  return true;
}
