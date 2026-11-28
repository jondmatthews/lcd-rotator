// 5-day forecast: Open-Meteo's daily forecast (weather, high, low, chance of rain) for the Settings weather
// location, cached 30 minutes per place and units. If Open-Meteo is down, the last good answer is served stale.
import type { SlideServerPart } from '../../server/slide-servers.ts';

const TTL_MS = 30 * 60_000;
const DAYS = 5;

export interface Day { date: string; code: number; high: number; low: number; rain: number }
export interface Forecast { days: Day[]; stale?: boolean }

type Obj = Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const arr = (v: unknown) => (Array.isArray(v) ? v : []);

export function createForecastServer(opts: { fetchImpl: typeof fetch; now: () => number; baseUrl?: string }): SlideServerPart {
  const base = (opts.baseUrl ?? 'https://api.open-meteo.com').replace(/\/+$/, '');
  const cache = new Map<string, { at: number; forecast: Forecast }>();

  async function fetchForecast(lat: number, lon: number, units: 'C' | 'F'): Promise<Forecast> {
    const q = new URLSearchParams({
      latitude: String(lat), longitude: String(lon), timezone: 'auto', forecast_days: String(DAYS),
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    });
    if (units === 'F') q.set('temperature_unit', 'fahrenheit');
    const r = await opts.fetchImpl(`${base}/v1/forecast?${q}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const daily = ((await r.json() as Obj).daily ?? {}) as Obj;
    const days = arr(daily.time).slice(0, DAYS).map((d, i) => ({
      date: String(d),
      code: num(arr(daily.weather_code)[i]),
      high: Math.round(num(arr(daily.temperature_2m_max)[i])),
      low: Math.round(num(arr(daily.temperature_2m_min)[i])),
      rain: Math.round(num(arr(daily.precipitation_probability_max)[i])),
    }));
    if (!days.length) throw new Error('no days in the forecast');
    return { days };
  }

  return {
    type: 'weather-forecast',
    async handle(req) {
      if (req.method !== 'GET' || req.path !== '/daily') return { status: 404, body: { error: 'not found' } };
      const lat = Number(req.query.get('lat') ?? NaN);
      const lon = Number(req.query.get('lon') ?? NaN);
      const units = req.query.get('units') === 'F' ? 'F' : 'C';
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { status: 400, body: { error: 'lat and lon must be numbers' } };
      const key = `${lat.toFixed(2)},${lon.toFixed(2)},${units}`;
      const hit = cache.get(key);
      if (hit && opts.now() - hit.at < TTL_MS) return { status: 200, body: hit.forecast };
      try {
        const forecast = await fetchForecast(lat, lon, units);
        cache.set(key, { at: opts.now(), forecast });
        return { status: 200, body: forecast };
      } catch (e) {
        if (hit) return { status: 200, body: { ...hit.forecast, stale: true } };
        return { status: 502, body: { error: `forecast unavailable: ${e instanceof Error ? e.message : String(e)}` } };
      }
    },
  };
}

export default createForecastServer({ fetchImpl: (...a) => fetch(...a), now: () => Date.now() });
