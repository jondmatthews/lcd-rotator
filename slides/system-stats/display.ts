import type { MountedSlide, SlideContext, SlideModule } from '../../display/slide-api.ts';
import { formatPercent, formatRpm, formatTemp } from '../../shared/units.ts';
import type { Prefs, SensorRole } from '../../shared/protocol.ts';

// CPU and GPU as two big columns (temp large, load beneath), coolant and pump along the bottom.
const CSS = `
.ss { position: absolute; inset: 0; display: grid; grid-template-columns: 1fr 1fr; grid-template-rows: 1fr auto;
      padding: 44px 64px 40px; gap: 8px 48px; }
.ss-col { display: flex; flex-direction: column; justify-content: center; }
.ss-label { font-size: 30px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); }
.ss-big .ss-value { font-size: 150px; font-weight: 200; line-height: 1; font-variant-numeric: tabular-nums; }
.ss-sub { display: flex; align-items: baseline; gap: 16px; margin-top: 4px; }
.ss-sub .ss-value { font-size: 56px; font-weight: 300; font-variant-numeric: tabular-nums; }
.ss-sub .ss-label { font-size: 24px; }
.ss-bottom { grid-column: 1 / -1; display: flex; justify-content: space-between; border-top: 1px solid #1f2937; padding-top: 20px; }
.ss-pair { display: flex; align-items: baseline; gap: 18px; }
.ss-pair .ss-value { font-size: 72px; font-weight: 300; font-variant-numeric: tabular-nums; }
.ss-unit { font-size: 28px; color: var(--muted); }
`;

const FORMAT: Record<SensorRole, (value: string | null, units: string, prefs: Prefs) => string> = {
  cpuTemp: (v, u, p) => formatTemp(v, u, p.sensorUnits),
  gpuTemp: (v, u, p) => formatTemp(v, u, p.sensorUnits),
  coolant: (v, u, p) => formatTemp(v, u, p.sensorUnits),
  cpuLoad: (v) => formatPercent(v),
  gpuLoad: (v) => formatPercent(v),
  pump: (v) => formatRpm(v),
};

const systemStats: SlideModule = {
  type: 'system-stats',
  name: 'System stats',
  version: '1.0.0',
  settings: [],
  mount(root: HTMLElement, ctx: SlideContext): MountedSlide {
    let prefs = ctx.prefs;
    let unsubscribe: (() => void) | null = null;
    root.innerHTML = `<style>${CSS}</style><div class="ss">
      <div class="ss-col ss-big">
        <div class="ss-label">CPU</div>
        <div data-role="cpuTemp"><span class="ss-value">—</span></div>
        <div class="ss-sub" data-role="cpuLoad"><span class="ss-value">—</span><span class="ss-label">load</span></div>
      </div>
      <div class="ss-col ss-big">
        <div class="ss-label">GPU</div>
        <div data-role="gpuTemp"><span class="ss-value">—</span></div>
        <div class="ss-sub" data-role="gpuLoad"><span class="ss-value">—</span><span class="ss-label">load</span></div>
      </div>
      <div class="ss-bottom">
        <div class="ss-pair" data-role="coolant"><span class="ss-label">Coolant</span><span class="ss-value">—</span></div>
        <div class="ss-pair" data-role="pump"><span class="ss-label">Pump</span><span class="ss-value">—</span><span class="ss-unit">RPM</span></div>
      </div>
    </div>`;

    const render = () => {
      for (const role of Object.keys(FORMAT) as SensorRole[]) {
        const el = root.querySelector(`[data-role="${role}"] .ss-value`);
        const s = ctx.sensor(role);
        if (el) el.textContent = FORMAT[role](s?.value ?? null, s?.units ?? '', prefs);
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
