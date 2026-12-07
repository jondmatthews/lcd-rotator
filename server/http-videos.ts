// The Videos API, streamed uploads and /media/videos/. Writes go through http.ts's same-origin check first.
import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { Hub } from './hub.ts';
import type { Store } from './store.ts';
import { StoreConflict } from './store.ts';
import { ClientGone, HttpError, readJson, sendJson } from './http-util.ts';
import { sendMediaFile } from './media-file.ts';
import { videoDirs, type VideoJobs } from './video-jobs.ts';
import { readHead, sniffVideo } from './video-tools.ts';
import { isYoutubeUrl } from './ytdlp.ts';
import { MEDIA_FILE_RE, VIDEO_ID_RE } from '../shared/videos.ts';

export const MAX_UPLOAD = 4 * 1024 ** 3;

export interface VideoRouteDeps {
  store: Store;
  jobs: VideoJobs;
  hub: Hub;
  dataDir: string;
  /** whether YouTube downloads are on (YOUTUBE=1) */
  youtube: boolean;
  /** yt-dlp's version (cached; null when it can't run) and whether it's the server's own copy */
  ytdlpInfo(): Promise<{ version: string | null; managed: boolean }>;
  updateYtdlp(): Promise<string>;
  /** A slide type's default settings (for a Video slide added from the Videos page). */
  slideDefaults(type: string): Record<string, unknown>;
}

/** A Video slide as the Videos page needs it: which playlist it plays (a deleted one counts as Main). */
export interface VideoSlideInfo { id: string; enabled: boolean; playlist: string; itemsPerVisit: number; durationSec: number }

/** Stream a request body to a new temp file. Rejects HttpError 413 past `max`, ClientGone if the client leaves. */
export function receiveUpload(req: http.IncomingMessage, res: http.ServerResponse, tmpDir: string, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) { reject(new HttpError(413, 'video too large (4 GB max)')); return; }
    fs.mkdirSync(tmpDir, { recursive: true });
    const file = path.join(tmpDir, `upload-${crypto.randomBytes(6).toString('hex')}`);
    const out = fs.createWriteStream(file);
    let size = 0, done = false;
    const fail = (e: Error) => {
      if (done) return;
      done = true;
      req.unpipe(out);
      out.destroy();
      fs.rmSync(file, { force: true });
      reject(e);
    };
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) { fail(new HttpError(413, 'video too large (4 GB max)')); req.resume(); }
    });
    req.on('aborted', () => fail(new ClientGone()));
    req.on('error', () => fail(new ClientGone()));
    res.on('close', () => { if (!res.writableFinished) fail(new ClientGone()); });
    out.on('error', (e) => fail(e));
    out.on('finish', () => {
      if (done) return;
      if (!req.complete) { fail(new ClientGone()); return; }
      done = true;
      resolve(file);
    });
    req.pipe(out);
  });
}

function dirBytes(dir: string): number {
  let n = 0;
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    try { n += fs.statSync(path.join(dir, f)).size; } catch { /* removed meanwhile */ }
  }
  return n;
}

