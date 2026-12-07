import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { hostAllowed, originAllowed } from './access.ts';
import type { AppConfig } from './config.ts';
import { ClientGone, HttpError, readJson, sendJson } from './http-util.ts';
import { handleVideos } from './http-videos.ts';
import { createVideoJobs, type VideoJobs } from './video-jobs.ts';
import { VideoError } from './video-tools.ts';
import { handleYoutubePlaylists } from './http-youtube-playlists.ts';
import { handleTrailers } from './http-trailers.ts';
import { handleIntegrations, unifiHost } from './http-integrations.ts';
import { createUnifi, testUnifi, type Unifi } from './unifi.ts';
import { normalizePhoto as realNormalizePhoto } from './photos.ts';
import { createTmdb, type Tmdb } from './tmdb.ts';
import { createTrailerFeeds } from './trailer-feeds.ts';
import { downloadVideo, listPlaylist, resolveYtdlp, updateYtdlp as realUpdateYtdlp, ytdlpVersion, type PlaylistListing } from './ytdlp.ts';
import type { BundleSource } from './bundle.ts';
import type { Hub } from './hub.ts';
import { StoreConflict, StoreError, StoreMissing, type Store } from './store.ts';
import { backgroundFileName, BG_FILE_RE, ImageError, normalizeImage as realNormalizeImage, sniffImage } from './backgrounds.ts';
import { isTheme } from '../shared/themes.ts';
import type { SlideServerPart } from './slide-servers.ts';
import { registry } from '../display/slides.generated.ts';
import { choicesFor } from '../shared/sensor-roles.ts';
import { parseCommand, SENSOR_ROLES, type Prefs, type SensorMap, type SlideInstance } from '../shared/protocol.ts';

