import type { Scheduler } from './rotation.ts';
import type { SensorInfo } from '../shared/protocol.ts';

// Shape of iCUE's Sensors Data Provider plugin (window.plugins.Sensorsdataprovider).
// Every getter answers asynchronously through the asyncResponse signal.
export interface SensorPlugin {
  asyncResponse: { connect(cb: (id: string, value: unknown) => void): void };
  sensorValueChanged: { connect(cb: (id: string, value: string) => void): void };
  getAllSensorIds(req: string): void;
  getSensorName(req: string, id: string): void;
  getSensorDeviceName(req: string, id: string): void;
  getSensorType(req: string, id: string): void;
  getSensorKind(req: string, id: string): void;
  getSensorUnits(req: string, id: string): void;
  getSensorValue(req: string, id: string): void;
}

export interface SensorSource {
  list(): Promise<SensorInfo[]>;
  value(id: string): string | null;
  subscribe(cb: (id: string, value: string) => void): () => void;
}

function normalizeIds(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string') {
    try {
      const parsed: unknown = JSON.parse(v);
      if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    } catch { /* not JSON */ }
    return v.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function makeValueStore() {
  const values = new Map<string, string>();
  const subs = new Set<(id: string, value: string) => void>();
  return {
    values,
    set(id: string, value: string) {
      values.set(id, value);
      for (const cb of subs) cb(id, value);
    },
    subscribe(cb: (id: string, value: string) => void) {
      subs.add(cb);
      return () => { subs.delete(cb); };
    },
  };
}

export function pluginSensorSource(plugin: SensorPlugin, sched: Scheduler, timeoutMs = 4000): SensorSource {
  const pending = new Map<string, (v: unknown) => void>();
  let seq = 0;
  // iCUE may coerce request ids to integers, so start with plain numbers; if the very first call goes
  // unanswered, switch to string ids ("r1") for the rest of the session.
  let stringIds = false;
  const store = makeValueStore();

  plugin.asyncResponse.connect((id, value) => {
    const cb = pending.get(String(id));
    if (cb) { pending.delete(String(id)); cb(value); }
  });
  plugin.sensorValueChanged.connect((id, value) => store.set(String(id), String(value)));

  // Resolves with the plugin's answer, or undefined when it never answers.
  function call(method: keyof SensorPlugin, ...args: string[]): Promise<unknown> {
    const req = stringIds ? `r${++seq}` : String(++seq);
    return new Promise((resolve) => {
      const timer = sched.setTimeout(() => { pending.delete(req); resolve(undefined); }, timeoutMs);
      pending.set(req, (v) => { sched.clearTimeout(timer); resolve(v); });
      try {
        (plugin[method] as (...a: unknown[]) => void)(stringIds ? req : Number(req), ...args);
      } catch {
        sched.clearTimeout(timer);
        pending.delete(req);
        resolve(undefined);
      }
    });
  }
  const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));

  return {
    async list() {
      let raw = await call('getAllSensorIds');
      if (raw === undefined && !stringIds) { stringIds = true; raw = await call('getAllSensorIds'); }
      const ids = normalizeIds(raw);
      return Promise.all(ids.map(async (id) => {
        const [name, device, type, kind, units, value] = await Promise.all([
          call('getSensorName', id), call('getSensorDeviceName', id), call('getSensorType', id),
          call('getSensorKind', id), call('getSensorUnits', id), call('getSensorValue', id),
        ]);
        const info: SensorInfo = { id, device: str(device), name: str(name), type: str(type), kind: str(kind), units: str(units), value: str(value) };
        if (info.value && !store.values.has(id)) store.values.set(id, info.value);
        return info;
      }));
    },
    value: (id) => store.values.get(id) ?? null,
    subscribe: store.subscribe,
  };
}

