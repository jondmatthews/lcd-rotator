import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  libraryDir: string | null;
  displayBundlePath: string;
  widgetPackagePath: string;
  controlIndexPath: string;
  controlDistDir: string;
  geocodeUrl: string;
  /** ffmpeg for background images (FFMPEG_PATH; default: the one on PATH) */
  ffmpegPath: string;
  /** ffprobe for videos (FFPROBE_PATH; default: the one on PATH) */
  ffprobePath: string;
  /** yt-dlp (YTDLP_PATH); null: the server's own copy in DATA_DIR/bin when present, else the one on PATH */
  ytdlpPath: string | null;
  /** TMDB API base for trailer feeds (TMDB_URL; tests and the smoke run point it at a fake) */
  tmdbUrl: string;
  /** public host names to answer to, besides addresses and local names (ALLOWED_HOSTS, comma-separated; see access.ts) */
  allowedHosts: string[];
  /** accept Origin "null" (ALLOW_NULL_ORIGIN=1): the smoke test only */
  allowNullOrigin: boolean;
  /** YouTube downloads and the trailer feeds that use them (YOUTUBE=1; off by default) */
  youtube: boolean;
}

const repoRoot = path.resolve(import.meta.dirname, '..');

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const rawPort = env.PORT ?? '8787';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`PORT must be an integer 0-65535 (got "${rawPort}")`);
  }
  return {
    port,
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(repoRoot, env.DATA_DIR ?? 'data'),
    libraryDir: env.LIBRARY_DIR ? path.resolve(env.LIBRARY_DIR) : null,
    displayBundlePath: path.join(repoRoot, 'dist/display/display.js'),
    widgetPackagePath: path.join(repoRoot, 'dist/widget/lcd-rotator.icuewidget'),
    controlIndexPath: path.join(repoRoot, 'control/index.html'),
    controlDistDir: path.join(repoRoot, 'dist/control'),
    ffmpegPath: env.FFMPEG_PATH ?? 'ffmpeg',
    ffprobePath: env.FFPROBE_PATH ?? 'ffprobe',
    ytdlpPath: env.YTDLP_PATH ?? null,
    tmdbUrl: (env.TMDB_URL ?? 'https://api.themoviedb.org/3').replace(/\/+$/, ''),
    allowedHosts: (env.ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
    youtube: env.YOUTUBE === '1',
    allowNullOrigin: env.ALLOW_NULL_ORIGIN === '1',
    geocodeUrl: (env.OPEN_METEO_GEOCODE_URL ?? 'https://geocoding-api.open-meteo.com').replace(/\/+$/, ''),
  };
}
