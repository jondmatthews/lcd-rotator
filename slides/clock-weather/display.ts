import type { MountedSlide, SlideContext, SlideModule } from '../../display/slide-api.ts';
import type { Prefs } from '../../shared/protocol.ts';

// "Instrument" layout: the time is the hero on the left, today's weather sits in a column on the right
// behind a divider, and a 24-hour scale along the bottom marks how far through the day we are.
// With no location the weather column is hidden and the time centres itself.
const CSS = `
.cw { position: absolute; inset: 0; }
.cw-body { position: absolute; left: 72px; right: 72px; top: 24px; bottom: 136px; display: flex; align-items: center; }
.cw-main { flex: 1 1 auto; min-width: 0; }
.cw:has(.cw-weather[hidden]) .cw-main { text-align: center; }
.cw-clock { white-space: nowrap; line-height: 0.9; }
.cw-time { font-size: 264px; font-weight: var(--num-weight); text-shadow: var(--glow); letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
.cw-ampm { font-size: 64px; font-weight: 400; margin-left: 20px; letter-spacing: 0.04em; color: var(--muted); }
.cw-ampm:empty { display: none; }
.cw-clock:has(.cw-ampm:not(:empty)) .cw-time { font-size: 228px; }   /* 12 h: leave room for AM/PM */
.cw-date { font-size: 44px; font-weight: 400; color: var(--muted); margin-top: 24px; padding-left: 0.14em; white-space: nowrap; }
.cw:has(.cw-weather[hidden]) .cw-date { padding-left: 0; }
.cw-weather { flex: 0 0 auto; width: 280px; margin-left: 48px; padding: 8px 0 8px 52px; border-left: 2px solid var(--rule);
              display: flex; flex-direction: column; }
.cw-weather[hidden] { display: none; }
.cw-icon { width: 88px; height: 88px; color: var(--warm); margin: 0 0 6px -4px; }
.cw-icon .cw-occlude { fill: var(--bg); }
.cw-temp { font-size: 136px; font-weight: var(--num-weight); text-shadow: var(--glow); line-height: 1; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; white-space: nowrap; }
.cw-temp[data-long] { font-size: 108px; }   /* "104°", "−12°" */
.cw-cond { font-size: 42px; margin-top: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cw-hl { font-size: 36px; color: var(--muted); display: flex; gap: 28px; margin-top: 4px; font-variant-numeric: tabular-nums; }
.cw-age { font-size: 28px; color: var(--muted); margin-top: 10px; }
.cw-day { position: absolute; left: 72px; right: 72px; bottom: 40px; }
.cw-day svg { display: block; overflow: visible; }
.cw-day .cw-base { stroke: var(--tick); stroke-width: 2; }
.cw-day .cw-tick { stroke: var(--tick); stroke-width: 2; }
.cw-day .cw-tick-major { stroke: var(--tick-major); stroke-width: 3; }
.cw-day .cw-elapsed { stroke: var(--warm); stroke-width: 3; }
.cw-day .cw-now { stroke: var(--warm); stroke-width: 4; stroke-linecap: round; }
.cw-day-labels { position: relative; height: 32px; margin-top: 10px; font-size: 26px; color: var(--faint); font-variant-numeric: tabular-nums; }
.cw-day-labels span { position: absolute; top: 0; transform: translateX(-50%); }
.cw-day-labels span:first-child { transform: none; }
.cw-day-labels span:last-child { transform: translateX(-100%); }
`;

const WEATHER_EVERY_MS = 15 * 60_000;
const DAY_W = 1112;   // width of the 24-hour scale (the slide's 1256 less 72 px each side)

interface Weather { tempNow: number; code?: number; label: string; glyph: string; high: number; low: number; fetchedAt: number; stale: boolean }
interface Location { name: string; lat: number; lon: number }

