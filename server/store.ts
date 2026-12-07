import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  BG_DEFAULTS, BG_LIMITS, normalizeBackgrounds, normalizePrefs, SENSOR_ROLES, toLocation,
  type Background, type DisplayConfig, type Prefs, type SensorInfo, type SensorMap, type SlideInstance,
} from '../shared/protocol.ts';
import { effectiveMap, emptySensorMap } from '../shared/sensor-roles.ts';
import { DEFAULT_THEME, isTheme, THEMES, type Theme } from '../shared/themes.ts';
import { videoMethods, videoTables, type VideoStore } from './store-videos.ts';
import { trailerMethods, trailerTables, type TrailerStore } from './store-trailers.ts';

export class StoreError extends Error {}
/** A save based on an older config version (someone else saved in between). */
export class StoreConflict extends StoreError {}
/** The thing to change doesn't exist (e.g. sliders for a theme with no background image). */
export class StoreMissing extends StoreError {}

/** map = what the LCD uses (effective); chosen = the user's explicit picks (null = use the recommendation). */
export interface SensorState { map: SensorMap; chosen: SensorMap; hiddenDevices: string[]; catalog: SensorInfo[] }

export interface Store extends VideoStore, TrailerStore {
  getConfig(): DisplayConfig;
  setSlides(slides: SlideInstance[], expectedVersion?: number): DisplayConfig;
  patchPrefs(p: Partial<Prefs>): DisplayConfig;
  getSensorState(): SensorState;
  setSensorMap(patch: Partial<SensorMap>): DisplayConfig;
  setHiddenDevices(devices: string[]): void;
  /** Point a theme at a new image file (keeps its sliders, or the defaults). Returns the file it replaced. */
  setBackgroundFile(theme: Theme, file: string): { config: DisplayConfig; previous: string | null };
  /** Change a theme's brightness/blur. StoreError when out of range, StoreMissing when it has no image. */
  patchBackground(theme: Theme, p: { brightness?: number; blur?: number }): DisplayConfig;
  /** Remove a theme's image. Returns the file it pointed at. */
  clearBackground(theme: Theme): { config: DisplayConfig; previous: string | null };
  /** Persist a catalog reported by the real LCD (also becomes the live catalog). */
  saveCatalog(catalog: SensorInfo[]): void;
  /** Use a catalog for this session only (a desktop dev display before any LCD has reported). */
  setLiveCatalog(catalog: SensorInfo[]): void;
  /** true once the real LCD has reported a catalog */
  hasSavedCatalog(): boolean;
  /** Server-only secrets (integration keys and hosts); never part of the display config. */
  secret(name: string): string | null;
  setSecret(name: string, value: string | null): void;
  close(): void;
}

const SCHEMA_VERSION = '3';

const MIN_DURATION_SEC = 3;
const MAX_DURATION_SEC = 86_400;

const SEED_SLIDES: SlideInstance[] = [
  { id: 'clock-1', type: 'clock-weather', enabled: true, durationSec: 20, settings: {} },
  { id: 'test-card-1', type: 'test-card', enabled: false, durationSec: 15, settings: { fps: 30 } },
];
const SEED_PREFS: Prefs = { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: DEFAULT_THEME, location: null };

function validateSlides(slides: unknown): SlideInstance[] {
  if (!Array.isArray(slides)) throw new StoreError('slides must be an array');
  const seen = new Set<string>();
  return slides.map((s, i) => {
    if (typeof s !== 'object' || s === null) throw new StoreError(`slide ${i} must be an object`);
    const { id, type, enabled, durationSec, settings } = s as Record<string, unknown>;
    if (typeof id !== 'string' || !id) throw new StoreError(`slide ${i}: id must be a non-empty string`);
    if (seen.has(id)) throw new StoreError(`duplicate slide id "${id}"`);
    seen.add(id);
    if (typeof type !== 'string' || !type) throw new StoreError(`slide "${id}": type must be a non-empty string`);
    if (typeof enabled !== 'boolean') throw new StoreError(`slide "${id}": enabled must be a boolean`);
    if (typeof durationSec !== 'number' || !Number.isInteger(durationSec) || durationSec < MIN_DURATION_SEC || durationSec > MAX_DURATION_SEC) {
      throw new StoreError(`slide "${id}": durationSec must be an integer from ${MIN_DURATION_SEC} to ${MAX_DURATION_SEC}`);
    }
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
      throw new StoreError(`slide "${id}": settings must be an object`);
    }
    return { id, type, enabled, durationSec, settings: settings as Record<string, unknown> };
  });
}

