import type { MountedSlide, SlideContext, SlideModule } from '../../display/slide-api.ts';
import type { Prefs } from '../../shared/protocol.ts';

// "Instrument" layout: the time is the hero on the left, today's weather sits in a column on the right
// behind a divider, and a 24-hour scale along the bottom marks how far through the day we are.
// With no location the weather column is hidden and the time centres itself.
// The panels layout (Signal and others) reuses the same markup: a header, brackets, an "Outside" label and a
// low-to-high bar appear. Themes restyle it through CSS variables (display/main.css); the fallbacks are Signal's.
const CSS = `
.cw { position: absolute; inset: 0; }
.cw-body { position: absolute; left: 72px; right: 72px; top: 24px; bottom: 136px; display: flex; align-items: center; }
.cw-main { flex: 1 1 auto; min-width: 0; }
.cw:has(.cw-weather[hidden]) .cw-main { text-align: center; }
.cw-clock { white-space: nowrap; line-height: 0.9; }
.cw-time, .cw-temp { font-family: var(--num-font, inherit); font-style: var(--num-style, normal); }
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
.cw-icon .cw-occlude { fill: var(--occlude, var(--bg)); }   /* the panel colour where a theme has panels */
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
.cw-head, .cw-bracket, .cw-wlabel, .cw-range { display: none; }   /* panels only */
.cw-wnow { display: contents; }

/* ---- Panels: header line, bracket-framed time, a bordered "outside" panel, the day as a plain bar ---- */
[data-layout="panels"] .cw-head { font-family: var(--label-font, inherit); display: flex; justify-content: space-between; gap: 40px; position: absolute; left: 56px; right: 56px; top: 44px;
                                 font-size: 28px; font-weight: 500; letter-spacing: 0.18em; text-transform: uppercase; white-space: nowrap; }
[data-layout="panels"] .cw-head-label { color: var(--load); }
[data-layout="panels"] .cw-place { color: var(--muted); overflow: hidden; text-overflow: ellipsis; min-width: 0; }
[data-layout="panels"] .cw-body { left: 56px; right: 56px; top: 116px; bottom: 140px; align-items: stretch; gap: 40px; }
[data-layout="panels"] .cw-main { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;
                                 background: var(--panel-bg, none); border: var(--panel-border, 0); border-top: var(--panel-head, var(--panel-border, 0));
                                 border-radius: var(--panel-radius, 0); backdrop-filter: var(--panel-blur, none); }
[data-layout="panels"] .cw-bracket { display: var(--bracket, block); position: absolute; width: 40px; height: 40px; border: 0 solid var(--load); }
[data-layout="panels"] .cw-bracket.tl { left: 0; top: 0; border-left-width: 4px; border-top-width: 4px; }
[data-layout="panels"] .cw-bracket.tr { right: 0; top: 0; border-right-width: 4px; border-top-width: 4px; }
[data-layout="panels"] .cw-bracket.bl { left: 0; bottom: 0; border-left-width: 4px; border-bottom-width: 4px; }
[data-layout="panels"] .cw-bracket.br { right: 0; bottom: 0; border-right-width: 4px; border-bottom-width: 4px; }
[data-layout="panels"] .cw-time { font-size: 260px; letter-spacing: 0; }
[data-layout="panels"] .cw-clock:has(.cw-ampm:not(:empty)) .cw-time { font-size: 210px; }
[data-layout="panels"] .cw-ampm { font-size: 56px; font-weight: 500; }
[data-layout="panels"] .cw-date { font-size: 40px; letter-spacing: 0.08em; text-transform: uppercase; padding-left: 0; margin-top: 18px; }
[data-layout="panels"] .cw-weather { position: relative; width: 384px; box-sizing: border-box; margin-left: 0; padding: 36px 36px;
                                    border: var(--panel-border, 2px solid var(--rule)); border-top: var(--panel-head, var(--panel-border, 2px solid var(--rule)));
                                    gap: 14px; justify-content: center;
                                    background: var(--panel-bg, none); border-radius: var(--panel-radius, 0); backdrop-filter: var(--panel-blur, none); }
[data-layout="panels"] .cw-weather::before { display: var(--panel-flag, block); content: ""; position: absolute; left: -2px; top: -2px; width: 120px; height: 4px; background: var(--warm); }
[data-layout="panels"] .cw-wlabel { font-family: var(--label-font, inherit); display: block; font-size: 28px; font-weight: 500; letter-spacing: 0.18em; text-transform: uppercase; color: var(--warm); }
[data-layout="panels"] .cw-wnow { display: flex; align-items: center; gap: 18px; }
[data-layout="panels"] .cw-icon { width: 72px; height: 72px; margin: 0; flex: none; }
[data-layout="panels"] .cw-temp { font-size: 124px; letter-spacing: 0; }
[data-layout="panels"] .cw-temp[data-long] { font-size: 100px; }
[data-layout="panels"] .cw-cond { font-size: 32px; font-weight: 500; letter-spacing: 0.04em; line-height: 1.1; text-transform: uppercase; margin-top: 0;
                                 white-space: normal; overflow-wrap: anywhere; }   /* "THUNDERSTORM WITH HAIL" wraps rather than clips */
[data-layout="panels"] .cw-range { display: flex; gap: var(--cell-gap, 5px); margin-top: 8px; border-radius: var(--bar-radius, 0); overflow: hidden; }
[data-layout="panels"] .cw-cell { flex: 1 1 0; max-width: var(--range-cell-w, 26px); height: var(--range-cell-h, 22px); background: var(--cell-off); }
[data-layout="panels"] .cw-cell[data-on] { background: var(--warm); }
[data-layout="panels"] .cw-hl { justify-content: space-between; font-size: 30px; font-weight: 500; letter-spacing: 0.1em; margin-top: 0; }
[data-layout="panels"] .cw-lo { order: -1; }
[data-layout="panels"] .cw-age { font-size: 24px; margin-top: 0; text-transform: uppercase; letter-spacing: 0.1em; }
[data-layout="panels"] .cw-day { left: 56px; right: 56px; bottom: 52px; }
[data-layout="panels"] .cw-day svg { width: 100%; }   /* stretches to the frame; only horizontal lines show in Signal */
[data-layout="panels"] .cw-day .cw-tick, [data-layout="panels"] .cw-day .cw-tick-major, [data-layout="panels"] .cw-day .cw-now,
[data-layout="panels"] .cw-day-labels { display: none; }
[data-layout="panels"] .cw-day .cw-base { stroke: var(--cell-off); stroke-width: 4; }
[data-layout="panels"] .cw-day .cw-elapsed { stroke: var(--load); stroke-width: 4; }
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

const RANGE_CELLS = 10;   // cells in Signal's low-to-high bar

/** which of n cells (0-based) marks now on a bar from today's low to today's high; clamped, 0 without a spread */
export function rangeCell(now: number, low: number, high: number, n = RANGE_CELLS): number {
  if (!(high > low)) return 0;
  return Math.min(n - 1, Math.max(0, Math.floor(((now - low) / (high - low)) * n)));
}

/** a whole-degree reading with a real minus sign */
const deg = (n: number) => `${n}°`.replace('-', '\u2212');

/** A weather icon for a WMO code, for other slides (e.g. Weather detail): an inline SVG with the given class. */
export const weatherIcon = (code: number | undefined, cls: string): string => {
  const name = iconFor(code);
  return name === null ? '' : `<svg class="${cls}" data-icon="${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
};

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
  return `<svg width="${DAY_W}" height="30" viewBox="0 -8 ${DAY_W} 30" preserveAspectRatio="none" aria-hidden="true">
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
  description: 'The time and date, with the weather for a place you pick.',
  version: '1.2.0',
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
      <div class="cw-head"><span class="cw-head-label">Local time</span><span class="cw-place"></span></div>
      <div class="cw-body">
        <div class="cw-main">
          <i class="cw-bracket tl"></i><i class="cw-bracket tr"></i><i class="cw-bracket bl"></i><i class="cw-bracket br"></i>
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

    const renderPlace = () => { $('.cw-place').textContent = locationOf(settings)?.name ?? ''; };
    renderPlace();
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
      const lit = rangeCell(last.tempNow, last.low, last.high);
      const cells = Array.from({ length: RANGE_CELLS }, (_, i) => `<i class="cw-cell"${i === lit ? ' data-on' : ''}></i>`).join('');
      row.innerHTML = `<div class="cw-wlabel">Outside</div>
        <div class="cw-wnow">${iconSvg(iconFor(last.code))}<div class="cw-temp"${temp.length > 3 ? ' data-long' : ''}>${temp}</div></div>
        <div class="cw-cond">${escapeHtml(last.label)}</div>
        <div class="cw-range">${cells}</div>
        <div class="cw-hl"><span class="cw-hi">H ${deg(last.high)}</span><span class="cw-lo">L ${deg(last.low)}</span></div>${age}`;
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
        renderPlace();
        if (unitsChanged || locChanged) { last = null; renderWeather(); if (timer !== undefined) void loadWeather(); }
      },
      destroy() { request++; win.clearInterval(timer); win.clearInterval(weatherTimer); root.innerHTML = ''; },   // request++: drop in-flight weather
    };
  },
};

export default clockWeather;