function locationOf(settings: Record<string, unknown>): Location | null {
  const l = settings.location as Partial<Location> | null | undefined;
  return l && typeof l.lat === 'number' && typeof l.lon === 'number' ? { name: String(l.name ?? ''), lat: l.lat, lon: l.lon } : null;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function formatTime(d: Date, clock24h: boolean): { time: string; ampm: string } {
  const m = String(d.getMinutes()).padStart(2, '0');
  if (clock24h) return { time: `${String(d.getHours()).padStart(2, '0')}:${m}`, ampm: '' };
  const h = d.getHours() % 12 || 12;
  return { time: `${h}:${m}`, ampm: d.getHours() < 12 ? 'AM' : 'PM' };
}

// ---- weather icons: 24-unit stroke drawings, coloured by CSS (currentColor) ----
const CLOUD = 'M7 19h10a5 5 0 0 0 .9-9.92A6.5 6.5 0 0 0 5.4 10.6 4.25 4.25 0 0 0 7 19Z';
const CLOUD_HIGH = 'M7 15h10a4 4 0 0 0 .7-7.94A5.5 5.5 0 0 0 6.1 7.6 3.75 3.75 0 0 0 7 15Z';
const ICONS: Record<string, string> = {
  clear: '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.93 4.93l1.77 1.77M17.3 17.3l1.77 1.77M4.93 19.07l1.77-1.77M17.3 6.7l1.77-1.77"/>',
  partly: '<circle cx="8" cy="8" r="3"/><path d="M8 1.5V3M1.5 8H3M3.4 3.4l1.06 1.06M12.6 3.4l-1.06 1.06M3.4 12.6l1.06-1.06M14.5 8H13"/>'
    + '<path class="cw-occlude" d="M10 20h8a4 4 0 0 0 .6-7.95A5 5 0 0 0 9.3 13.6 3.25 3.25 0 0 0 10 20Z"/>',
  cloudy: `<path d="${CLOUD}"/>`,
  fog: '<path d="M4 7h16M2 11h20M4 15h16M7 19h10"/>',
  drizzle: `<path d="${CLOUD_HIGH}"/><path d="M8.5 18.5l-.5 1.5M12.5 18.5l-.5 1.5M16.5 18.5l-.5 1.5"/>`,
  rain: `<path d="${CLOUD_HIGH}"/><path d="M8 18l-1 3.5M12 18l-1 3.5M16 18l-1 3.5"/>`,
  snow: `<path d="${CLOUD_HIGH}"/><path stroke-width="2.4" d="M8 19h.01M12 19h.01M16 19h.01M10 22h.01M14 22h.01"/>`,
  storm: `<path d="${CLOUD_HIGH}"/><path d="M12.5 16l-2.5 3.5h4L11.5 23"/>`,
};

/** WMO weather code (Open-Meteo) -> icon name, or null when unknown. */
export function iconFor(code: number | undefined): string | null {
  if (typeof code !== 'number') return null;
  if (code === 0) return 'clear';
  if (code === 1 || code === 2) return 'partly';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 51 && code <= 57) return 'drizzle';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95 && code <= 99) return 'storm';
  return null;
}

/** a whole-degree reading with a real minus sign */
const deg = (n: number) => `${n}°`.replace('-', '\u2212');

