import type { SlideModule } from '../../display/slide-api.ts';
import { weatherIcon } from '../clock-weather/display.ts';

// Weather detail: now (big), today's range, UV, air quality, sunrise and sunset, and a 12-hour strip along the
// bottom. Data from the slide's server part (Open-Meteo), refreshed every 10 minutes while on screen.
const CSS = `
.wd { position: absolute; inset: 0; box-sizing: border-box; padding: 40px 52px 36px; display: grid;
      grid-template-columns: minmax(0, 1fr) 420px; grid-template-rows: minmax(0, 1fr) auto; gap: 28px 48px; font-family: var(--font); color: var(--fg); }
.wd-place { font-size: 22px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--accent); }
.wd-now { display: flex; flex-direction: column; justify-content: center; }
.wd-main { display: flex; align-items: center; gap: 28px; }
.wd-temp { font-size: 168px; font-weight: var(--num-weight); line-height: 1; letter-spacing: -0.03em; text-shadow: var(--glow); font-variant-numeric: tabular-nums; }
.wd-now-icon { width: 120px; height: 120px; color: var(--accent); }
.wd-label { font-size: 36px; margin-top: 4px; }
.wd-sub { font-size: 24px; color: var(--muted); margin-top: 10px; }
.wd-side { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; align-content: center; }
.wd-tile { border: 1px solid var(--rule); border-radius: 14px; padding: 14px 18px; }
.wd-tile-k { font-size: 17px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--muted); }
.wd-tile-v { font-size: 38px; font-weight: var(--num-weight); margin-top: 4px; font-variant-numeric: tabular-nums; }
.wd-tile-s { font-size: 18px; color: var(--muted); }
/* air-quality colours: themes may override (light themes need darker ones) */
.wd-aqi[data-level="1"] .wd-tile-v { color: var(--aqi-good, #4cd39b); } .wd-aqi[data-level="2"] .wd-tile-v { color: var(--aqi-fair, #f0d34c); }
.wd-aqi[data-level="3"] .wd-tile-v { color: var(--aqi-poor, #f0a04c); }
.wd-aqi[data-level="4"] .wd-tile-v, .wd-aqi[data-level="5"] .wd-tile-v, .wd-aqi[data-level="6"] .wd-tile-v { color: var(--aqi-bad, #f0605c); }
.wd-hours { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); border-top: 2px solid var(--rule); padding-top: 18px; }
.wd-hour { display: flex; flex-direction: column; align-items: center; gap: 6px; }
.wd-hour-t { font-size: 18px; color: var(--muted); }
.wd-hour-i { width: 40px; height: 40px; color: var(--fg); }
.wd-hour-v { font-size: 28px; font-variant-numeric: tabular-nums; }
.wd-hour-r { font-size: 16px; color: var(--accent); min-height: 20px; }
.wd-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--font); font-size: 34px; color: var(--muted); text-align: center; }
.wd [hidden], .wd-empty[hidden] { display: none; }
`;
const REFRESH_MS = 10 * 60_000;
const deg = (n: number) => `${n}°`.replace('-', '\u2212');

interface Detail {
  now: { temp: number; feels: number; code: number; label: string; humidity: number; wind: number };
  hours: { time: string; temp: number; code: number; rain: number }[];
  day: { high: number; low: number; uv: number; sunrise: string; sunset: string };
  aqi: { value: number; label: string } | null;
}
const LEVELS = ['Good', 'Moderate', 'Unhealthy for some', 'Unhealthy', 'Very unhealthy', 'Hazardous'];

/** "07:02" → "7:02 AM" (12-hour) or as-is (24-hour); hour-only for the strip ("9 AM"). */
function clock(hhmm: string, h24: boolean, hourOnly = false): string {
  if (h24 || !/^\d\d:\d\d$/.test(hhmm)) return hhmm;
  const h = Number(hhmm.slice(0, 2));
  const ap = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 || 12;
  return hourOnly ? `${h12} ${ap}` : `${h12}:${hhmm.slice(3)} ${ap}`;
}