function validatePrefs(p: Prefs): Prefs {
  if (p.sensorUnits !== 'C' && p.sensorUnits !== 'F') throw new StoreError('sensorUnits must be "C" or "F"');
  if (p.weatherUnits !== 'C' && p.weatherUnits !== 'F') throw new StoreError('weatherUnits must be "C" or "F"');
  if (typeof p.clock24h !== 'boolean') throw new StoreError('clock24h must be a boolean');
  if (!isTheme(p.theme)) throw new StoreError(`theme must be one of ${THEMES.map((t) => t.id).join(', ')}`);
  const location = p.location === null || p.location === undefined ? null : toLocation(p.location);
  if (p.location != null && !location) throw new StoreError('location must be { name, lat (-90 to 90), lon (-180 to 180) } or null');
  return { sensorUnits: p.sensorUnits, weatherUnits: p.weatherUnits, clock24h: p.clock24h, theme: p.theme, location };
}

export function openStore(dbPath: string): Store {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS slides (
      id TEXT PRIMARY KEY, position INTEGER NOT NULL, type TEXT NOT NULL,
      enabled INTEGER NOT NULL, duration_sec INTEGER NOT NULL, settings TEXT NOT NULL
    );
  `);

  const getMeta = db.prepare('SELECT value FROM meta WHERE key = ?');
  const putMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const insertSlide = db.prepare('INSERT INTO slides (id, position, type, enabled, duration_sec, settings) VALUES (?, ?, ?, ?, ?, ?)');
  const selectSlides = db.prepare('SELECT id, type, enabled, duration_sec, settings FROM slides ORDER BY position');

  const meta = (key: string): string | undefined => (getMeta.get(key) as { value: string } | undefined)?.value;

  function tx(fn: () => void): void {
    db.exec('BEGIN');
    try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  function writeSlides(slides: SlideInstance[]): void {
    db.exec('DELETE FROM slides');
    slides.forEach((s, i) => insertSlide.run(s.id, i, s.type, s.enabled ? 1 : 0, s.durationSec, JSON.stringify(s.settings)));
  }
  function bump(): void {
    putMeta.run('version', String(Number(meta('version') ?? '0') + 1));
  }

  if (meta('version') === undefined) {
    tx(() => {
      writeSlides(SEED_SLIDES);
      putMeta.run('prefs', JSON.stringify(SEED_PREFS));
      putMeta.run('version', '1');
    });
  }
  videoTables(db);   // v2 -> v3: videos and playlists (new tables only)
  trailerTables(db);   // Plan 3e: trailer feeds (new tables, one new videos column)
  // v1 -> v2: sensor roles, hidden devices and the last catalog. Slides and prefs are untouched.
  if (meta('schema') !== SCHEMA_VERSION) {
    tx(() => {
      if (meta('sensorMap') === undefined) putMeta.run('sensorMap', JSON.stringify(emptySensorMap()));
      if (meta('hiddenDevices') === undefined) putMeta.run('hiddenDevices', '[]');
      if (meta('catalog') === undefined) putMeta.run('catalog', '[]');
      putMeta.run('schema', SCHEMA_VERSION);
    });
  }
  // The weather location moved from each weather slide to Settings (prefs): an older database takes the first
  // slide's place, once (after that prefs has the key, even when cleared on purpose).
  {
    const v = meta('prefs');
    const stored = v === undefined ? null : (JSON.parse(v) as Record<string, unknown> | null);
    if (stored && typeof stored === 'object' && !('location' in stored)) {
      const rows = selectSlides.all() as { settings: string }[];
      const found = rows.map((r) => toLocation((JSON.parse(r.settings) as { location?: unknown }).location)).find((l) => l !== null) ?? null;
      putMeta.run('prefs', JSON.stringify({ ...stored, location: found }));
    }
  }
  if (meta('slidesVersion') === undefined) putMeta.run('slidesVersion', meta('version') ?? '1');
  const videos = videoMethods(db, {
    tx, bump, meta, putMeta: (k, v) => { putMeta.run(k, v); }, errors: { StoreError, StoreConflict, StoreMissing },
  });
  const trailers = trailerMethods(db, {
    meta, putMeta: (k, v) => { putMeta.run(k, v); }, deleteMeta: (k) => { db.prepare('DELETE FROM meta WHERE key = ?').run(k); },
    missing: (m) => new StoreMissing(m),
  });
  let liveCatalog: SensorInfo[] | null = null;   // in-memory only; see setLiveCatalog
  const json = <T>(key: string, fallback: T): T => {
    const v = meta(key);
    return v === undefined ? fallback : (JSON.parse(v) as T);
  };

  const chosen = (): SensorMap => ({ ...emptySensorMap(), ...json<Partial<SensorMap>>('sensorMap', {}) });
  const catalogNow = (): SensorInfo[] => liveCatalog ?? json<SensorInfo[]>('catalog', []);

  function getConfig(): DisplayConfig {
    const rows = selectSlides.all() as { id: string; type: string; enabled: number; duration_sec: number; settings: string }[];
    return {
      version: Number(meta('version')),
      slides: rows.map((r) => ({
        id: r.id, type: r.type, enabled: r.enabled === 1, durationSec: r.duration_sec, settings: JSON.parse(r.settings),
      })),
      prefs: normalizePrefs(json<unknown>('prefs', SEED_PREFS)),
      slidesVersion: Number(meta('slidesVersion')),
      sensorMap: effectiveMap(chosen(), catalogNow()),
      backgrounds: normalizeBackgrounds(json<unknown>('backgrounds', {})),
      playlists: videos.playlists(),
    };
  }
  const putBackgrounds = (theme: Theme, bg: Background | null) => {
    putMeta.run('backgrounds', JSON.stringify({ ...normalizeBackgrounds(json<unknown>('backgrounds', {})), [theme]: bg }));
    bump();
  };

  return {
    ...videos,
    ...trailers,
    deletePlaylist(id) {
      const ids = videos.deletePlaylist(id);
      trailers.forgetTrailerPlaylist(id);
      return ids;
    },
    moveVideo(videoId, playlistId) {
      videos.moveVideo(videoId, playlistId);
      trailers.untagTrailer(videoId);   // a moved trailer is an ordinary video in its new playlist
    },
    getConfig,
    setSlides(slides, expectedVersion) {
      const valid = validateSlides(slides);
      tx(() => {
        // Only another slide save conflicts; prefs or sensor changes don't touch slidesVersion.
        if (expectedVersion !== undefined && expectedVersion !== Number(meta('slidesVersion'))) {
          throw new StoreConflict(`slides changed since version ${expectedVersion} (now ${meta('slidesVersion')})`);
        }
        writeSlides(valid);
        putMeta.run('slidesVersion', String(Number(meta('slidesVersion')) + 1));
        bump();
      });
      return getConfig();
    },
    getSensorState() {
      return { map: getConfig().sensorMap, chosen: chosen(), hiddenDevices: json<string[]>('hiddenDevices', []), catalog: catalogNow() };
    },
    setSensorMap(patch) {
      for (const [role, id] of Object.entries(patch)) {
        if (!(SENSOR_ROLES as string[]).includes(role)) throw new StoreError(`unknown sensor role "${role}"`);
        if (id !== null && typeof id !== 'string') throw new StoreError(`sensor id for "${role}" must be a string or null`);
      }
      const next = { ...chosen(), ...patch };
      tx(() => { putMeta.run('sensorMap', JSON.stringify(next)); bump(); });
      return getConfig();
    },
    setHiddenDevices(devices) {
      if (!Array.isArray(devices) || !devices.every((d) => typeof d === 'string')) throw new StoreError('hidden devices must be an array of strings');
      putMeta.run('hiddenDevices', JSON.stringify(devices));
    },
    saveCatalog(catalog) {
      putMeta.run('catalog', JSON.stringify(catalog));
      liveCatalog = null;
    },
    setLiveCatalog(catalog) {
      liveCatalog = catalog;
    },
    hasSavedCatalog: () => json<SensorInfo[]>('catalog', []).length > 0,
    setBackgroundFile(theme, file) {
      const previous = getConfig().backgrounds[theme];
      const next: Background = { brightness: BG_DEFAULTS.brightness, blur: BG_DEFAULTS.blur, ...previous, file };
      tx(() => putBackgrounds(theme, next));
      return { config: getConfig(), previous: previous?.file ?? null };
    },
    patchBackground(theme, p) {
      const current = getConfig().backgrounds[theme];
      if (!current) throw new StoreMissing(`theme "${theme}" has no background image`);
      const next = { ...current };
      if (p.brightness !== undefined) {
        const [lo, hi] = BG_LIMITS.brightness;
        if (typeof p.brightness !== 'number' || !(p.brightness >= lo && p.brightness <= hi)) throw new StoreError(`brightness must be a number from ${lo} to ${hi}`);
        next.brightness = p.brightness;
      }
      if (p.blur !== undefined) {
        const [lo, hi] = BG_LIMITS.blur;
        if (typeof p.blur !== 'number' || !Number.isInteger(p.blur) || p.blur < lo || p.blur > hi) throw new StoreError(`blur must be a whole number from ${lo} to ${hi}`);
        next.blur = p.blur;
      }
      tx(() => putBackgrounds(theme, next));
      return getConfig();
    },
    clearBackground(theme) {
      const previous = getConfig().backgrounds[theme];
      if (previous) tx(() => putBackgrounds(theme, null));
      return { config: getConfig(), previous: previous?.file ?? null };
    },
    patchPrefs(p) {
      // A legacy {units} patch (older control page) sets both.
      const legacy = (p as { units?: unknown }).units;
      const both = legacy === undefined ? {} : { sensorUnits: legacy, weatherUnits: legacy };
      const { units: _u, ...rest } = p as Partial<Prefs> & { units?: unknown };
      const next = validatePrefs({ ...getConfig().prefs, ...both, ...rest } as Prefs);
      tx(() => { putMeta.run('prefs', JSON.stringify(next)); bump(); });
      return getConfig();
    },
    secret: (name) => meta(`secret.${name}`) ?? null,
    setSecret(name, value) {
      if (value === null) db.prepare('DELETE FROM meta WHERE key = ?').run(`secret.${name}`);
      else putMeta.run(`secret.${name}`, value);
    },
    close() { db.close(); },
  };
}
