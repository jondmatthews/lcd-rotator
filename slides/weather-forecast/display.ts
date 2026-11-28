import type { SlideModule } from '../../display/slide-api.ts';
import { toLocation } from '../../shared/protocol.ts';
import { weatherIcon } from '../clock-weather/display.ts';

// 5-day forecast: five columns (today first) with the weather, the high over a bar showing the day's range against
// the whole five days, the low, and the chance of rain. For the weather location in Settings; data from the
// slide's server part (Open-Meteo), refreshed every 30 minutes while on screen.
const CSS = `
.wf { position: absolute; inset: 0; box-sizing: border-box; padding: 36px 48px 40px; display: flex; flex-direction: column; gap: 22px;
      font-family: var(--font); color: var(--fg); }
.wf-head { display: flex; justify-content: space-between; align-items: baseline; font-size: 22px; letter-spacing: 0.16em; text-transform: uppercase; }
.wf-place { color: var(--accent); }
.wf-title { color: var(--muted); }
.wf-days { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
.wf-day { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 0 12px; border-left: 1px solid var(--rule); }
.wf-day:first-child { border-left: 0; }
.wf-name { font-size: 30px; font-weight: 600; letter-spacing: 0.04em; }
.wf-day:first-child .wf-name { color: var(--accent); }
.wf-icon { width: 84px; height: 84px; color: var(--warm); margin: 4px 0; }
.wf-hi { font-size: 64px; font-weight: var(--num-weight); text-shadow: var(--glow); line-height: 1; font-variant-numeric: tabular-nums;
         font-family: var(--num-font, inherit); font-style: var(--num-style, normal); }
.wf-lo { font-size: 36px; color: var(--muted); line-height: 1; font-variant-numeric: tabular-nums; font-family: var(--num-font, inherit); }
.wf-track { position: relative; flex: 1 1 auto; min-height: 60px; width: 12px; border-radius: 6px; background: var(--track); }
.wf-fill { position: absolute; left: 0; right: 0; border-radius: 6px; background: linear-gradient(var(--warm), var(--load)); }
.wf-rain { font-size: 24px; color: var(--accent); min-height: 30px; font-variant-numeric: tabular-nums; }
.wf-stale { font-size: 18px; color: var(--muted); text-transform: none; letter-spacing: 0; }
.wf-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-family: var(--font); font-size: 34px; color: var(--muted); text-align: center; }
.wf[hidden], .wf-empty[hidden] { display: none; }
`;
const REFRESH_MS = 30 * 60_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const deg = (n: number) => `${n}°`.replace('-', '−');

interface Day { date: string; code: number; high: number; low: number; rain: number }

/** Where a day's low–high sits within the five days' min–max, in percent (left/bottom and width/height). */
export function rangeBar(low: number, high: number, min: number, max: number): { left: number; width: number } {
  const span = max - min;
  if (!(span > 0)) return { left: 0, width: 100 };
  return { left: ((low - min) / span) * 100, width: (Math.max(0, high - low) / span) * 100 };
}

/** "2026-11-29" → "Sun" (the date is the place's local date, so read it as a calendar date). */
const weekday = (date: string) => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()] ?? '';

const weatherForecast: SlideModule = {
  type: 'weather-forecast',
  name: '5-day forecast',
  description: 'The next five days: weather, highs and lows, and the chance of rain.',
  version: '1.0.0',
  settings: [],   // the weather location is in Settings
  mount(root, ctx) {
    let prefs = ctx.prefs;
    let days: Day[] | null = null;
    let stale = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    root.innerHTML = `<style>${CSS}</style><div class="wf" hidden></div><div class="wf-empty" hidden></div>`;
    const box = root.querySelector('.wf') as HTMLElement;
    const empty = root.querySelector('.wf-empty') as HTMLElement;
    const say = (text: string) => { box.hidden = true; empty.hidden = false; empty.textContent = text; };

    const render = () => {
      const place = toLocation(prefs.location);
      if (!place) { say('Set a weather location in Settings'); return; }
      if (!days) { say('Loading the forecast…'); return; }
      const min = Math.min(...days.map((d) => d.low));
      const max = Math.max(...days.map((d) => d.high));
      box.hidden = false;
      empty.hidden = true;
      box.innerHTML = `
        <div class="wf-head"><span class="wf-place"></span><span class="wf-title">5-day forecast${stale ? ' <span class="wf-stale">· not updated lately</span>' : ''}</span></div>
        <div class="wf-days">${days.map((d, i) => {
          const b = rangeBar(d.low, d.high, min, max);
          return `<div class="wf-day">
            <div class="wf-name">${i === 0 ? 'Today' : weekday(d.date)}</div>
            ${weatherIcon(d.code, 'wf-icon')}
            <div class="wf-hi">${deg(d.high)}</div>
            <div class="wf-track"><div class="wf-fill" style="bottom:${b.left.toFixed(1)}%;height:${Math.max(b.width, 4).toFixed(1)}%"></div></div>
            <div class="wf-lo">${deg(d.low)}</div>
            <div class="wf-rain">${d.rain >= 10 ? `${d.rain}%` : ''}</div>
          </div>`;
        }).join('')}</div>`;
      (box.querySelector('.wf-place') as HTMLElement).textContent = place.name;
    };
    const load = async () => {
      const place = toLocation(prefs.location);
      if (!place) { render(); return; }
      try {
        const units = prefs.weatherUnits === 'F' ? 'F' : 'C';
        const r = await ctx.api(`/daily?lat=${place.lat}&lon=${place.lon}&units=${units}`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const f = await r.json() as { days: Day[]; stale?: boolean };
        days = Array.isArray(f.days) && f.days.length ? f.days : null;
        stale = f.stale === true;
      } catch (e) { ctx.log.warn('weather-forecast: no data', { error: e instanceof Error ? e.message : String(e) }); }
      render();
    };
    render();
    return {
      show() { void load(); clearInterval(timer); timer = setInterval(() => { void load(); }, REFRESH_MS); },
      hide() { clearInterval(timer); },
      update(_s, p) {
        const before = JSON.stringify([prefs.location, prefs.weatherUnits]);
        prefs = p;
        if (JSON.stringify([p.location, p.weatherUnits]) !== before) { days = null; void load(); } else render();
      },
      destroy() { clearInterval(timer); },
    };
  },
};
export default weatherForecast;
