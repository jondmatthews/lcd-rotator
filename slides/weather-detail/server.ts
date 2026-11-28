// Weather detail (Plan 5): Open-Meteo's forecast (now, the next 12 hours, today's range, UV, sunrise and sunset)
// and its air-quality API (US AQI), cached 15 minutes per place and units. If Open-Meteo is down, the last good
// answer is served with stale: true.
import type { SlideServerPart } from '../../server/slide-servers.ts';
import { describeWmo } from '../clock-weather/wmo.ts';

const TTL_MS = 15 * 60_000;
const HOURS = 12;

export interface Detail {
  now: { temp: number; feels: number; code: number; label: string; humidity: number; wind: number };
  hours: { time: string; temp: number; code: number; rain: number }[];
  day: { high: number; low: number; uv: number; sunrise: string; sunset: string };
  aqi: { value: number; label: string } | null;
  stale?: boolean;
}

/** The US AQI category, in plain words. */
export function aqiLabel(v: number): string {
  if (v <= 50) return 'Good';
  if (v <= 100) return 'Moderate';
  if (v <= 150) return 'Unhealthy for some';
  if (v <= 200) return 'Unhealthy';
  if (v <= 300) return 'Very unhealthy';
  return 'Hazardous';
}

type Obj = Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const arr = (v: unknown) => (Array.isArray(v) ? v : []);
const hhmm = (iso: unknown) => (typeof iso === 'string' ? iso.slice(11, 16) : '');

export function createWeatherDetailServer(opts: { fetchImpl: typeof fetch; now: () => number; baseUrl?: string; aqUrl?: string }): SlideServerPart {
  const base = (opts.baseUrl ?? 'https://api.open-meteo.com').replace(/\/+$/, '');
  const aqBase = (opts.aqUrl ?? 'https://air-quality-api.open-meteo.com').replace(/\/+$/, '');
  const cache = new Map<string, { at: number; detail: Detail }>();

  async function getJson(url: string): Promise<Obj> {
    const r = await opts.fetchImpl(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json() as Obj;
  }

  async function fetchDetail(lat: number, lon: number, units: 'C' | 'F'): Promise<Detail> {
    const q = new URLSearchParams({
      latitude: String(lat), longitude: String(lon), timezone: 'auto', forecast_days: '2',
      current: 'temperature_2m,apparent_temperature,weather_code,relative_humidity_2m,wind_speed_10m',
      hourly: 'temperature_2m,weather_code,precipitation_probability',
      daily: 'sunrise,sunset,uv_index_max,temperature_2m_max,temperature_2m_min',
    });
    if (units === 'F') { q.set('temperature_unit', 'fahrenheit'); q.set('wind_speed_unit', 'mph'); }
    const f = await getJson(`${base}/v1/forecast?${q}`);
    const cur = (f.current ?? {}) as Obj;
    const hourly = (f.hourly ?? {}) as Obj;
    const daily = (f.daily ?? {}) as Obj;
    // The forecast's hours are in the place's local time; start at the hour it is there now.
    const local = new Date(opts.now() + num(f.utc_offset_seconds) * 1000).toISOString().slice(0, 13);
    const times = arr(hourly.time).map(String);
    const start = Math.max(0, times.findIndex((t) => t.slice(0, 13) === local));
    const hours = times.slice(start, start + HOURS).map((t, i) => ({
      time: hhmm(t), temp: Math.round(num(arr(hourly.temperature_2m)[start + i])),
      code: num(arr(hourly.weather_code)[start + i]), rain: Math.round(num(arr(hourly.precipitation_probability)[start + i])),
    }));
    let aqi: Detail['aqi'] = null;
    try {
      const a = await getJson(`${aqBase}/v1/air-quality?${new URLSearchParams({ latitude: String(lat), longitude: String(lon), current: 'us_aqi' })}`);
      const v = ((a.current ?? {}) as Obj).us_aqi;
      if (typeof v === 'number') aqi = { value: Math.round(v), label: aqiLabel(v) };
    } catch { /* air quality is a bonus */ }
    const code = num(cur.weather_code);
    return {
      now: { temp: Math.round(num(cur.temperature_2m)), feels: Math.round(num(cur.apparent_temperature)), code, label: describeWmo(code).label,
        humidity: Math.round(num(cur.relative_humidity_2m)), wind: Math.round(num(cur.wind_speed_10m)) },
      hours,
      day: { high: Math.round(num(arr(daily.temperature_2m_max)[0])), low: Math.round(num(arr(daily.temperature_2m_min)[0])),
        uv: Math.round(num(arr(daily.uv_index_max)[0])), sunrise: hhmm(arr(daily.sunrise)[0]), sunset: hhmm(arr(daily.sunset)[0]) },
      aqi,
    };
  }

  return {
    type: 'weather-detail',
    async handle(req) {
      if (req.method !== 'GET' || req.path !== '/detail') return { status: 404, body: { error: 'not found' } };
      const lat = Number(req.query.get('lat'));
      const lon = Number(req.query.get('lon'));
      const units = req.query.get('units') === 'F' ? 'F' : 'C';
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { status: 400, body: { error: 'lat and lon must be numbers' } };
      const key = `${lat.toFixed(2)},${lon.toFixed(2)},${units}`;
      const hit = cache.get(key);
      if (hit && opts.now() - hit.at < TTL_MS) return { status: 200, body: hit.detail };
      try {
        const detail = await fetchDetail(lat, lon, units);
        cache.set(key, { at: opts.now(), detail });
        return { status: 200, body: detail };
      } catch (e) {
        if (hit) return { status: 200, body: { ...hit.detail, stale: true } };
        return { status: 502, body: { error: `weather unavailable: ${e instanceof Error ? e.message : String(e)}` } };
      }
    },
  };
}

export default createWeatherDetailServer({ fetchImpl: (...a) => fetch(...a), now: () => Date.now() });