/** Handles the request if it's a videos route; false otherwise. */
export async function handleVideos(req: http.IncomingMessage, res: http.ServerResponse, url: URL, d: VideoRouteDeps): Promise<boolean> {
  const { store, jobs, hub } = d;
  const dirs = videoDirs(d.dataDir);
  const method = req.method ?? 'GET';
  const p = url.pathname;

  if ((method === 'GET' || method === 'HEAD') && p.startsWith('/media/videos/')) {
    let name: string;
    try { name = decodeURIComponent(p.slice('/media/videos/'.length)); } catch { throw new HttpError(404, 'not found'); }
    if (!MEDIA_FILE_RE.test(name)) throw new HttpError(404, 'not found');
    sendMediaFile(req, res, path.join(dirs.media, name), name.endsWith('.webm') ? 'video/webm' : 'image/jpeg');
    return true;
  }

  const playlistIds = () => store.listPlaylists().map((pl) => pl.id);
  const mustPlaylist = (id: string) => { if (!playlistIds().includes(id)) throw new HttpError(404, `no playlist "${id}"`); return id; };
  const videoSlides = (): VideoSlideInfo[] => {
    const ids = playlistIds();
    return store.getConfig().slides.filter((s) => s.type === 'video').map((s) => {
      const pl = typeof s.settings.playlist === 'string' && ids.includes(s.settings.playlist) ? s.settings.playlist : 'main';
      const n = s.settings.itemsPerVisit;
      return { id: s.id, enabled: s.enabled, playlist: pl, itemsPerVisit: typeof n === 'number' && Number.isInteger(n) ? n : 1, durationSec: s.durationSec };
    });
  };
  const list = async (playlist = 'main') => ({
    youtube: d.youtube, playlist, playlists: store.listPlaylists(),
    videos: store.listVideos(playlist), playlistVersion: store.playlistVersion(), active: jobs.active(),
    disk: { videosBytes: dirBytes(dirs.media), sourcesBytes: dirBytes(dirs.sources) }, ytdlp: await d.ytdlpInfo(),
    trailers: store.getTrailerFeed(playlist), tmdbConfigured: store.tmdbKey() !== null, videoSlides: videoSlides(),
  });

  // Play this playlist on a Video slide: point that slide at it (and turn it on), or add one (slideId null).
  const playOn = /^\/api\/playlists\/([a-z0-9]+)\/play-on$/.exec(p);
  if (playOn && method === 'POST') {
    const id = mustPlaylist(playOn[1]!);
    const body = await readJson(req) as { slideId?: unknown } | null;
    const slideId = body?.slideId;
    if (slideId !== null && typeof slideId !== 'string') throw new HttpError(400, 'slideId must be a slide id or null');
    const slides = store.getConfig().slides;
    let next;
    if (slideId === null) {
      const taken = new Set(slides.map((s) => s.id));
      let n = 1;
      while (taken.has(`video-${n}`)) n++;
      next = [...slides, { id: `video-${n}`, type: 'video', enabled: true, durationSec: 60, settings: { ...d.slideDefaults('video'), playlist: id } }];
    } else {
      const target = slides.find((s) => s.id === slideId);
      if (!target) throw new HttpError(404, `no slide "${slideId}"`);
      if (target.type !== 'video') throw new HttpError(400, `"${slideId}" is not a Video slide`);
      next = slides.map((s) => (s.id === slideId ? { ...s, enabled: true, settings: { ...s.settings, playlist: id } } : s));
    }
    store.setSlides(next);
    hub.broadcastConfig();
    sendJson(res, 200, await list(id));
    return true;
  }

  if (p === '/api/videos') {
    if (method === 'GET') { sendJson(res, 200, await list(mustPlaylist(url.searchParams.get('playlist') ?? 'main'))); return true; }
    if (method !== 'POST') throw new HttpError(405, 'method not allowed');
    if ((req.headers['content-type'] ?? '').startsWith('application/json')) {
      const body = await readJson(req) as { url?: unknown; playlist?: unknown } | null;
      const playlist = mustPlaylist(typeof body?.playlist === 'string' ? body.playlist : 'main');
      const link = typeof body?.url === 'string' ? body.url.trim() : '';
      if (!isYoutubeUrl(link)) throw new HttpError(400, 'paste a link to a single YouTube video (https://www.youtube.com/watch?v=… or https://youtu.be/…)');
      sendJson(res, 201, { video: jobs.addYoutube(link, playlist) });
      return true;
    }
    const playlist = mustPlaylist(typeof req.headers['x-playlist'] === 'string' && req.headers['x-playlist'] ? req.headers['x-playlist'] : 'main');
    const file = await receiveUpload(req, res, dirs.tmp, MAX_UPLOAD);
    const container = sniffVideo(readHead(file));
    if (!container) { fs.rmSync(file, { force: true }); throw new HttpError(415, "that file isn't a video this can convert (MP4, MOV, WebM, MKV, AVI or MPEG-TS)"); }
    let name = '';
    try { name = decodeURIComponent(String(req.headers['x-filename'] ?? '')); } catch { /* keep it nameless */ }
    sendJson(res, 201, { video: jobs.addUpload(file, name, container, playlist) });
    return true;
  }

  const order = /^\/api\/playlists\/([a-z0-9-]+)\/order$/.exec(p);
  if (order && method === 'PUT') {
    const body = await readJson(req) as { videoIds?: unknown; expectedVersion?: unknown } | null;
    if (!Array.isArray(body?.videoIds) || typeof body?.expectedVersion !== 'number') throw new HttpError(400, 'body must be {videoIds, expectedVersion}');
    try {
      store.setPlaylistOrder(order[1]!, body.videoIds as string[], body.expectedVersion);
    } catch (e) {
      if (e instanceof StoreConflict) throw new HttpError(409, 'the playlist changed elsewhere', await list(order[1]!));
      throw e;
    }
    hub.broadcastConfig();
    sendJson(res, 200, await list(order[1]!));
    return true;
  }

  if (p === '/api/playlists' && method === 'POST') {
    const body = await readJson(req) as { name?: unknown } | null;
    const playlist = store.createPlaylist(body?.name as string);
    hub.broadcastConfig();
    sendJson(res, 201, { playlist });
    return true;
  }
  const pl = /^\/api\/playlists\/([a-z0-9]+)$/.exec(p);
  if (pl && (method === 'PATCH' || method === 'DELETE')) {
    const id = mustPlaylist(pl[1]!);
    if (method === 'PATCH') {
      store.renamePlaylist(id, ((await readJson(req)) as { name?: unknown } | null)?.name as string);
    } else {
      if (id === 'main') throw new HttpError(400, "the first playlist can't be deleted");
      for (const v of store.listVideos(id)) jobs.remove(v.id);   // cancels jobs and deletes files
      store.deletePlaylist(id);
    }
    hub.broadcastConfig();
    sendJson(res, 200, { playlists: store.listPlaylists() });
    return true;
  }

  if (p === '/api/yt-dlp/update' && method === 'POST') {
    sendJson(res, 200, { version: await d.updateYtdlp() });
    return true;
  }

  const one = /^\/api\/videos\/([^/]+)(\/cancel|\/retry|\/move)?$/.exec(p);
  if (!one) return false;
  const id = one[1]!;
  if (!VIDEO_ID_RE.test(id) || !store.getVideo(id)) throw new HttpError(404, `no video "${id}"`);
  const action = `${method} ${one[2] ?? ''}`;
  switch (action) {
    case 'PATCH ': {
      const { video, refit } = store.patchVideo(id, await readJson(req));
      if (refit) jobs.reconvert(id);
      hub.broadcastConfig();
      sendJson(res, 200, { video: store.getVideo(id) ?? video });
      return true;
    }
    case 'DELETE ': {
      const trailer = store.videoMovie(id);   // a feed trailer deleted by hand: that movie never comes back
      if (trailer) store.banMovie(trailer.playlistId, trailer.movieId);
      jobs.remove(id);
      sendJson(res, 200, { ok: true });
      return true;
    }
    case 'POST /cancel':
      jobs.cancel(id);
      sendJson(res, 200, { video: store.getVideo(id) });
      return true;
    case 'POST /move': {
      const body = await readJson(req) as { playlistId?: unknown } | null;
      store.moveVideo(id, mustPlaylist(typeof body?.playlistId === 'string' ? body.playlistId : ''));
      hub.broadcastConfig();
      sendJson(res, 200, { video: store.getVideo(id) });
      return true;
    }
    case 'POST /retry':
      jobs.retry(id);
      sendJson(res, 200, { video: store.getVideo(id) });
      return true;
    default:
      throw new HttpError(405, 'method not allowed');
  }
}