const weatherDetail: SlideModule = {
  type: 'weather-detail',
  name: 'Weather detail',
  description: 'Now, the next 12 hours, air quality, UV and sunrise for a place.',
  version: '1.0.0',
  settings: [{ key: 'location', label: 'Place', kind: 'location', default: null }],
  mount(root, ctx) {
    let settings = ctx.settings;
    let prefs = ctx.prefs;
    let data: Detail | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    root.innerHTML = `<style>${CSS}</style><div class="wd" hidden></div><div class="wd-empty"></div>`;
    const box = root.querySelector('.wd') as HTMLElement;
    const empty = root.querySelector('.wd-empty') as HTMLElement;
    const place = () => {
      const l = settings.location as { name?: string; lat?: number; lon?: number } | null;
      return l && typeof l.lat === 'number' && typeof l.lon === 'number' ? { name: String(l.name ?? ''), lat: l.lat, lon: l.lon } : null;
    };

    const render = () => {
      const p = place();
      if (!p) { box.hidden = true; empty.hidden = false; empty.textContent = 'Pick a place for this slide on the Slides page'; return; }
      if (!data) { box.hidden = true; empty.hidden = false; empty.textContent = 'Getting the weather…'; return; }
      const d = data;
      const h24 = prefs.clock24h === true;
      const unit = prefs.weatherUnits === 'F' ? 'mph' : 'km/h';
      const level = d.aqi ? LEVELS.indexOf(d.aqi.label) + 1 : 0;
      box.hidden = false;
      empty.hidden = true;
      box.innerHTML = `
        <div class="wd-now">
          <div class="wd-place"></div>
          <div class="wd-main"><span class="wd-temp">${deg(d.now.temp)}</span>${weatherIcon(d.now.code, 'wd-now-icon')}</div>
          <div class="wd-label"></div>
          <div class="wd-sub">Feels ${deg(d.now.feels)} · Humidity ${d.now.humidity}% · Wind ${d.now.wind} ${unit}</div>
        </div>
        <div class="wd-side">
          <div class="wd-tile"><div class="wd-tile-k">Today</div><div class="wd-tile-v">${deg(d.day.high)} <span class="wd-tile-s">/ ${deg(d.day.low)}</span></div></div>
          <div class="wd-tile"><div class="wd-tile-k">UV index</div><div class="wd-tile-v">${d.day.uv}</div></div>
          <div class="wd-tile wd-aqi" data-level="${level}"><div class="wd-tile-k">Air quality</div><div class="wd-tile-v">${d.aqi ? d.aqi.value : '—'}</div><div class="wd-tile-s">${d.aqi ? d.aqi.label : ''}</div></div>
          <div class="wd-tile"><div class="wd-tile-k">Sun</div><div class="wd-tile-s">↑ ${clock(d.day.sunrise, h24)}</div><div class="wd-tile-s">↓ ${clock(d.day.sunset, h24)}</div></div>
        </div>
        <div class="wd-hours">${d.hours.map((h) => `<div class="wd-hour"><span class="wd-hour-t">${clock(h.time, h24, true)}</span>${weatherIcon(h.code, 'wd-hour-i')}
          <span class="wd-hour-v">${deg(h.temp)}</span><span class="wd-hour-r">${h.rain >= 10 ? `${h.rain}%` : ''}</span></div>`).join('')}</div>`;
      (box.querySelector('.wd-place') as HTMLElement).textContent = p.name;
      (box.querySelector('.wd-label') as HTMLElement).textContent = d.now.label;
    };
    const load = async () => {
      const p = place();
      if (!p) { render(); return; }
      try {
        const units = prefs.weatherUnits === 'F' ? 'F' : 'C';
        const r = await ctx.api(`/detail?lat=${p.lat}&lon=${p.lon}&units=${units}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        data = await r.json() as Detail;
      } catch (e) { ctx.log.warn('weather-detail: no data', { error: e instanceof Error ? e.message : String(e) }); }
      render();
    };
    render();
    return {
      show() { void load(); clearInterval(timer); timer = setInterval(() => { void load(); }, REFRESH_MS); },
      hide() { clearInterval(timer); },
      update(s, p) {
        const before = JSON.stringify([settings.location, prefs.weatherUnits]);
        settings = s; prefs = p;
        if (JSON.stringify([s.location, p.weatherUnits]) !== before) { data = null; void load(); } else render();
      },
      destroy() { clearInterval(timer); },
    };
  },
};
export default weatherDetail;
