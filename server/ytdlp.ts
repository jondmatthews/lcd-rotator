// YouTube downloads with yt-dlp, and keeping yt-dlp current (YouTube breaks it every so often). The server
// prefers its own copy in DATA_DIR/bin, which the control page can update; Homebrew's copy can't self-update.
import fs from 'node:fs';
import path from 'node:path';
import { runTool, VideoError } from './video-tools.ts';
import { YT_HOSTS, YT_LIST_ID_RE, YT_VIDEO_ID_RE } from '../shared/youtube.ts';

const FORMAT = 'bv*[height<=1080]/b[height<=1080]/bv*/b';   // video only when possible, at most 1080p when offered
const UPDATE_TIMEOUT_MS = 120_000;
const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

// Pages that are many videos, not one (yt-dlp would walk every entry).
const LIST_PATHS = /^\/(playlist|channel\/|c\/|user\/|@)/;

/**
 * Only https links to one YouTube video: no other sites, ports, credentials, playlists or channels, and nothing
 * yt-dlp could take as an option. A backslash is refused outright: this parser reads it as "/", Python's as part
 * of the host, so the two could disagree about which server the link points at.
 */
export function isYoutubeUrl(s: string): boolean {
  if (s.includes('\\')) return false;
  let u: URL;
  try { u = new URL(s); } catch { return false; }
  return u.protocol === 'https:' && YT_HOSTS.has(u.hostname) && u.port === '' && u.username === '' && u.password === ''
    && !LIST_PATHS.test(u.pathname);
}

export function resolveYtdlp(dataDir: string, envPath: string | null): string {
  if (envPath) return envPath;
  const managed = path.join(dataDir, 'bin', 'yt-dlp');
  return fs.existsSync(managed) ? managed : 'yt-dlp';
}

export async function ytdlpVersion(bin: string): Promise<string | null> {
  let v: string | null = null;
  try {
    await runTool(bin, ['--version'], { onStdoutLine: (l) => { if (v === null && l.trim()) v = l.trim(); } });
  } catch { return null; }
  return v;
}

/** Download one video (no playlists) into outDir. Resolves with the file yt-dlp wrote and the video's title. */
export async function downloadVideo(url: string, outDir: string,
  o: { bin: string; signal?: AbortSignal; onProgress?(f: number): void }): Promise<{ file: string; title: string }> {
  if (!isYoutubeUrl(url)) throw new VideoError('only links to a single YouTube video can be added');
  const link = new URL(url).href;   // yt-dlp gets the normalised form, never the raw text
  let title = '', file = '', best = -1, live = false;
  const onLine = (line: string) => {
    const pct = /^pct\s+([\d.]+)%/.exec(line.trim());
    if (pct) { const f = Number(pct[1]) / 100; if (f > best && f <= 1) { best = f; o.onProgress?.(f); } return; }
    if (/does not pass filter/.test(line)) live = true;
    if (line.startsWith('title:')) title = line.slice(6).trim();
    else if (line.startsWith('file:')) file = line.slice(5).trim();
  };
  await runTool(o.bin, [
    '--ignore-config', '--no-playlist', '--playlist-items', '1', '--use-extractors', 'default,-generic',
    '--match-filters', '!is_live & live_status!=is_upcoming',
    '--js-runtimes', 'node',   // YouTube's JavaScript challenge needs a runtime; Node is always here
    '--no-mtime', '-f', FORMAT, '-o', path.join(outDir, 'dl.%(ext)s'),
    '--progress', '--newline', '--progress-template', 'download:pct %(progress._percent_str)s',
    '--print', 'before_dl:title:%(title)s', '--print', 'after_move:file:%(filepath)s',
    '--', link,
  ], { signal: o.signal, onStdoutLine: onLine, onStderrLine: onLine });
  if (live) throw new VideoError("live streams can't be added (only finished videos)");
  if (!file || !fs.existsSync(file)) throw new VideoError("yt-dlp finished but didn't say where the video went");
  if (path.dirname(path.resolve(file)) !== path.resolve(outDir)) throw new VideoError('yt-dlp wrote the video somewhere unexpected');
  return { file, title };
}

export interface PlaylistListing {
  title: string;
  entries: { id: string; title: string; durationSec: number | null }[];
  /** private, deleted, members-only, live or upcoming entries: left out, since they'd only fail */
  unavailable: number;
}