const iconSvg = (name: string | null) => name === null ? '' :
  `<svg class="cw-icon" data-icon="${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// ---- the 24-hour scale ----
const dayScaleSvg = () => {
  const ticks = Array.from({ length: 25 }, (_, h) => {
    const x = ((h * DAY_W) / 24).toFixed(1);
    return h % 6 === 0
      ? `<line class="cw-tick-major" x1="${x}" y1="0" x2="${x}" y2="22"/>`
      : `<line class="cw-tick" x1="${x}" y1="10" x2="${x}" y2="22"/>`;
  }).join('');
  return `<svg width="${DAY_W}" height="30" viewBox="0 -8 ${DAY_W} 30" aria-hidden="true">
    <line class="cw-base" x1="0" y1="22" x2="${DAY_W}" y2="22"/>
    <line class="cw-elapsed" x1="0" y1="22" x2="0" y2="22"/>
    ${ticks}
    <line class="cw-now" x1="0" y1="-6" x2="0" y2="22"/>
  </svg>`;
};
const DAY_LABELS_24 = ['00', '06', '12', '18', '24'];
const DAY_LABELS_12 = ['12a', '6a', '12p', '6p', '12a'];

/** x position on the 24-hour scale for a time of day */
export function dayPosition(d: Date, width = DAY_W): number {
  return ((d.getHours() * 60 + d.getMinutes()) / 1440) * width;
}

const clockWeather: SlideModule = {
  type: 'clock-weather',
  name: 'Clock & weather',
  version: '1.1.0',
  settings: [{ key: 'location', label: 'Weather location', kind: 'location', default: null }],
  mount(root: HTMLElement, ctx: SlideContext): MountedSlide {
    const doc = root.ownerDocument;
    const win = doc.defaultView!;
    let prefs: Prefs = ctx.prefs;
    let settings = ctx.settings;
    let timer: number | undefined;
    let weatherTimer: number | undefined;
    let last: Weather | null = null;
    let request = 0;   // only the newest request may update the row

    root.innerHTML = `<style>${CSS}</style><div class="cw">
      <div class="cw-body">
        <div class="cw-main">
          <div class="cw-clock"><span class="cw-time"></span><span class="cw-ampm"></span></div>
          <div class="cw-date"></div>
        </div>
        <div class="cw-weather" hidden></div>
      </div>
      <div class="cw-day">${dayScaleSvg()}<div class="cw-day-labels">${'<span></span>'.repeat(5)}</div></div>
    </div>`;
    const $ = (sel: string) => root.querySelector(sel) as HTMLElement;
    const labels = [...root.querySelectorAll('.cw-day-labels span')] as HTMLElement[];
    labels.forEach((el, i) => { el.style.left = `${(i * DAY_W) / 4}px`; });

    const render = () => {
      const d = new Date(ctx.now());
      const { time, ampm } = formatTime(d, prefs.clock24h);
      $('.cw-time').textContent = time;
      $('.cw-ampm').textContent = ampm;
      $('.cw-date').textContent = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
      const x = dayPosition(d).toFixed(1);
      $('.cw-elapsed').setAttribute('x2', x);
      const now = $('.cw-now');
      now.setAttribute('x1', x);
      now.setAttribute('x2', x);
      const names = prefs.clock24h ? DAY_LABELS_24 : DAY_LABELS_12;
      labels.forEach((el, i) => { if (el.textContent !== names[i]) el.textContent = names[i]!; });
    };
    render();

    const renderWeather = () => {
      const row = $('.cw-weather');
      if (!locationOf(settings) || !last) { row.hidden = true; return; }
      row.hidden = false;
      const ageMin = Math.round((ctx.now() - last.fetchedAt) / 60_000);
      const age = last.stale || ageMin >= 60
        ? `<div class="cw-age">updated ${ageMin >= 60 ? `${Math.round(ageMin / 60)}h` : `${ageMin}m`} ago</div>` : '';
      const temp = deg(last.tempNow);
      row.innerHTML = `${iconSvg(iconFor(last.code))}
        <div class="cw-temp"${temp.length > 3 ? ' data-long' : ''}>${temp}</div>
        <div class="cw-cond">${escapeHtml(last.label)}</div>
        <div class="cw-hl"><span>H ${deg(last.high)}</span><span>L ${deg(last.low)}</span></div>${age}`;
    };
    const loadWeather = async () => {
      const mine = ++request;
      const loc = locationOf(settings);
      if (!loc) { last = null; renderWeather(); return; }
      try {
        const r = await ctx.api(`/weather?lat=${loc.lat}&lon=${loc.lon}&units=${prefs.weatherUnits}`);
        const w = r.ok ? ((await r.json()) as Weather) : null;
        if (mine !== request) return;   // a newer request (location/units changed) owns the row now
        if (w) last = w;                // on failure keep the last value
      } catch { /* keep the last value */ }
      if (mine === request) renderWeather();
    };

    return {
      fps: 5,
      show() {
        render();
        win.clearInterval(timer);
        timer = win.setInterval(render, 1000);
        void loadWeather();
        win.clearInterval(weatherTimer);
        weatherTimer = win.setInterval(() => void loadWeather(), WEATHER_EVERY_MS);
      },
      hide() {
        win.clearInterval(timer); timer = undefined;
        win.clearInterval(weatherTimer); weatherTimer = undefined;
      },
      update(s, p) {
        const unitsChanged = p.weatherUnits !== prefs.weatherUnits;
        const locChanged = JSON.stringify(locationOf(s)) !== JSON.stringify(locationOf(settings));
        settings = s; prefs = p;
        render();
        if (unitsChanged || locChanged) { last = null; renderWeather(); if (timer !== undefined) void loadWeather(); }
      },
      destroy() { win.clearInterval(timer); win.clearInterval(weatherTimer); root.innerHTML = ''; },
    };
  },
};

export default clockWeather;