const MAX_IMAGE = 15 * 1024 * 1024;
const MAX_SLIDE_IMAGE = 30 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 8000;
const CONTROL_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.map': 'application/json',
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// Every request and WebSocket must come from somewhere we trust (see access.ts). Writes are stricter still: only the
// control page this server serves (same origin) and non-browser tools (no Origin), never the widget.
const refused = new Set<string>();
function accessAllowed(req: http.IncomingMessage, config: AppConfig, hasTicket = false): boolean {
  const { host, origin } = req.headers;
  if (hostAllowed(host, config.allowedHosts) && originAllowed(origin, host!, config.allowNullOrigin || hasTicket)) return true;
  const who = `${req.headers.upgrade ? 'WebSocket, ' : ''}origin ${JSON.stringify(origin)} (host ${JSON.stringify(host)})`;
  if (!refused.has(who) && refused.size < 100) { refused.add(who); console.warn(`request refused: ${who}`); }
  return false;
}
/** For a request accessAllowed let through: a page on another origin (the widget) may read the answer. */
function cors(req: http.IncomingMessage, res: http.ServerResponse): void {
  res.setHeader('Vary', 'Origin');
  const origin = req.headers.origin;
  if (origin === undefined) return;
  res.setHeader('Access-Control-Allow-Origin', origin === 'file://' || origin === 'null' ? '*' : origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

const YOUTUBE_OFF = 'YouTube downloads are off on this server (set YOUTUBE=1)';
/** A request that would lead to a YouTube download (or update the tool that does it). Removing things is never one. */
function wantsYoutube(req: http.IncomingMessage, p: string): boolean {
  if (READS.has(req.method ?? 'GET') || req.method === 'DELETE') return false;
  return p === '/api/tmdb' || p === '/api/yt-dlp/update' || p.startsWith('/api/youtube-playlists/') || /^\/api\/playlists\/[^/]+\/trailers(\/|$)/.test(p)
    || (p === '/api/videos' && (req.headers['content-type'] ?? '').startsWith('application/json'));
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
function crossSiteWrite(req: http.IncomingMessage): boolean {
  if (READS.has(req.method ?? 'GET')) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return false;
  const host = req.headers.host ?? '';
  return origin !== `http://${host}` && origin !== `https://${host}`;
}

function readBuffer(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) { reject(new HttpError(413, `image too large (${Math.round(max / 1024 / 1024)} MB max)`)); req.resume(); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) { reject(new HttpError(413, `image too large (${Math.round(max / 1024 / 1024)} MB max)`)); req.resume(); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (size <= max) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

// Runs the display in a desktop browser at the LCD's size, without the widget loader.
const DISPLAY_DEV_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>LCD Rotator - display (dev)</title>
<style>html,body{margin:0;background:#222}#app{width:1256px;height:696px;margin:24px auto;box-shadow:0 0 0 1px #444}</style>
</head><body><div id="app"></div>
<script>window.__rotatorBoot = { path: 'dev', serverUrl: location.origin, loaderVersion: 'none' };</script>
<script src="/display/display.js"></script></body></html>`;

// The display in preview mode, for a theme card on the control page (shown scaled in an iframe). Static: the
// theme is read from the query string by the page itself and validated by the display.
const DISPLAY_THUMB_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>LCD Rotator - theme preview</title>
<style>html,body{margin:0;background:#000;overflow:hidden}#app{width:1256px;height:696px}</style>
</head><body><div id="app"></div>
<script>window.__rotatorBoot = { path: 'dev', serverUrl: location.origin, loaderVersion: 'none' };
const params = new URLSearchParams(location.search);
window.__rotatorThumb = { theme: params.get('theme'), follow: params.get('follow') === '1' };</script>
<script src="/display/display.js"></script></body></html>`;

export interface ServerOpts {
  config: AppConfig;
  store: Store;
  hub: Hub;
  bundle: BundleSource;
  slideServers: Map<string, SlideServerPart>;
  fetchImpl?: typeof fetch;
  /** background image normaliser (tests inject a fake; default: ffmpeg at config.ffmpegPath) */
  normalizeImage?: (b: Buffer) => Promise<Buffer>;
  /** the video job queue (tests inject one with fake tools; default: real ffmpeg and yt-dlp) */
  jobs?: VideoJobs;
  /** TMDB for trailer feeds (default: the real API at config.tmdbUrl). */
  tmdb?: Tmdb;
  /** The UniFi console (tests inject a fake; default: HTTPS to Settings' host). */
  unifi?: Unifi;
  /** photo normaliser for slide parts (tests inject a fake; default: ffmpeg) */
  normalizePhoto?: (b: Buffer) => Promise<Buffer>;
  /** install the latest yt-dlp into DATA_DIR/bin (tests inject a fake) */
  updateYtdlp?: () => Promise<string>;
  /** read a YouTube playlist's videos (tests inject a fake; default: yt-dlp) */
  listYoutubePlaylist?: (listId: string) => Promise<PlaylistListing>;
}

export function createServer(opts: ServerOpts): http.Server {
  const { config, store, hub, bundle, slideServers } = opts;
  // Lets the widget open its WebSocket, whose Origin alone ("null") doesn't tell it from a website's sandboxed iframe.
  const wsTicket = crypto.randomBytes(16).toString('hex');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const normalizeImage = opts.normalizeImage ?? ((b: Buffer) => realNormalizeImage(b, { ffmpegPath: config.ffmpegPath }));
  const bgDir = path.join(config.dataDir, 'backgrounds');
  const ytdlpBin = () => resolveYtdlp(config.dataDir, config.ytdlpPath);
  const jobs = opts.jobs ?? createVideoJobs({
    store, dataDir: config.dataDir, ffmpegPath: config.ffmpegPath, ffprobePath: config.ffprobePath,
    tools: { download: async (url, dir, o) => {
      if (!config.youtube) throw new VideoError(YOUTUBE_OFF);   // one queued while it was on, or a retry
      return downloadVideo(url, dir, { bin: ytdlpBin(), ...o });
    } },
    onConfigChange: () => hub.broadcastConfig(),
  });
  let ytdlpCached: Promise<{ version: string | null; managed: boolean }> | null = null;
  const videoDeps = {
    store, jobs, hub, dataDir: config.dataDir, youtube: config.youtube,
    slideDefaults: (type: string) => Object.fromEntries((registry.get(type)?.settings ?? []).map((f) => [f.key, f.default])),
    ytdlpInfo: () => (ytdlpCached ??= (async () => {
      if (!config.youtube) return { version: null, managed: false };
      const bin = ytdlpBin();
      return { version: await ytdlpVersion(bin), managed: bin === path.join(config.dataDir, 'bin', 'yt-dlp') };
    })()),
    async updateYtdlp() {
      const v = await (opts.updateYtdlp ?? (() => realUpdateYtdlp(config.dataDir)))();
      ytdlpCached = null;
      return v;
    },
  };
  const tmdb = opts.tmdb ?? createTmdb({ baseUrl: config.tmdbUrl, fetch: fetchImpl });
  const feeds = createTrailerFeeds({ store, jobs, tmdb });
  const unifi = opts.unifi ?? createUnifi({
    host: () => unifiHost(store),
    key: (app) => store.secret(app === 'network' ? 'unifiNetworkKey' : 'unifiProtectKey'),
  });
  const trailerDeps = { store, tmdb, feeds };
  const playlistImportDeps = {
    store, jobs, hub,
    listYoutubePlaylist: opts.listYoutubePlaylist ?? ((listId: string) => listPlaylist(listId, { bin: ytdlpBin() })),
  };
  const removeBgFile = (file: string | null) => {
    if (file) fs.rmSync(path.join(bgDir, file), { force: true });
  };

  async function backgrounds(req: http.IncomingMessage, res: http.ServerResponse, theme: string): Promise<void> {
    if (!isTheme(theme)) throw new HttpError(404, `no theme "${theme}"`);
    switch (req.method) {
      case 'PUT': {
        const body = await readBuffer(req, MAX_IMAGE);
        if (!sniffImage(body)) throw new HttpError(415, 'that file isn\'t a JPEG, PNG or WebP image');
        const jpeg = await normalizeImage(body);
        const file = backgroundFileName(theme, jpeg);
        fs.mkdirSync(bgDir, { recursive: true });
        fs.writeFileSync(path.join(bgDir, file), jpeg);   // the file exists before the config points at it
        const { config: cfg, previous } = store.setBackgroundFile(theme, file);
        if (previous !== file) removeBgFile(previous);
        hub.broadcastConfig();
        return sendJson(res, 200, { config: cfg });
      }
      case 'PATCH': {
        const body = await readJson(req);
        if (!isObject(body)) throw new HttpError(400, 'body must be an object');
        const cfg = store.patchBackground(theme, body as { brightness?: number; blur?: number });
        hub.broadcastConfig();
        return sendJson(res, 200, { config: cfg });
      }
      case 'DELETE': {
        const { config: cfg, previous } = store.clearBackground(theme);
        removeBgFile(previous);
        hub.broadcastConfig();
        return sendJson(res, 200, { config: cfg });
      }
      default:
        throw new HttpError(405, 'method not allowed');
    }
  }

  function sendBackgroundFile(res: http.ServerResponse, name: string): void {
    if (!BG_FILE_RE.test(name)) throw new HttpError(404, 'not found');
    let data: Buffer;
    try { data = fs.readFileSync(path.join(bgDir, name)); } catch { throw new HttpError(404, 'not found'); }
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Length': data.length });
    res.end(data);
  }

  function sendControlFile(res: http.ServerResponse, rel: string): void {
    const file = rel === '' ? config.controlIndexPath : path.join(config.controlDistDir, rel);
    if (rel !== '' && (!file.startsWith(config.controlDistDir + path.sep) || rel.includes('..'))) throw new HttpError(404, 'not found');
    let data: Buffer;
    try { data = fs.readFileSync(file); } catch { throw new HttpError(404, 'not found'); }
    const type = CONTROL_TYPES[path.extname(file)] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(data);
  }

  async function geocode(q: string): Promise<unknown[]> {
    if (q.trim().length < 2) return [];
    let body: { results?: { name: string; admin1?: string; country?: string; latitude: number; longitude: number }[] };
    try {
      const r = await fetchImpl(`${config.geocodeUrl}/v1/search?${new URLSearchParams({ name: q.trim(), count: '5', language: 'en', format: 'json' })}`,
        { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      body = await r.json();
    } catch (e) {
      throw new HttpError(502, `geocoding failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return (body.results ?? []).map((x) => ({ name: x.name, admin1: x.admin1 ?? '', country: x.country ?? '', lat: x.latitude, lon: x.longitude }));
  }

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const key = `${req.method} ${url.pathname}`;

    if (req.method === 'GET' && url.pathname.startsWith('/control/')) {
      return sendControlFile(res, decodeURIComponent(url.pathname.slice('/control/'.length)));
    }
    const bgMatch = /^\/api\/backgrounds\/([^/]+)$/.exec(url.pathname);
    if (bgMatch) return backgrounds(req, res, bgMatch[1]!);
    if (req.method === 'GET' && url.pathname.startsWith('/media/backgrounds/')) {
      let name: string;
      try { name = decodeURIComponent(url.pathname.slice('/media/backgrounds/'.length)); } catch { throw new HttpError(404, 'not found'); }
      return sendBackgroundFile(res, name);
    }
    if (!config.youtube && wantsYoutube(req, url.pathname)) throw new HttpError(403, YOUTUBE_OFF);
    if (await handleTrailers(req, res, url, trailerDeps)) return;
    if (await handleIntegrations(req, res, url, { store, testUnifi: () => testUnifi(unifi) })) return;
    if (await handleYoutubePlaylists(req, res, url, playlistImportDeps)) return;
    if (await handleVideos(req, res, url, videoDeps)) return;
    const slideMatch = /^\/api\/slides\/([a-z0-9-]+)(\/.*)?$/.exec(url.pathname);
    if (slideMatch) {
      const part = slideServers.get(slideMatch[1]!);
      if (!part) throw new HttpError(404, `no server part for slide type "${slideMatch[1]}"`);
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && Number(req.headers['content-length'] ?? 0) > 0;
      const isImage = /^image\//.test(String(req.headers['content-type'] ?? ''));
      const body = !hasBody ? undefined : isImage ? await readBuffer(req, MAX_SLIDE_IMAGE) : await readJson(req);
      const out = await part.handle({ method: req.method ?? 'GET', path: slideMatch[2] ?? '/', query: url.searchParams, body });
      if (out.bytes) {
        res.writeHead(out.status, { 'Content-Type': out.contentType ?? 'application/octet-stream', 'Content-Length': out.bytes.length,
          'Cache-Control': out.cacheSeconds ? `public, max-age=${out.cacheSeconds}` : 'no-store' });
        return void res.end(out.bytes);
      }
      return sendJson(res, out.status, out.body);
    }

    switch (key) {
      case 'GET /':
        res.writeHead(302, { Location: '/control/' });
        return void res.end();
      case 'GET /display/dev.html':
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return void res.end(DISPLAY_DEV_HTML);
      case 'GET /display/thumb.html':
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return void res.end(DISPLAY_THUMB_HTML);
      case 'GET /display/manifest.json': {
        const b = bundle.current();
        if (!b) throw new HttpError(503, 'display bundle not built');
        return sendJson(res, 200, { version: b.version, url: `/display/display.js?v=${b.version}` });
      }
      case 'GET /display/display.js': {
        const b = bundle.current();
        if (!b) throw new HttpError(503, 'display bundle not built');
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        return void res.end(b.code);
      }
      case 'GET /widget/lcd-rotator.icuewidget': {
        let data: Buffer;
        try { data = fs.readFileSync(config.widgetPackagePath); } catch { throw new HttpError(404, 'widget not packaged yet (npm run package:widget)'); }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="lcd-rotator.icuewidget"',
          'Content-Length': data.length,
        });
        return void res.end(data);
      }
      case 'GET /api/ws-ticket':
        return sendJson(res, 200, { ticket: wsTicket });
      case 'GET /api/state':
        return sendJson(res, 200, {
          config: store.getConfig(), clients: hub.clients(), current: hub.current(),
          displayVersion: bundle.current()?.version ?? null, youtube: config.youtube,
        });
      case 'PUT /api/slides': {
        const body = await readJson(req);
        if (!isObject(body) || typeof body.version !== 'number' || !Array.isArray(body.slides)) {
          throw new HttpError(400, 'body must be {version, slides}');
        }
        let config2;
        try {
          config2 = store.setSlides(body.slides as SlideInstance[], body.version);
        } catch (e) {
          if (e instanceof StoreConflict) throw new HttpError(409, 'slides changed elsewhere', { config: store.getConfig() });
          throw e;
        }
        hub.broadcastConfig();
        return sendJson(res, 200, config2);
      }
      case 'GET /api/slide-types':
        return sendJson(res, 200, [...registry.values()].map((m) => ({ type: m.type, name: m.name, description: m.description, version: m.version, settings: m.settings })));
      case 'GET /api/sensors': {
        const st = store.getSensorState();
        const live = hub.sensorValues();   // the saved catalog's values are a snapshot; overlay the LCD's latest
        const catalog = st.catalog.map((s) => (live[s.id] !== undefined ? { ...s, value: live[s.id]! } : s));
        const choices = Object.fromEntries(SENSOR_ROLES.map((r) => [r, choicesFor(r, catalog, st.hiddenDevices)]));
        return sendJson(res, 200, { ...st, catalog, choices });
      }
      case 'PUT /api/sensors/map': {
        const body = await readJson(req);
        if (!isObject(body)) throw new HttpError(400, 'body must be an object of role -> sensor id');
        const config2 = store.setSensorMap(body as Partial<SensorMap>);
        hub.broadcastConfig();
        return sendJson(res, 200, config2);
      }
      case 'PUT /api/sensors/hidden-devices': {
        store.setHiddenDevices((await readJson(req)) as string[]);
        return sendJson(res, 200, { hiddenDevices: store.getSensorState().hiddenDevices });
      }
      case 'GET /api/geocode':
        return sendJson(res, 200, await geocode(url.searchParams.get('q') ?? ''));
      case 'PATCH /api/prefs': {
        const body = await readJson(req);
        if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'prefs must be an object');
        const config2 = store.patchPrefs(body as Partial<Prefs>);
        hub.broadcastConfig();
        return sendJson(res, 200, config2);
      }
      case 'POST /api/commands': {
        const cmd = parseCommand(await readJson(req));
        if (!cmd) throw new HttpError(400, 'invalid command');
        if (cmd.name === 'playVideo') {
          if (!store.getVideo(cmd.videoId)?.file) throw new HttpError(409, "That video isn't ready to play yet");
          const playlists = store.listPlaylists();
          const want = store.playlistOf(cmd.videoId) ?? 'main';
          // A slide's playlist that no longer exists plays Main.
          const effective = (s: SlideInstance) => {
            const p = typeof s.settings.playlist === 'string' ? s.settings.playlist : 'main';
            return playlists.some((x) => x.id === p) ? p : 'main';
          };
          if (!store.getConfig().slides.some((s) => s.enabled && s.type === 'video' && effective(s) === want)) {
            const name = playlists.find((x) => x.id === want)?.name ?? 'Main';
            throw new HttpError(409, `Add a Video slide for ${name} first (on the Slides page)`);
          }
        }
        return sendJson(res, 200, { reached: hub.sendCommand(cmd) });
      }
      case 'GET /api/logs': {
        const since = url.searchParams.get('since');
        return sendJson(res, 200, hub.logs(since === null ? undefined : Number(since)));
      }
      default:
        throw new HttpError(404, 'not found');
    }
  }

  const server = http.createServer((req, res) => {
    // Only our own pages may frame ours: a hidden frame could turn clicks on another website into changes here.
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    if (!accessAllowed(req, config)) { sendJson(res, 403, { error: 'refused: see "Security" in the README (ALLOWED_HOSTS adds a host name)' }); req.resume(); return; }
    cors(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    if (crossSiteWrite(req)) { sendJson(res, 403, { error: 'changes are only accepted from this server\'s own control page' }); req.resume(); return; }
    route(req, res).catch((e: unknown) => {
      if (e instanceof ClientGone) { res.destroy(); return; }   // e.g. an upload aborted halfway: no one to answer
      const status = e instanceof HttpError ? e.status : e instanceof StoreMissing ? 404 : e instanceof StoreError ? 400
        : e instanceof ImageError || e instanceof VideoError ? 422 : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) sendJson(res, status, { error: e instanceof Error ? e.message : String(e), ...(e instanceof HttpError ? e.body : {}) });
      else res.end();
    });
  });
  if (!opts.jobs) {
    // The real server: feeds run on their own timer (tests drive them through the routes instead).
    if (config.youtube) feeds.start();   // off: nothing is fetched, and trailers already here are left alone
    server.on('close', () => { feeds.close(); jobs.close(); });
  }
  // Slide server parts start with what they need from the server, and stop with it.
  for (const part of slideServers.values()) {
    try {
      part.init?.({
        dataDir: config.dataDir, now: () => Date.now(), fetch: fetchImpl,
        secret: (name) => store.secret(name),
        sensorValues: () => hub.sensorValues(),
        sensorMap: () => store.getSensorState().map,
        slideIds: () => store.getConfig().slides.map((s) => s.id),
        normalizePhoto: opts.normalizePhoto ?? ((b: Buffer) => realNormalizePhoto(b, { ffmpegPath: config.ffmpegPath })),
        unifi,
        log: (msg) => console.log(`[${part.type}] ${msg}`),
      });
    } catch (e) { console.error(`slide server part "${part.type}" failed to start`, e); }
  }
  server.on('close', () => { for (const part of slideServers.values()) { try { part.close?.(); } catch { /* stopping anyway */ } } });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});   // a client that hangs up mid-refusal must not take the server down
    const url = URL.parse(req.url ?? '/', 'http://x');
    if (!accessAllowed(req, config, url?.searchParams.get('ticket') === wsTicket)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); return; }
    if (url?.pathname === '/ws') hub.handleUpgrade(req, socket, head);
    else socket.destroy();
  });
  return server;
}
