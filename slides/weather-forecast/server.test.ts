import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createForecastServer } from './server.ts';

const DAILY = {
  daily: {
    time: ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'],
    weather_code: [0, 2, 61, 95, 3],
    temperature_2m_max: [71.6, 68.2, 55.5, 60, 64.4],
    temperature_2m_min: [49.4, 50.1, 44.9, 41, 45.5],
    precipitation_probability_max: [0, 10, 80, 65, 5],
  },
};
function setup(o: { fail?: boolean } = {}) {
  const calls: URL[] = [];
  let now = Date.parse('2026-11-28T15:30:00Z');
  let fail = o.fail ?? false;
  const fetchImpl = (async (input: string | URL) => {
    calls.push(new URL(String(input)));
    if (fail) throw new Error('offline');
    return Response.json(DAILY);
  }) as typeof fetch;
  const part = createForecastServer({ fetchImpl, now: () => now, baseUrl: 'https://fc.test' });
  const get = (q: string, path = '/daily') => part.handle({ method: 'GET', path, query: new URLSearchParams(q), body: undefined });
  return { get, calls, advance: (ms: number) => { now += ms; }, setFail: (f: boolean) => { fail = f; } };
}

test('five days: date, weather code, rounded high and low, chance of rain', async () => {
  const s = setup();
  const r = await s.get('lat=30.27&lon=-97.74&units=C');
  assert.equal(r.status, 200);
  assert.deepEqual((r.body as { days: unknown[] }).days, [
    { date: '2026-11-28', code: 0, high: 72, low: 49, rain: 0 },
    { date: '2026-11-29', code: 2, high: 68, low: 50, rain: 10 },
    { date: '2026-11-30', code: 61, high: 56, low: 45, rain: 80 },
    { date: '2026-12-01', code: 95, high: 60, low: 41, rain: 65 },
    { date: '2026-12-02', code: 3, high: 64, low: 46, rain: 5 },
  ]);
  const u = s.calls[0]!;
  assert.equal(u.origin + u.pathname, 'https://fc.test/v1/forecast');
  assert.equal(u.searchParams.get('forecast_days'), '5');
  assert.equal(u.searchParams.get('timezone'), 'auto');
  assert.equal(u.searchParams.get('temperature_unit'), null);
});

test('Fahrenheit asks Open-Meteo for Fahrenheit', async () => {
  const s = setup();
  await s.get('lat=30.27&lon=-97.74&units=F');
  assert.equal(s.calls[0]!.searchParams.get('temperature_unit'), 'fahrenheit');
});

test('cached for 30 minutes per place and units', async () => {
  const s = setup();
  await s.get('lat=30.27&lon=-97.74&units=C');
  s.advance(29 * 60_000);
  await s.get('lat=30.27&lon=-97.74&units=C');
  assert.equal(s.calls.length, 1);
  await s.get('lat=30.27&lon=-97.74&units=F');
  assert.equal(s.calls.length, 2);
  s.advance(2 * 60_000);
  await s.get('lat=30.27&lon=-97.74&units=C');
  assert.equal(s.calls.length, 3);
});

test('Open-Meteo down: the last forecast marked stale, or 502 with none', async () => {
  const s = setup();
  await s.get('lat=30.27&lon=-97.74&units=C');
  s.advance(31 * 60_000);
  s.setFail(true);
  const r = await s.get('lat=30.27&lon=-97.74&units=C');
  assert.equal(r.status, 200);
  assert.equal((r.body as { stale?: boolean }).stale, true);
  assert.equal((await setup({ fail: true }).get('lat=1&lon=2&units=C')).status, 502);
});

test('bad coordinates are 400; other paths 404', async () => {
  const s = setup();
  assert.equal((await s.get('lat=nope&lon=2')).status, 400);
  assert.equal((await s.get('lat=95&lon=2')).status, 400);
  assert.equal((await s.get('lat=1&lon=2', '/other')).status, 404);
});
