// Sensor history (Plan 5): every 5 s the server reads the six role sensors (Sensors page) from the LCD's latest
// values and keeps the last hour, so the slide can draw graphs as soon as it's shown. In memory only: a restart
// starts the graphs again.
import type { SlidePartContext, SlideServerPart } from '../../server/slide-servers.ts';
import { SENSOR_ROLES, type SensorRole } from '../../shared/protocol.ts';

export const SAMPLE_MS = 5000;
const KEEP_MS = 60 * 60_000;
const WINDOWS = [15, 30, 60];

/** "1,250", "45.5 °C" → 1250, 45.5; anything else → null. */
const parse = (v: string | undefined): number | null => {
  const n = Number.parseFloat(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

export function createHistoryServer(): SlideServerPart & { sample(): void } {
  let ctx: SlidePartContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const series = new Map<SensorRole, [number, number][]>();

  const part = {
    type: 'sensor-history',
    sample() {
      if (!ctx) return;
      const now = ctx.now();
      const values = ctx.sensorValues();
      const map = ctx.sensorMap();
      for (const role of SENSOR_ROLES) {
        const id = map[role];
        const v = id ? parse(values[id]) : null;
        if (v === null) continue;
        const list = series.get(role) ?? [];
        list.push([now, v]);
        while (list.length && list[0]![0] <= now - KEEP_MS) list.shift();
        series.set(role, list);
      }
    },
    init(c: SlidePartContext) {
      ctx = c;
      timer = setInterval(() => part.sample(), SAMPLE_MS);
      timer.unref?.();
    },
    close() { if (timer) clearInterval(timer); timer = null; },
    async handle(req: { method: string; path: string; query: URLSearchParams }) {
      if (req.method !== 'GET' || req.path !== '/history' || !ctx) return { status: 404, body: { error: 'not found' } };
      const w = Number(req.query.get('window'));
      const minutes = WINDOWS.includes(w) ? w : 30;
      const since = ctx.now() - minutes * 60_000;
      const out: Record<string, [number, number][]> = {};
      for (const [role, list] of series) {
        const pts = list.filter((p) => p[0] > since);
        if (pts.length) out[role] = pts;
      }
      return { status: 200, body: { now: ctx.now(), minutes, series: out } };
    },
  };
  return part;
}

export default createHistoryServer();
