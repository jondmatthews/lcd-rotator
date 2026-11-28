import type { SlideModule } from '../../display/slide-api.ts';
import { ROLE_LABELS } from '../../shared/sensor-roles.ts';
import type { SensorRole } from '../../shared/protocol.ts';

// Sensor history: a graph per sensor role (Sensors page) over the last 15/30/60 minutes, with the value now and
// the window's low–high. The server keeps the readings (every 5 s), so graphs are full the moment it's shown.
const CSS = `
.sh { position: absolute; inset: 0; box-sizing: border-box; padding: 36px 44px; display: grid; gap: 22px; font-family: var(--font); color: var(--fg); }
.sh-panel { display: grid; grid-template-columns: 300px minmax(0, 1fr); align-items: center; gap: 28px; min-height: 0;
            border-bottom: 1px solid var(--rule); padding-bottom: 14px; }
.sh-panel:last-child { border-bottom: 0; }
.sh-label { font-size: 22px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
.sh-now { font-size: 84px; font-weight: var(--num-weight); line-height: 1; text-shadow: var(--glow); font-variant-numeric: tabular-nums; }
.sh-range { font-size: 20px; color: var(--muted); margin-top: 6px; font-variant-numeric: tabular-nums; }
.sh-chart { width: 100%; height: 100%; min-height: 0; overflow: visible; }
.sh-line { fill: none; stroke: var(--accent); stroke-width: 3; stroke-linejoin: round; stroke-linecap: round; filter: drop-shadow(0 0 6px var(--accent)); }
.sh-area { fill: var(--accent); opacity: 0.12; }
.sh-grid { stroke: var(--rule); stroke-width: 1; }
.sh-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--font); font-size: 32px; color: var(--muted); text-align: center; padding: 0 80px; }
.sh-empty[hidden] { display: none; }
`;
const REFRESH_MS = 5000;
const CHART_W = 800;
const CHART_H = 120;
const TEMPS: SensorRole[] = ['cpuTemp', 'gpuTemp', 'coolant'];
const LOADS: SensorRole[] = ['cpuLoad', 'gpuLoad'];

export const rolesFor = (show: unknown): SensorRole[] => (show === 'loads' ? LOADS : show === 'both' ? [...TEMPS, ...LOADS] : TEMPS);

/** An SVG path through the points: time t0..t1 across w, value min..max up h (a flat line sits in the middle). */
export function linePath(points: [number, number][], t0: number, t1: number, w: number, h: number, min: number, max: number): string {
  if (!points.length) return '';
  const span = t1 - t0 || 1;
  const y = (v: number) => (max > min ? h - ((v - min) / (max - min)) * h : h / 2);
  return points.map(([t, v], i) => `${i ? 'L' : 'M'}${(((t - t0) / span) * w).toFixed(1)},${y(v).toFixed(1)}`).join('');
}

const isTemp = (r: SensorRole) => TEMPS.includes(r);

const sensorHistory: SlideModule = {
  type: 'sensor-history',
  name: 'Sensor history',
  description: 'Graphs of CPU, GPU and coolant over the last hour or less.',
  version: '1.0.0',
  settings: [
    { key: 'window', label: 'Time shown', kind: 'select', default: '30', options: [{ value: '15', label: '15 minutes' }, { value: '30', label: '30 minutes' }, { value: '60', label: '1 hour' }] },
    { key: 'show', label: 'Show', kind: 'select', default: 'temps', options: [{ value: 'temps', label: 'Temperatures' }, { value: 'loads', label: 'Loads' }, { value: 'both', label: 'Temperatures and loads' }] },
  ],
  mount(root, ctx) {
    let settings = ctx.settings;
    let prefs = ctx.prefs;
    let timer: ReturnType<typeof setInterval> | undefined;
    root.innerHTML = `<style>${CSS}</style><div class="sh"></div><div class="sh-empty" hidden></div>`;
    const box = root.querySelector('.sh') as HTMLElement;
    const empty = root.querySelector('.sh-empty') as HTMLElement;

    /** A reading in the units the page shows: temperatures in the sensor-units preference, loads as %. */
    const conv = (role: SensorRole, v: number, units: string) => {
      if (!isTemp(role)) return v;
      const c = /F/i.test(units) ? ((v - 32) * 5) / 9 : v;
      return prefs.sensorUnits === 'F' ? (c * 9) / 5 + 32 : c;
    };
    const fmt = (role: SensorRole, v: number) => (isTemp(role) ? `${Math.round(v)}°` : `${Math.round(v)}%`);

    const draw = (data: { now: number; minutes: number; series: Record<string, [number, number][]> }) => {
      const roles = rolesFor(settings.show).filter((r) => data.series[r]?.length);
      empty.hidden = roles.length > 0;
      if (!roles.length) { empty.textContent = 'No readings yet. Pick sensors on the Sensors page, and keep the LCD showing for a minute.'; box.innerHTML = ''; return; }
      const t1 = data.now;
      const t0 = t1 - data.minutes * 60_000;
      box.style.gridTemplateRows = `repeat(${roles.length}, minmax(0, 1fr))`;
      box.innerHTML = roles.map((role) => {
        const units = ctx.sensor(role)?.units ?? '';
        const pts = data.series[role]!.map(([t, v]) => [t, conv(role, v, units)] as [number, number]);
        const vals = pts.map((p) => p[1]);
        const lo = Math.min(...vals);
        const hi = Math.max(...vals);
        const pad = Math.max(1, (hi - lo) * 0.15);
        const line = linePath(pts, t0, t1, CHART_W, CHART_H, lo - pad, hi + pad);
        const area = line ? `${line}L${CHART_W},${CHART_H}L${((pts[0]![0] - t0) / (t1 - t0 || 1) * CHART_W).toFixed(1)},${CHART_H}Z` : '';
        const nowVal = pts[pts.length - 1]![1];
        return `<div class="sh-panel" data-role="${role}">
          <div><div class="sh-label">${ROLE_LABELS[role]}</div><div class="sh-now">${fmt(role, nowVal)}</div>
            <div class="sh-range">${fmt(role, lo)}–${fmt(role, hi)} · ${data.minutes} min</div></div>
          <svg class="sh-chart" viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none">
            <line class="sh-grid" x1="0" y1="${CHART_H / 2}" x2="${CHART_W}" y2="${CHART_H / 2}" vector-effect="non-scaling-stroke"/>
            <path class="sh-area" d="${area}"/><path class="sh-line" d="${line}" vector-effect="non-scaling-stroke"/></svg>
        </div>`;
      }).join('');
    };
    const load = async () => {
      try {
        const r = await ctx.api(`/history?window=${Number(settings.window) || 30}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        draw(await r.json());
      } catch (e) { ctx.log.warn('sensor-history: no data', { error: e instanceof Error ? e.message : String(e) }); }
    };
    return {
      fps: 5,
      show() { void load(); clearInterval(timer); timer = setInterval(() => { void load(); }, REFRESH_MS); },
      hide() { clearInterval(timer); },
      update(s, p) { settings = s; prefs = p; void load(); },
      destroy() { clearInterval(timer); },
    };
  },
};
export default sensorHistory;