const LIST_SCAN = '1:500';   // enough to find 100 playable videos in any sane playlist, without walking huge ones
const LIST_TIMEOUT_MS = 60_000;
const GONE_TITLES = new Set(['[Private video]', '[Deleted video]']);
const OPEN_AVAILABILITY = new Set([null, undefined, 'public', 'unlisted']);

/** A playlist's title and videos, read with yt-dlp without downloading anything. */
export async function listPlaylist(listId: string, o: { bin: string; timeoutMs?: number }): Promise<PlaylistListing> {
  if (!YT_LIST_ID_RE.test(listId)) throw new VideoError("that isn't a YouTube playlist");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? LIST_TIMEOUT_MS);
  const out: string[] = [];
  try {
    await runTool(o.bin, [
      '--ignore-config', '--flat-playlist', '-J', '--playlist-items', LIST_SCAN, '--use-extractors', 'default,-generic',
      '--', `https://www.youtube.com/playlist?list=${listId}`,
    ], { signal: ac.signal, onStdoutLine: (l) => out.push(l) });
  } catch (e) {
    if (ac.signal.aborted) throw new VideoError('reading the playlist took too long');
    throw e;
  } finally { clearTimeout(timer); }
  let data: { title?: unknown; entries?: unknown };
  try { data = JSON.parse(out.join('\n')); } catch { throw new VideoError("yt-dlp's playlist listing couldn't be read"); }
  const entries: PlaylistListing['entries'] = [];
  let unavailable = 0;
  for (const raw of Array.isArray(data?.entries) ? data.entries : []) {
    const x = (raw ?? {}) as { id?: unknown; title?: unknown; duration?: unknown; live_status?: unknown; availability?: unknown };
    const title = typeof x.title === 'string' ? x.title : '';
    const ok = typeof x.id === 'string' && YT_VIDEO_ID_RE.test(x.id) && !GONE_TITLES.has(title)
      && x.live_status !== 'is_live' && x.live_status !== 'is_upcoming' && OPEN_AVAILABILITY.has(x.availability as string);
    if (!ok) { unavailable++; continue; }
    const d = typeof x.duration === 'number' && Number.isFinite(x.duration) && x.duration > 0 ? x.duration : null;
    entries.push({ id: x.id as string, title, durationSec: d });
  }
  return { title: typeof data?.title === 'string' ? data.title : '', entries, unavailable };
}

export function ytdlpAsset(platform: NodeJS.Platform, arch: string): string | null {
  if (platform === 'darwin') return 'yt-dlp_macos';
  if (platform === 'linux' && arch === 'x64') return 'yt-dlp_linux';
  if (platform === 'linux' && arch === 'arm64') return 'yt-dlp_linux_aarch64';
  return null;
}

/** Fetch the latest official release into DATA_DIR/bin/yt-dlp, check it runs, then swap it in. Returns its version. */
export async function updateYtdlp(dataDir: string, o: {
  fetchImpl?: typeof fetch; platform?: NodeJS.Platform; arch?: string; verify?: (bin: string) => Promise<string | null>;
} = {}): Promise<string> {
  const asset = ytdlpAsset(o.platform ?? process.platform, o.arch ?? process.arch);
  if (!asset) throw new VideoError("there's no yt-dlp download for this computer");
  const binDir = path.join(dataDir, 'bin');
  const tmp = path.join(binDir, 'yt-dlp.tmp');
  fs.mkdirSync(binDir, { recursive: true });
  try {
    let r: Response;
    try { r = await (o.fetchImpl ?? fetch)(RELEASES + asset, { signal: AbortSignal.timeout(UPDATE_TIMEOUT_MS) }); }
    catch (e) { throw new VideoError(`couldn't download yt-dlp (${e instanceof Error ? e.message : String(e)})`); }
    if (!r.ok) throw new VideoError(`couldn't download yt-dlp (HTTP ${r.status})`);
    fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()), { mode: 0o755 });
    fs.chmodSync(tmp, 0o755);
    const version = await (o.verify ?? ytdlpVersion)(tmp);
    if (!version) throw new VideoError("the downloaded yt-dlp didn't run");
    fs.renameSync(tmp, path.join(binDir, 'yt-dlp'));
    return version;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
