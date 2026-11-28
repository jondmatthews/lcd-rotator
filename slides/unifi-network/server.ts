// Network (Plan 5): Jon's UniFi gateway through the official Network Integration API. Every 5 s the gateway's
// latest statistics (WAN down/up = its uplink rx/tx); every 30 s the client count; every minute the device list
// (online / total, and which device is the gateway). 10 minutes of WAN rates are kept for the graph.
import type { SlidePartContext, SlideServerPart } from '../../server/slide-servers.ts';
import { listOf, siteId, totalOf, UnifiError } from '../../server/unifi.ts';
export { formatRate } from './format.ts';

const SAMPLE_MS = 5000;
const CLIENTS_EVERY_MS = 30_000;
const DEVICES_EVERY_MS = 60_000;
const KEEP_MS = 10 * 60_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The gateway: the device with the gateway feature, else one whose model is a UniFi gateway. */
export function pickGateway(devices: Obj[]): Obj | null {
  return devices.find((d) => Array.isArray(d.features) && d.features.includes('gateway'))
    ?? devices.find((d) => typeof d.model === 'string' && /^(UDM|UDR|UDW|UCG|UXG|USG|UX\d*\b|EFG|Dream|Cloud Gateway|Gateway)/i.test(d.model))
    ?? null;
}

/** Numbers older than this, with only failures since, are dropped rather than shown as current. */
const STALE_MS = 30_000;

export function createNetworkServer(): SlideServerPart & { sample(): Promise<void> } {
  let ctx: SlidePartContext | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let site: string | null = null;
  let devices: Obj[] = [];
  let devicesAt = -Infinity;
  let clients: number | null = null;
  let clientsAt = -Infinity;
  let latest: { down: number | null; up: number | null; uptimeSec: number | null; cpu: number | null; mem: number | null } | null = null;
  const history: [number, number, number][] = [];
  let error: string | null = null;
  let lastOkAt: number | null = null;
  let sampling = false;

  const part = {
    type: 'unifi-network',
    async sample() {
      if (!ctx || sampling) return;
      sampling = true;
      const now = ctx.now();
      try {
        site ??= await siteId(ctx.unifi);
        if (now - devicesAt >= DEVICES_EVERY_MS) { devices = listOf(await ctx.unifi.json('network', `/sites/${site}/devices?limit=200`)); devicesAt = now; }
        if (now - clientsAt >= CLIENTS_EVERY_MS) { clients = totalOf(await ctx.unifi.json('network', `/sites/${site}/clients?limit=1`)); clientsAt = now; }
        const gw = pickGateway(devices);
        if (!gw || typeof gw.id !== 'string') {
          latest = null;
          error = `couldn't find the gateway among ${devices.length} device${devices.length === 1 ? '' : 's'}`;
        } else {
          const st = await ctx.unifi.json('network', `/sites/${site}/devices/${encodeURIComponent(gw.id)}/statistics/latest`);
          const link = isObj(st) && isObj(st.uplink) ? st.uplink : {};
          const down = num(link.rxRateBps);
          const upRate = num(link.txRateBps);
          latest = { down, up: upRate, uptimeSec: isObj(st) ? num(st.uptimeSec) : null,
            cpu: isObj(st) ? num(st.cpuUtilizationPct) : null, mem: isObj(st) ? num(st.memoryUtilizationPct) : null };
          if (down !== null && upRate !== null) history.push([now, down, upRate]);
          while (history.length && history[0]![0] <= now - KEEP_MS) history.shift();
          error = null;
        }
        lastOkAt = now;
      } catch (e) {
        error = e instanceof UnifiError ? e.message : `network unavailable: ${e instanceof Error ? e.message : String(e)}`;
        if (e instanceof UnifiError && e.kind !== 'network') site = null;   // a new key or console: look again
      } finally { sampling = false; }
    },
    init(c: SlidePartContext) {
      ctx = c;
      timer = setInterval(() => { void part.sample(); }, SAMPLE_MS);
      timer.unref?.();
    },
    close() { if (timer) clearInterval(timer); timer = null; },
    async handle(req: { method: string; path: string }) {
      if (!ctx || req.method !== 'GET' || req.path !== '/status') return { status: 404, body: { error: 'not found' } };
      if (lastOkAt === null && error === null) await part.sample();
      if (error && (lastOkAt === null || ctx.now() - lastOkAt > STALE_MS)) return { status: 200, body: { ok: false, error } };
      const gw = pickGateway(devices);
      return { status: 200, body: {
        ok: true, error, wan: latest ? { down: latest.down, up: latest.up } : null, history,
        clients, devices: { online: devices.filter((d) => d.state === 'ONLINE').length, total: devices.length },
        gateway: gw ? { name: String(gw.name ?? gw.model ?? 'Gateway'), model: String(gw.model ?? ''), uptimeSec: latest?.uptimeSec ?? null,
          cpu: latest?.cpu === null || latest?.cpu === undefined ? null : Math.round(latest.cpu), mem: latest?.mem === null || latest?.mem === undefined ? null : Math.round(latest.mem) } : null,
      } };
    },
  };
  return part;
}

export default createNetworkServer();
