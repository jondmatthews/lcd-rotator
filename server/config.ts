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
    geocodeUrl: (env.OPEN_METEO_GEOCODE_URL ?? 'https://geocoding-api.open-meteo.com').replace(/\/+$/, ''),
  };
}
