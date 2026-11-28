import type { SlideModule } from '../../display/slide-api.ts';
import type { SensorInfo } from '../../shared/protocol.ts';
import { formatTemp } from '../../shared/units.ts';

// Cooling: every fan and pump iCUE reports (sensors in RPM), as rows with a bar, pumps first, and the coolant
// temperature large on the left. Fans can be hidden per slide (setting `hide`). Updates once a second.
const CSS = `
.co { position: absolute; inset: 0; box-sizing: border-box; padding: 40px 48px; display: grid; grid-template-columns: 330px minmax(0, 1fr);
      gap: 48px; font-family: var(--font); color: var(--fg); }
.co-left { display: flex; flex-direction: column; justify-content: center; border-right: 2px solid var(--rule); padding-right: 40px; }
.co-k { font-size: 22px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted); }
.co-coolant { font-size: 150px; font-weight: var(--num-weight); line-height: 1; text-shadow: var(--glow); font-variant-numeric: tabular-nums; }
.co-sub { font-size: 22px; color: var(--muted); margin-top: 10px; }
.co-coolant[data-missing] { color: var(--tick-major); text-shadow: none; font-size: 110px; }
.co-rows { display: grid; align-content: center; gap: 14px; min-width: 0; }
.co-rows[data-dense] { gap: 8px; }
.co-row { display: grid; grid-template-columns: minmax(0, 1fr) 130px; grid-template-rows: auto 10px; gap: 6px 18px; align-items: end; }
.co-name { font-size: 24px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.co-rows[data-dense] .co-name { font-size: 20px; }
.co-val { font-size: 30px; text-align: right; font-variant-numeric: tabular-nums; font-weight: var(--num-weight); }
.co-rows[data-dense] .co-val { font-size: 24px; }
.co-row[data-stopped] .co-val { color: var(--muted); font-size: 22px; }
.co-bar { grid-column: 1 / -1; height: 8px; border-radius: 4px; background: var(--track); overflow: hidden; }
.co-bar i { display: block; height: 100%; background: var(--load); border-radius: 4px; }
.co-row[data-kind="pump"] .co-bar i { background: var(--accent); }
.co-empty { color: var(--muted); font-size: 28px; }
`;
const SCALE = { pump: 3500, fan: 2500 };
const DENSE_AT = 8;

const shortDevice = (d: string) => d.replace(/^.*Ltd\.\s*/, '').replace(/^NVIDIA GeForce /, '').replace(/^iCUE LINK /, '').trim();
const isRpm = (s: SensorInfo) => /rpm/i.test(s.units);
const isPump = (s: SensorInfo) => s.type === 'pump' || /pump/i.test(s.name);

/** "iCUE LINK LX RGB #1: Fan" → "LX RGB #1"; "Fan #1" on a GPU → "RTX 4070 Ti SUPER Fan #1". */
export function labelFor(s: SensorInfo): string {
  const i = s.name.indexOf(': ');
  if (i < 0) return `${shortDevice(s.device)} ${s.name}`.trim();
  const part = s.name.slice(0, i).replace(/^iCUE LINK /, '').replace(/^\d+ inch /, '');
  const what = s.name.slice(i + 2).replace(/^Fan$/, '').replace(/\bFan\b/, 'fan').replace(/^Pump$/, 'pump');
  return [part, what].filter(Boolean).join(' ');
}

export interface CoolingRow { id: string; label: string; kind: 'pump' | 'fan'; rpm: number; text: string; fill: number }

/** The rows to draw: every RPM sensor not hidden, pumps first (then iCUE's order). */
export function coolingRows(list: SensorInfo[], hide: string[]): CoolingRow[] {
  const rows = list.filter((s) => isRpm(s) && !hide.includes(s.id)).map((s): CoolingRow => {
    const rpm = Number.parseFloat(String(s.value).replace(/,/g, '')) || 0;
    const kind = isPump(s) ? 'pump' : 'fan';
    return { id: s.id, label: labelFor(s), kind, rpm, text: rpm < 1 ? 'Stopped' : Math.round(rpm).toLocaleString('en-US'), fill: Math.min(1, rpm / SCALE[kind]) };
  });
  return [...rows.filter((r) => r.kind === 'pump'), ...rows.filter((r) => r.kind === 'fan')];
}

const cooling: SlideModule = {
  type: 'cooling',
  name: 'Cooling',
  description: 'Every fan and pump with its speed, and the coolant temperature.',
  version: '1.0.0',
  settings: [{ key: 'hide', label: 'Hide these', kind: 'multi', default: [], source: 'sensors:rpm' }],
  mount(root, ctx) {
    let settings = ctx.settings;
    let prefs = ctx.prefs;
    let timer: ReturnType<typeof setInterval> | undefined;
    root.innerHTML = `<style>${CSS}</style><div class="co"><div class="co-left"><div class="co-k">Coolant</div><div class="co-coolant"></div>
      <div class="co-sub"></div></div><div class="co-rows"></div></div>`;
    const $ = (s: string) => root.querySelector(s) as HTMLElement;
    const draw = () => {
      const c = ctx.sensor('coolant');
      const cool = formatTemp(c?.value ?? null, c?.units ?? '°C', prefs.sensorUnits);
      $('.co-coolant').textContent = cool;
      $('.co-coolant').toggleAttribute('data-missing', cool === '—');
      const rows = coolingRows(ctx.sensorList(), Array.isArray(settings.hide) ? (settings.hide as unknown[]).map(String) : []);
      const spinning = rows.filter((r) => r.rpm >= 1).length;
      $('.co-sub').textContent = rows.length ? `${spinning} of ${rows.length} spinning` : '';
      const box = $('.co-rows');
      if (rows.length > DENSE_AT) box.setAttribute('data-dense', ''); else box.removeAttribute('data-dense');
      box.innerHTML = rows.length
        ? rows.map((r) => `<div class="co-row" data-kind="${r.kind}"${r.rpm < 1 ? ' data-stopped' : ''}><span class="co-name"></span>
            <span class="co-val">${r.text}</span><span class="co-bar"><i style="width:${(r.fill * 100).toFixed(1)}%"></i></span></div>`).join('')
        : '<div class="co-empty">No fans or pumps reported yet.</div>';
      rows.forEach((r, i) => { (box.querySelectorAll('.co-name')[i] as HTMLElement).textContent = r.label; });
    };
    return {
      show() { draw(); clearInterval(timer); timer = setInterval(draw, 1000); },
      hide() { clearInterval(timer); },
      update(s, p) { settings = s; prefs = p; draw(); },
      destroy() { clearInterval(timer); },
    };
  },
};
export default cooling;
