import type { MountedSlide, SlideContext, SlideModule } from '../../display/slide-api.ts';
import { formatPercent, formatRpm, formatTemp } from '../../shared/units.ts';
import type { Prefs, SensorRole } from '../../shared/protocol.ts';

// "Instrument" layout: CPU and GPU are two ring gauges. The ring's arc is the load (0–100 %, the number
// sits in the gap at the bottom in the same colour); the big number in the middle is the temperature.
// Coolant and pump share a quiet column on the right. Values snap at 5 fps; nothing animates.
const CSS = `
.ss { position: absolute; inset: 0; box-sizing: border-box; padding: 0 56px; display: flex; align-items: center; gap: 48px; }
.ss-gauge { position: relative; flex: 0 0 360px; height: 360px; }
.ss-ring { position: absolute; inset: 0; width: 360px; height: 360px; overflow: visible; }
.ss-ring .ss-tick { stroke: var(--tick); stroke-width: 3; }
.ss-ring .ss-tick-major { stroke: var(--tick-major); stroke-width: 4; }
.ss-ring circle { fill: none; stroke-width: 18; stroke-linecap: round; }
.ss-ring .ss-track { stroke: var(--track); }
.ss-ring .ss-fill { stroke: var(--load); }
.ss-ring .ss-fill[data-empty] { display: none; }
.ss-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.ss-label { font-size: 28px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted); }
.ss-center .ss-label { font-size: 30px; margin-top: -14px; }
.ss-temp .ss-value { display: block; font-size: 136px; font-weight: var(--num-weight); text-shadow: var(--glow); line-height: 1; letter-spacing: -0.02em;
                     font-variant-numeric: tabular-nums; white-space: nowrap; max-width: 270px; overflow: hidden; text-align: center; }
.ss-temp[data-long] .ss-value { font-size: 104px; }   /* "203°" when sensors are in °F */
.ss [data-missing] .ss-value { color: var(--tick-major); }   /* a dim dash, so a gap doesn't read as a value */
.ss [data-missing] .ss-unit { display: none; }
.ss-load { position: absolute; left: 0; right: 0; bottom: -2px; text-align: center; }
.ss-load .ss-value { font-size: 52px; font-weight: 400; line-height: 1; color: var(--load); font-variant-numeric: tabular-nums; }
.ss-loop { flex: 1 1 auto; min-width: 0; align-self: center; border-left: 2px solid var(--rule); padding: 12px 0 12px 44px;
           display: flex; flex-direction: column; gap: 40px; }
.ss-stat .ss-value { font-weight: var(--num-weight); text-shadow: var(--glow); line-height: 1.05; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; white-space: nowrap; }
.ss-coolant .ss-value { display: block; font-size: 112px; letter-spacing: -0.02em; }
.ss-pump .ss-value { font-size: 68px; }
.ss-unit { font-size: 30px; color: var(--muted); margin-left: 10px; }
`;

const FORMAT: Record<SensorRole, (value: string | null, units: string, prefs: Prefs) => string> = {
  cpuTemp: (v, u, p) => formatTemp(v, u, p.sensorUnits),
  gpuTemp: (v, u, p) => formatTemp(v, u, p.sensorUnits),
  coolant: (v, u, p) => formatTemp(v, u, p.sensorUnits),
  cpuLoad: (v) => formatPercent(v),
  gpuLoad: (v) => formatPercent(v),
  pump: (v) => formatRpm(v),
};

// The ring is a 270° arc (open at the bottom) drawn with pathLength=100, so 75 units is a full gauge.
const ARC = 75;

/** stroke-dasharray for a load reading, or null when there's no number to show */
export function loadDash(value: string | null): string | null {
  const n = value === null ? NaN : Number.parseFloat(value);
  if (!Number.isFinite(n)) return null;
  const pct = Math.min(100, Math.max(0, Math.round(n)));
  return `${(pct / 100) * ARC} 100`;
}

// Scale ticks outside the ring every 10 %, longer at 0, 50 and 100 %.
const ringTicks = () => Array.from({ length: 11 }, (_, i) => {
  const a = ((135 + 27 * i) * Math.PI) / 180;
  const major = i % 5 === 0;
  const at = (r: number) => [(200 + r * Math.cos(a)).toFixed(1), (200 + r * Math.sin(a)).toFixed(1)];
  const [x1, y1] = at(major ? 186 : 190);
  const [x2, y2] = at(200);
  return `<line class="${major ? 'ss-tick-major' : 'ss-tick'}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
}).join('');

const gauge = (label: string, temp: SensorRole, load: SensorRole) => `
  <div class="ss-gauge">
    <svg class="ss-ring" viewBox="0 0 400 400" aria-hidden="true">
      ${ringTicks()}
      <circle class="ss-track" cx="200" cy="200" r="168" pathLength="100" stroke-dasharray="${ARC} 100" transform="rotate(135 200 200)"/>
      <circle class="ss-fill" data-for="${load}" data-empty cx="200" cy="200" r="168" pathLength="100" stroke-dasharray="0 100" transform="rotate(135 200 200)"/>
    </svg>
    <div class="ss-center">
      <div class="ss-label">${label}</div>
      <div class="ss-temp" data-role="${temp}"><span class="ss-value">—</span></div>
    </div>
    <div class="ss-load" data-role="${load}"><span class="ss-value">—</span></div>
  </div>`;

const systemStats: SlideModule = {
  type: 'system-stats',
  name: 'System stats',
  version: '1.1.0',
  settings: [],
  mount(root: HTMLElement, ctx: SlideContext): MountedSlide {
    let prefs = ctx.prefs;
    let unsubscribe: (() => void) | null = null;
    root.innerHTML = `<style>${CSS}</style><div class="ss">
      ${gauge('CPU', 'cpuTemp', 'cpuLoad')}
      ${gauge('GPU', 'gpuTemp', 'gpuLoad')}
      <div class="ss-loop">
        <div class="ss-stat ss-coolant" data-role="coolant"><div class="ss-label">Coolant</div><span class="ss-value">—</span></div>
        <div class="ss-stat ss-pump" data-role="pump"><div class="ss-label">Pump</div><span class="ss-value">—</span><span class="ss-unit">rpm</span></div>
      </div>
    </div>`;

    const render = () => {
      for (const role of Object.keys(FORMAT) as SensorRole[]) {
        const box = root.querySelector(`[data-role="${role}"]`);
        const el = box?.querySelector('.ss-value');
        if (!box || !el) continue;
        const s = ctx.sensor(role);
        const text = FORMAT[role](s?.value ?? null, s?.units ?? '', prefs);
        el.textContent = text;
        box.toggleAttribute('data-missing', text === '—');
        box.toggleAttribute('data-long', text.length > 3);
      }
      for (const role of ['cpuLoad', 'gpuLoad'] as const) {
        const fill = root.querySelector(`.ss-fill[data-for="${role}"]`);
        if (!fill) continue;
        const dash = loadDash(ctx.sensor(role)?.value ?? null);
        if (dash === null) { fill.setAttribute('data-empty', ''); continue; }
        fill.removeAttribute('data-empty');
        fill.setAttribute('stroke-dasharray', dash);
      }
    };

    return {
      fps: 5,
      show() {
        render();
        unsubscribe?.();
        unsubscribe = ctx.sensors.onChange(render);
      },
      hide() { unsubscribe?.(); unsubscribe = null; },
      update(_settings, p) { prefs = p; render(); },
      destroy() { unsubscribe?.(); unsubscribe = null; root.innerHTML = ''; },
    };
  },
};

export default systemStats;
