// YouTube downloads with yt-dlp, and keeping yt-dlp current (YouTube breaks it every so often). The server
// prefers its own copy in DATA_DIR/bin, which the control page can update; Homebrew's copy can't self-update.
import fs from 'node:fs';
import path from 'node:path';
import { runTool, VideoError } from './video-tools.ts';

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
const FORMAT = 'bv*[height<=1080]/b[height<=1080]/bv*/b';   // video only when possible, at most 1080p when offered
const UPDATE_TIMEOUT_MS = 120_000;
const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

/** Only https links to YouTube itself: no other sites, ports, credentials, or anything yt-dlp could take as an option. */
export function isYoutubeUrl(s: string): boolean {
  let u: URL;
  try { u = new URL(s); } catch { return false; }
  return u.protocol === 'https:' && YT_HOSTS.has(u.hostname) && u.port === '' && u.username === '' && u.password === '';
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
  if (!isYoutubeUrl(url)) throw new VideoError('only YouTube links can be added');
  let title = '', file = '', best = -1;
  const onLine = (line: string) => {
    const pct = /^pct\s+([\d.]+)%/.exec(line.trim());
    if (pct) { const f = Number(pct[1]) / 100; if (f > best && f <= 1) { best = f; o.onProgress?.(f); } return; }
    if (line.startsWith('title:')) title = line.slice(6).trim();
    else if (line.startsWith('file:')) file = line.slice(5).trim();
  };
  await runTool(o.bin, [
    '--ignore-config', '--no-playlist', '--no-mtime', '-f', FORMAT, '-o', path.join(outDir, 'dl.%(ext)s'),
    '--progress', '--newline', '--progress-template', 'download:pct %(progress._percent_str)s',
    '--print', 'before_dl:title:%(title)s', '--print', 'after_move:file:%(filepath)s',
    '--', url,
  ], { signal: o.signal, onStdoutLine: onLine, onStderrLine: onLine });
  if (!file || !fs.existsSync(file)) throw new VideoError("yt-dlp finished but didn't say where the video went");
  if (path.dirname(path.resolve(file)) !== path.resolve(outDir)) throw new VideoError('yt-dlp wrote the video somewhere unexpected');
  return { file, title };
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
