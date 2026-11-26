// Weather for the clock slide: Open-Meteo current conditions + today's high/low, cached 15 min per
// (lat, lon, units). If Open-Meteo is unreachable the last good value is served with stale: true.
import type { SlideServerPart } from '../../server/slide-servers.ts';
import { describeWmo } from './wmo.ts';

export { describeWmo };

const TTL_MS = 15 * 60_000;

export interface Weather {
  tempNow: number; code: number; label: string; glyph: string; high: number; low: number; fetchedAt: number; stale: boolean;
}

interface OpenMeteo {
  current?: { temperature_2m?: number; weather_code?: number };
  daily?: { temperature_2m_max?: number[]; temperature_2m_min?: number[] };
}

export function createWeatherServer(opts: { fetchImpl: typeof fetch; now: () => number; baseUrl?: string }): SlideServerPart {
  const base = (opts.baseUrl ?? 'https://api.open-meteo.com').replace(/\/+$/, '');
  const cache = new Map<string, Weather>();

  async function fetchWeather(lat: number, lon: number, units: 'C' | 'F'): Promise<Weather> {
    const q = new URLSearchParams({
      latitude: String(lat), longitude: String(lon),
      current: 'temperature_2m,weather_code',
      daily: 'temperature_2m_max,temperature_2m_min',
      forecast_days: '1', timezone: 'auto',
    });
    if (units === 'F') q.set('temperature_unit', 'fahrenheit');
    const r = await opts.fetchImpl(`${base}/v1/forecast?${q}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Open-Meteo HTTP ${r.status}`);
    const d = (await r.json()) as OpenMeteo;
    const now = d.current?.temperature_2m;
    const code = d.current?.weather_code;
    if (typeof now !== 'number' || typeof code !== 'number') throw new Error('Open-Meteo response missing current conditions');
    const { label, glyph } = describeWmo(code);
    return {
      tempNow: Math.round(now), code, label, glyph,
      high: Math.round(d.daily?.temperature_2m_max?.[0] ?? now),
      low: Math.round(d.daily?.temperature_2m_min?.[0] ?? now),
      fetchedAt: opts.now(), stale: false,
    };
  }

  return {
    type: 'clock-weather',
    async handle(req) {
      if (req.method !== 'GET' || req.path !== '/weather') return { status: 404, body: { error: 'not found' } };
      const lat = Number(req.query.get('lat'));
      const lon = Number(req.query.get('lon'));
      const units = req.query.get('units') === 'F' ? 'F' : 'C';
      if (!req.query.get('lat') || !req.query.get('lon') || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        return { status: 400, body: { error: 'lat and lon are required' } };
      }
      const key = `${lat.toFixed(3)},${lon.toFixed(3)},${units}`;
      const cached = cache.get(key);
      if (cached && opts.now() - cached.fetchedAt < TTL_MS) return { status: 200, body: cached };
      try {
        const fresh = await fetchWeather(lat, lon, units);
        cache.set(key, fresh);
        return { status: 200, body: fresh };
      } catch (e) {
        if (cached) return { status: 200, body: { ...cached, stale: true } };
        return { status: 502, body: { error: `weather unavailable: ${e instanceof Error ? e.message : String(e)}` } };
      }
    },
  };
}

export default createWeatherServer({
  fetchImpl: (...a) => fetch(...a),
  now: () => Date.now(),
  baseUrl: process.env.OPEN_METEO_URL,
});
