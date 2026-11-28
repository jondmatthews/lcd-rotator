// Messages and config shared by the server and the display bundle.
import { DEFAULT_THEME, isTheme, THEMES, type Theme } from './themes.ts';

export type Role = 'device' | 'preview' | 'browser';
export type BootPath = 'live' | 'script-src' | 'cached' | 'dev';
/** sensorUnits: PC sensor temperatures (stats slide, Sensors page). weatherUnits: the clock slide's weather. theme: every slide's look. */
/** A place for the weather (Settings): every weather slide uses it. */
export interface Location { name: string; lat: number; lon: number }
/** location is always present (null when unset) in configs from the server; optional so older literals still type. */
export interface Prefs { sensorUnits: 'C' | 'F'; weatherUnits: 'C' | 'F'; clock24h: boolean; theme: Theme; location?: Location | null }

/** A valid place, or null. */
export function toLocation(v: unknown): Location | null {
  if (!isObj(v)) return null;
  const { name, lat, lon } = v as Record<string, unknown>;
  if (typeof name !== 'string' || !name.trim() || name.length > 200) return null;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) return null;
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) return null;
  return { name, lat, lon };
}
export interface SlideInstance {
  id: string;
  type: string;
  enabled: boolean;
  durationSec: number;
  settings: Record<string, unknown>;
}
export type SensorRole = 'cpuTemp' | 'cpuLoad' | 'gpuTemp' | 'gpuLoad' | 'coolant' | 'pump';
export const SENSOR_ROLES: SensorRole[] = ['cpuTemp', 'cpuLoad', 'gpuTemp', 'gpuLoad', 'coolant', 'pump'];
export type SensorMap = Record<SensorRole, string | null>;
/** A theme's background image (served from /media/backgrounds/<file>) and how it's shown. */
export interface Background { file: string; brightness: number; blur: number }
export type Backgrounds = Record<Theme, Background | null>;
export const BG_DEFAULTS = { brightness: 0.15, blur: 6 } as const;
export const BG_LIMITS = { brightness: [0.05, 0.4], blur: [0, 24] } as const;
export type PlayMode = 'full' | 'segment' | 'duration';
/** How a video plays on each visit: the whole thing, start→end, or playSec seconds from startSec (or a random point).
 *  resume: each visit keeps going from where the last one stopped (full/segment only). */
export interface PlaySettings { mode: PlayMode; startSec: number; endSec: number | null; playSec: number; random: boolean; resume: boolean }
/** A playable video as the display sees it (served from /media/videos/<file>). */
export interface PlayItem extends PlaySettings { id: string; title: string; file: string; poster: string; durationSec: number }
export interface Playlist { id: string; name: string; items: PlayItem[] }
export interface DisplayConfig { version: number; slidesVersion: number; slides: SlideInstance[]; prefs: Prefs; sensorMap: SensorMap; backgrounds: Backgrounds; playlists: Playlist[] }
/** What the video slide is playing: its range, where it was when the status was sent, and the next video. */
export interface VideoPos { id: string; posSec: number; startSec: number; endSec: number; nextId: string | null }
export interface SensorInfo {
  id: string; device: string; name: string; type: string; kind: string; units: string; value: string;
}
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type Command =
  | { name: 'pause' } | { name: 'resume' } | { name: 'next' } | { name: 'prev' }
  | { name: 'goto'; slideId: string }
  | { name: 'interrupt'; slideId: string; holdSec: number }
  | { name: 'playVideo'; videoId: string }
  | { name: 'nextVideo' }
  | { name: 'reload' };
export type ClientMessage =
  | { t: 'hello'; role: Role; displayVersion: string; loaderVersion: string; bootPath: BootPath; viewport: [number, number]; deviceId: string | null }
  | { t: 'status'; slideId: string | null; paused: boolean; fpsLimit: number | null; videoId: string | null; video: VideoPos | null }
  | { t: 'sensorCatalog'; sensors: SensorInfo[] }
  | { t: 'sensorValues'; values: Record<string, string> }
  | { t: 'log'; level: LogLevel; msg: string; data?: unknown; at: number };
export type ServerMessage = { t: 'config'; config: DisplayConfig } | { t: 'command'; command: Command };

const MAX_HOLD_SEC = 3600;
const ROLES: readonly string[] = ['device', 'preview', 'browser'];
const BOOT_PATHS: readonly string[] = ['live', 'script-src', 'cached', 'dev'];
const LEVELS: readonly string[] = ['debug', 'info', 'warn', 'error'];
const SENSOR_FIELDS = ['id', 'device', 'name', 'type', 'kind', 'units', 'value'] as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isSensorInfo(v: unknown): v is SensorInfo {
  return isObj(v) && SENSOR_FIELDS.every((f) => isStr(v[f]));
}

