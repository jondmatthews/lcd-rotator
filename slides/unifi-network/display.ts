import type { SlideModule } from '../../display/slide-api.ts';
import { formatRate } from './format.ts';

// Network: the internet connection right now (WAN down and up, large) with the last 10 minutes as a graph, and tiles for
// clients connected, devices online, and the gateway (name, uptime, CPU). Data from the slide's server part.
const CSS = `
.un { position: absolute; inset: 0; box-sizing: border-box; padding: 40px 48px; display: grid; grid-template-columns: minmax(0, 1fr) 360px;
      grid-template-rows: auto minmax(0, 1fr); gap: 20px 44px; font-family: var(--font); color: var(--fg); }
.un-k { font-size: 20px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted); }
.un-rates { display: flex; gap: 56px; align-items: baseline; }
.un-down, .un-up { font-size: 92px; font-weight: var(--num-weight); line-height: 1; text-shadow: var(--glow); font-variant-numeric: tabular-nums; white-space: nowrap; }
.un-up { font-size: 60px; color: var(--muted); }
.un-arrow { font-size: 0.6em; margin-right: 10px; color: var(--accent); }
.un-up .un-arrow { color: var(--load); }
.un-note { font-size: 30px; color: var(--muted); margin-top: 16px; }
.un-chart { grid-column: 1; width: 100%; height: 100%; min-height: 0; }
.un-line-down { fill: none; stroke: var(--accent); stroke-width: 3; filter: drop-shadow(0 0 6px var(--accent)); }
.un-area-down { fill: var(--accent); opacity: 0.12; }
.un-line-up { fill: none; stroke: var(--load); stroke-width: 2; opacity: 0.8; }
.un-side { grid-column: 2; grid-row: 1 / span 2; display: grid; gap: 14px; align-content: center; }
.un-tile { border: 1px solid var(--rule); border-radius: 14px; padding: 16px 20px; }
.un-tile-v { font-size: 46px; font-weight: var(--num-weight); margin-top: 4px; font-variant-numeric: tabular-nums; }
.un-tile-s { font-size: 19px; color: var(--muted); margin-top: 2px; }
.un-error { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--font); font-size: 32px; color: var(--muted); text-align: center; padding: 0 80px; }
.un[hidden], .un-error[hidden] { display: none; }
`;
const REFRESH_MS = 5000;
const CW = 800;
const CH = 300;

export function uptimeText(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return '—';
  const d = Math.floor(sec / 86_400);
  const h = Math.floor((sec % 86_400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${h} h` : `${h} h ${m} min`;
}

interface Status {
  ok: boolean; error: string | null; wan: { down: number | null; up: number | null } | null; history: [number, number, number][];
  clients: number | null; devices: { online: number; total: number }; gateway: { name: string; model: string; uptimeSec: number | null; cpu: number | null; mem: number | null } | null;
}

const path = (pts: [number, number][], t0: number, t1: number, max: number) =>
  pts.map(([t, v], i) => `${i ? 'L' : 'M'}${(((t - t0) / (t1 - t0 || 1)) * CW).toFixed(1)},${(CH - (v / (max || 1)) * CH * 0.92).toFixed(1)}`).join('');

const unifiNetwork: SlideModule = {
  type: 'unifi-network',
  name: 'Network',
  description: 'Your internet speed right now, clients and devices, from UniFi.',
  version: '1.0.0',
  settings: [],
  mount(root, ctx) {
    let timer: ReturnType<typeof setInterval> | undefined;
    root.innerHTML = `<style>${CSS}</style><div class="un" hidden></div><div class="un-error" hidden></div>`;
    const box = root.querySelector('.un') as HTMLElement;
    const err = root.querySelector('.un-error') as HTMLElement;
    const draw = (s: Status) => {
      if (!s.ok) { box.hidden = true; err.hidden = false; err.textContent = s.error ?? 'Waiting for UniFi…'; return; }
      const rate = (v: number | null | undefined) => (typeof v === 'number' ? formatRate(v) : '—');
      err.hidden = true;
      box.hidden = false;
      const h = s.history;
      const t1 = h.length ? h[h.length - 1]![0] : 1;
      const t0 = Math.min(h.length ? h[0]![0] : 0, t1 - 10 * 60_000);
      const max = Math.max(1, ...h.map((p) => p[1]), ...h.map((p) => p[2]));
      const down = path(h.map((p) => [p[0], p[1]]), t0, t1, max);
      const up = path(h.map((p) => [p[0], p[2]]), t0, t1, max);
      const area = down ? `${down}L${CW},${CH}L${(((h[0]![0] - t0) / (t1 - t0 || 1)) * CW).toFixed(1)},${CH}Z` : '';
      const g = s.gateway;
      box.innerHTML = `
        <div><div class="un-k">Internet · last 10 min</div>
          ${s.wan
            ? `<div class="un-rates"><span class="un-down"><span class="un-arrow">↓</span>${rate(s.wan.down)}</span>
               <span class="un-up"><span class="un-arrow">↑</span>${rate(s.wan.up)}</span></div>`
            : '<div class="un-note"></div>'}</div>
        <svg class="un-chart" viewBox="0 0 ${CW} ${CH}" preserveAspectRatio="none">
          <path class="un-area-down" d="${area}"/><path class="un-line-down" d="${down}" vector-effect="non-scaling-stroke"/>
          <path class="un-line-up" d="${up}" vector-effect="non-scaling-stroke"/></svg>
        <div class="un-side">
          <div class="un-tile"><div class="un-k">Clients</div><div class="un-tile-v">${s.clients ?? '—'}</div></div>
          <div class="un-tile"><div class="un-k">Devices online</div><div class="un-tile-v">${s.devices.online} of ${s.devices.total}</div></div>
          <div class="un-tile"><div class="un-k">Gateway</div><div class="un-tile-s un-gw"></div>
            <div class="un-tile-v">${uptimeText(g?.uptimeSec ?? null)}</div><div class="un-tile-s">up${g?.cpu !== null && g?.cpu !== undefined ? ` · CPU ${g.cpu}%` : ''}</div></div>
        </div>`;
      (box.querySelector('.un-gw') as HTMLElement).textContent = g ? g.name : '';
      const note = box.querySelector('.un-note') as HTMLElement | null;
      if (note) note.textContent = s.error ?? 'Waiting for the gateway…';
    };
    const load = async () => {
      try {
        const r = await ctx.api('/status');
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        draw(await r.json() as Status);
      } catch (e) { ctx.log.warn('unifi-network: no status', { error: e instanceof Error ? e.message : String(e) }); }
    };
    return {
      show() { void load(); clearInterval(timer); timer = setInterval(() => { void load(); }, REFRESH_MS); },
      hide() { clearInterval(timer); },
      update() { void load(); },
      destroy() { clearInterval(timer); },
    };
  },
};
export default unifiNetwork;
