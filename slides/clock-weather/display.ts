import type { MountedSlide, SlideContext, SlideModule } from '../../display/slide-api.ts';
import type { Prefs } from '../../shared/protocol.ts';

const CSS = `
.cw { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; padding: 0 72px; }
.cw-time { font-size: 260px; font-weight: 200; line-height: 1; letter-spacing: -6px; font-variant-numeric: tabular-nums; }
.cw-ampm { font-size: 64px; font-weight: 300; margin-left: 18px; letter-spacing: 0; color: var(--muted); }
.cw-date { font-size: 44px; font-weight: 400; color: var(--muted); margin-top: 8px; }
.cw-weather { position: absolute; right: 72px; bottom: 56px; font-size: 40px; color: var(--muted); }
.cw-weather[hidden] { display: none; }
.cw-age { font-size: 28px; opacity: 0.7; }
`;

const WEATHER_EVERY_MS = 15 * 60_000;

interface Weather { tempNow: number; label: string; glyph: string; high: number; low: number; fetchedAt: number; stale: boolean }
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

const clockWeather: SlideModule = {
  type: 'clock-weather',
  name: 'Clock & weather',
  version: '1.0.0',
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
      <div><span class="cw-time"></span><span class="cw-ampm"></span></div>
      <div class="cw-date"></div>
      <div class="cw-weather" hidden></div>
    </div>`;
    const $ = (sel: string) => root.querySelector(sel) as HTMLElement;

    const render = () => {
      const d = new Date(ctx.now());
      const { time, ampm } = formatTime(d, prefs.clock24h);
      $('.cw-time').textContent = time;
      $('.cw-ampm').textContent = ampm;
      $('.cw-date').textContent = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    };
    render();

    const renderWeather = () => {
      const row = $('.cw-weather');
      if (!locationOf(settings) || !last) { row.hidden = true; return; }
      row.hidden = false;
      const ageMin = Math.round((ctx.now() - last.fetchedAt) / 60_000);
      const age = last.stale || ageMin >= 60 ? ` <span class="cw-age">· ${ageMin >= 60 ? `${Math.round(ageMin / 60)}h` : `${ageMin}m`} ago</span>` : '';
      row.innerHTML = `${last.glyph} ${last.tempNow}° ${escapeHtml(last.label)} · H ${last.high} L ${last.low}${age}`;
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
