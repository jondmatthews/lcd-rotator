// Typed wrappers for the server's REST API, used by the control page.
import type { SettingField } from '../display/slide-api.ts';
import type { RoleChoices } from '../shared/sensor-roles.ts';
import type { Theme } from '../shared/themes.ts';
import type {
  Command, DisplayConfig, Prefs, Role, SensorInfo, SensorMap, SensorRole, SlideInstance,
} from '../shared/protocol.ts';

export interface SlideTypeInfo { type: string; name: string; version: string; settings: SettingField[] }
export interface ClientInfo { id: number; role: Role; displayVersion: string; loaderVersion: string; bootPath: string; viewport: [number, number]; connectedAt: number }
export interface CurrentStatus { role: Role; slideId: string | null; paused: boolean; fpsLimit: number | null; videoId?: string | null; at: number }
export interface State { config: DisplayConfig; clients: ClientInfo[]; current: CurrentStatus | null; displayVersion: string | null }
export interface LogEntry { at: number; role: Role; level: 'debug' | 'info' | 'warn' | 'error'; msg: string; data?: unknown }
export interface SensorsState { catalog: SensorInfo[]; map: SensorMap; hiddenDevices: string[]; choices: Record<SensorRole, RoleChoices> }
export interface Place { name: string; admin1: string; country: string; lat: number; lon: number }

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

  return {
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