// Plausible stand-ins for the Titan's sensors, for working in a desktop browser.
const MOCK: (Omit<SensorInfo, 'value'> & { base: number; jitter: number })[] = [
  { id: 'mock-coolant', device: 'iCUE LINK System Hub', name: 'iCUE LINK TITAN II: Coolant Temp', type: 'temperature', kind: 'default', units: '°C', base: 28, jitter: 0.4 },
  { id: 'mock-pump', device: 'iCUE LINK System Hub', name: 'iCUE LINK TITAN II: Pump', type: 'pump', kind: 'default', units: 'RPM', base: 2066, jitter: 15 },
  { id: 'mock-cpu-temp', device: 'AMD Ryzen 9 9900X', name: 'Package', type: 'temperature', kind: 'package', units: '°C', base: 50, jitter: 4 },
  { id: 'mock-cpu-load', device: 'AMD Ryzen 9 9900X', name: 'Load', type: 'load', kind: 'default', units: '%', base: 8, jitter: 6 },
  { id: 'mock-gpu-load', device: 'NVIDIA GeForce RTX 4070 Ti SUPER', name: 'Load', type: 'load', kind: 'gpu-load', units: '%', base: 5, jitter: 4 },
  { id: 'mock-gpu-temp', device: 'NVIDIA GeForce RTX 4070 Ti SUPER', name: 'Temp #1', type: 'temperature', kind: 'default', units: '°C', base: 42, jitter: 2 },
];

export function mockSensorSource(sched: Scheduler): SensorSource {
  const store = makeValueStore();
  const sample = (m: (typeof MOCK)[number]) => Math.max(0, m.base + (Math.random() * 2 - 1) * m.jitter).toFixed(2);
  for (const m of MOCK) store.values.set(m.id, sample(m));
  const tick = () => {
    for (const m of MOCK) store.set(m.id, sample(m));
    sched.setTimeout(tick, 1000);
  };
  sched.setTimeout(tick, 1000);
  return {
    list: async () => MOCK.map(({ base: _b, jitter: _j, ...info }) => ({ ...info, value: store.values.get(info.id) ?? '' })),
    value: (id) => store.values.get(id) ?? null,
    subscribe: store.subscribe,
  };
}

/**
 * Readings from the server (GET /api/sensors: the LCD's catalog with its latest values), polled. Used by the
 * control page's theme previews, which aren't on the PC and must not read the plugin. A failed poll keeps the
 * last values.
 */
export function serverSensorSource(load: () => Promise<SensorInfo[]>, sched: Scheduler, everyMs = 5000): SensorSource {
  const store = makeValueStore();
  let catalog: SensorInfo[] = [];
  const absorb = (list: SensorInfo[]) => {
    catalog = list;
    for (const s of list) if (store.values.get(s.id) !== s.value) store.set(s.id, s.value);
  };
  const first = load().then(absorb, () => {});
  const tick = () => {
    void load().then(absorb, () => {}).finally(() => { sched.setTimeout(tick, everyMs); });
  };
  void first.finally(() => { sched.setTimeout(tick, everyMs); });
  return {
    list: async () => { await first; return catalog; },
    value: (id) => store.values.get(id) ?? null,
    subscribe: store.subscribe,
  };
}

export function waitForSensorPlugin(win: any, sched: Scheduler, timeoutMs: number): Promise<SensorPlugin | null> {
  const plugin = () => (win.plugins?.Sensorsdataprovider as SensorPlugin | undefined) ?? null;
  if (win.pluginSensorsdataprovider_initialized && plugin()) return Promise.resolve(plugin());
  return new Promise((resolve) => {
    let done = false;
    const finish = (p: SensorPlugin | null) => { if (!done) { done = true; resolve(p); } };
    const prev = win.pluginSensorsdataproviderEvents;
    win.pluginSensorsdataproviderEvents = {
      ...(prev ?? {}),
      onInitialized: (...a: unknown[]) => { prev?.onInitialized?.(...a); finish(plugin()); },
    };
    sched.setTimeout(() => finish(plugin()), timeoutMs);
  });
}

/** Sensor values that changed since the last call (updates `last`). Used to stream live readings. */
export function collectChanged(ids: string[], value: (id: string) => string | null, last: Map<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of ids) {
    const v = value(id);
    if (v === null || last.get(id) === v) continue;
    last.set(id, v);
    out[id] = v;
  }
  return out;
}