export function parseClientMessage(raw: string): ClientMessage | null {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!isObj(v)) return null;
  switch (v.t) {
    case 'hello': {
      const vp = v.viewport;
      if (!isStr(v.role) || !ROLES.includes(v.role)) return null;
      if (!isStr(v.bootPath) || !BOOT_PATHS.includes(v.bootPath)) return null;
      if (!isStr(v.displayVersion) || !isStr(v.loaderVersion)) return null;
      if (!Array.isArray(vp) || vp.length !== 2 || !isNum(vp[0]) || !isNum(vp[1])) return null;
      if (v.deviceId !== null && !isStr(v.deviceId)) return null;
      return {
        t: 'hello', role: v.role as Role, displayVersion: v.displayVersion, loaderVersion: v.loaderVersion,
        bootPath: v.bootPath as BootPath, viewport: [vp[0], vp[1]], deviceId: v.deviceId,
      };
    }
    case 'status':
      if (v.slideId !== null && !isStr(v.slideId)) return null;
      if (typeof v.paused !== 'boolean') return null;
      if (v.fpsLimit !== null && !isNum(v.fpsLimit)) return null;
      // videoId: what the video slide is playing; older displays don't send it.
      return { t: 'status', slideId: v.slideId, paused: v.paused, fpsLimit: v.fpsLimit, videoId: isStr(v.videoId) ? v.videoId : null, video: videoPos(v.video) };
    case 'sensorCatalog':
      if (!Array.isArray(v.sensors) || !v.sensors.every(isSensorInfo)) return null;
      return { t: 'sensorCatalog', sensors: v.sensors };
    case 'sensorValues':
      if (!isObj(v.values) || !Object.values(v.values).every(isStr)) return null;
      return { t: 'sensorValues', values: v.values as Record<string, string> };
    case 'log': {
      if (!isStr(v.level) || !LEVELS.includes(v.level) || !isStr(v.msg) || !isNum(v.at)) return null;
      const m: ClientMessage = { t: 'log', level: v.level as LogLevel, msg: v.msg, at: v.at };
      if ('data' in v) m.data = v.data;
      return m;
    }
    default:
      return null;
  }
}

/** A status's video position, or null when missing (older displays) or malformed. */
function videoPos(v: unknown): VideoPos | null {
  if (!isObj(v) || !isStr(v.id) || !isNum(v.posSec) || !isNum(v.startSec) || !isNum(v.endSec)) return null;
  return { id: v.id, posSec: v.posSec, startSec: v.startSec, endSec: v.endSec, nextId: isStr(v.nextId) ? v.nextId : null };
}

export function parseCommand(v: unknown): Command | null {
  if (!isObj(v)) return null;
  switch (v.name) {
    case 'pause': case 'resume': case 'next': case 'prev': case 'reload': case 'nextVideo':
      return { name: v.name };
    case 'goto':
      return isStr(v.slideId) && v.slideId ? { name: 'goto', slideId: v.slideId } : null;
    case 'playVideo':
      return isStr(v.videoId) && v.videoId ? { name: 'playVideo', videoId: v.videoId } : null;
    case 'interrupt':
      return isStr(v.slideId) && v.slideId && isNum(v.holdSec) && v.holdSec > 0 && v.holdSec <= MAX_HOLD_SEC
        ? { name: 'interrupt', slideId: v.slideId, holdSec: v.holdSec }
        : null;
    default:
      return null;
  }
}

const unit = (v: unknown): 'C' | 'F' | undefined => (v === 'C' || v === 'F' ? v : undefined);

/** Prefs from any version: the current shape, or the older single `units` (which applied to both). */
export function normalizePrefs(raw: unknown): Prefs {
  const p = isObj(raw) ? raw : {};
  const legacy = unit(p.units);
  return {
    sensorUnits: unit(p.sensorUnits) ?? legacy ?? 'C',
    weatherUnits: unit(p.weatherUnits) ?? legacy ?? 'C',
    clock24h: p.clock24h === true,
    theme: isTheme(p.theme) ? p.theme : DEFAULT_THEME,   // configs saved before themes have none
    location: toLocation(p.location),
  };
}

/** Backgrounds from any version: every theme present, null when unset or malformed (older configs have none). */
export function normalizeBackgrounds(raw: unknown): Backgrounds {
  const r = isObj(raw) ? raw : {};
  const out = {} as Backgrounds;
  for (const { id } of THEMES) {
    const b = r[id];
    out[id] = isObj(b) && isStr(b.file) && b.file !== '' && isNum(b.brightness) && isNum(b.blur)
      ? { file: b.file, brightness: b.brightness, blur: b.blur } : null;
  }
  return out;
}

const PLAY_MODES: readonly string[] = ['full', 'segment', 'duration'];
function isPlayItem(v: unknown): v is PlayItem {
  return isObj(v) && isStr(v.id) && isStr(v.title) && isStr(v.file) && v.file !== '' && isStr(v.poster) && isNum(v.durationSec)
    && isStr(v.mode) && PLAY_MODES.includes(v.mode) && isNum(v.startSec) && (v.endSec === null || isNum(v.endSec))
    && isNum(v.playSec) && typeof v.random === 'boolean' && (v.resume === undefined || typeof v.resume === 'boolean');
}

/** Playlists from any version: [] when missing (configs cached before videos); malformed entries dropped. */
export function normalizePlaylists(raw: unknown): Playlist[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((p): p is Obj => isObj(p) && isStr(p.id) && isStr(p.name) && Array.isArray(p.items))
    .map((p) => ({ id: p.id as string, name: p.name as string,
      items: (p.items as unknown[]).filter(isPlayItem).map((x) => ({ ...x, resume: x.resume === true })) }));   // resume: missing before Plan 3d
}
