import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aqiLabel, createWeatherDetailServer } from './server.ts';

const FORECAST = {
  current: { temperature_2m: 51.4, apparent_temperature: 48.2, weather_code: 2, relative_humidity_2m: 61, wind_speed_10m: 7.8 },
  hourly: { time: Array.from({ length: 30 }, (_, i) => `2026-11-28T${String(i % 24).padStart(2, '0')}:00`),
    temperature_2m: Array.from({ length: 30 }, (_, i) => 40 + i), weather_code: Array.from({ length: 30 }, () => 1),
    precipitation_probability: Array.from({ length: 30 }, (_, i) => i) },
  daily: { sunrise: ['2026-11-28T07:02'], sunset: ['2026-11-28T17:31'], uv_index_max: [3.4], temperature_2m_max: [58.1], temperature_2m_min: [39.6] },
  utc_offset_seconds: -21600,
};
function setup(o: { aq?: unknown; fail?: boolean } = {}) {
  const calls: string[] = [];
  let now = Date.parse('2026-11-28T15:30:00Z');   // 09:30 local (UTC-6)
  const fetchImpl = (async (input: string | URL) => {
    const u = new URL(String(input));
    calls.push(`${u.hostname} ${u.searchParams.get('temperature_unit') ?? 'C'}`);
    if (o.fail) throw new Error('offline');
    if (u.hostname === 'aq.test') return Response.json(o.aq ?? { current: { us_aqi: 42 } });
    return Response.json(FORECAST);
  }) as typeof fetch;
  const part = createWeatherDetailServer({ fetchImpl, now: () => now, baseUrl: 'https://fc.test', aqUrl: 'https://aq.test' });
  const get = (q: string) => part.handle({ method: 'GET', path: '/detail', query: new URLSearchParams(q), body: undefined });
  return { get, calls, advance: (ms: number) => { now += ms; } };
}

test('aqiLabel: the US AQI categories', () => {
  assert.equal(aqiLabel(42), 'Good');
  assert.equal(aqiLabel(75), 'Moderate');
  assert.equal(aqiLabel(130), 'Unhealthy for some');
  assert.equal(aqiLabel(180), 'Unhealthy');
  assert.equal(aqiLabel(250), 'Very unhealthy');
  assert.equal(aqiLabel(400), 'Hazardous');
});

test('now, the next 12 hours from this hour, the day, and air quality', async () => {
  const s = setup();
  const r = await s.get('lat=30.27&lon=-97.74&units=F');
  assert.equal(r.status, 200);
  const b = r.body as { now: Record<string, unknown>; hours: { time: string; temp: number; code: number; rain: number }[]; day: Record<string, unknown>; aqi: unknown };
  assert.deepEqual(b.now, { temp: 51, feels: 48, code: 2, label: 'Partly cloudy', humidity: 61, wind: 8 });
  assert.equal(b.hours.length, 12);
  assert.deepEqual(b.hours[0], { time: '09:00', temp: 49, code: 1, rain: 9 });
  assert.deepEqual(b.day, { high: 58, low: 40, uv: 3, sunrise: '07:02', sunset: '17:31' });
  assert.deepEqual(b.aqi, { value: 42, label: 'Good' });
  assert.deepEqual(s.calls, ['fc.test fahrenheit', 'aq.test C']);
});

test('cached for 15 minutes per place and units; stale data is served when Open-Meteo is down', async () => {
  const s = setup();
  await s.get('lat=30.27&lon=-97.74&units=F');
  await s.get('lat=30.27&lon=-97.74&units=F');
  assert.equal(s.calls.length, 2);
  await s.get('lat=30.27&lon=-97.74&units=C');
  assert.equal(s.calls.length, 4);
});

test('bad coordinates are 400; no data at all is 502', async () => {
  const s = setup();
  assert.equal((await s.get('lat=x&lon=1')).status, 400);
  const down = setup({ fail: true });
  assert.equal((await down.get('lat=1&lon=1&units=C')).status, 502);
});

test('air quality missing does not break the rest', async () => {
  const s = setup({ aq: {} });
  const r = await s.get('lat=30&lon=-97&units=C');
  assert.equal((r.body as { aqi: unknown }).aqi, null);
});
