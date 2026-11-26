import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWeatherServer, describeWmo } from './server.ts';

const OM = { current: { temperature_2m: 71.6, weather_code: 2 }, daily: { temperature_2m_max: [75.2], temperature_2m_min: [59.9] } };

function harness(respond: (url: string) => unknown = () => OM) {
  let t = 1_000_000;
  const calls: string[] = [];
  const signals: unknown[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    signals.push(init?.signal);
    const body = respond(String(url));
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body));
  }) as typeof fetch;
  const srv = createWeatherServer({ fetchImpl, now: () => t, baseUrl: 'http://wx' });
  const get = (q: string) => srv.handle({ method: 'GET', path: '/weather', query: new URLSearchParams(q), body: undefined });
  return { srv, calls, signals, get, advance: (ms: number) => { t += ms; } };
}

test('fetches and shapes current conditions and today', async () => {
  const { get, calls } = harness();
  const r = await get('lat=42.27&lon=-83.74&units=C');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { tempNow: 72, code: 2, label: 'Partly cloudy', glyph: describeWmo(2).glyph, high: 75, low: 60, fetchedAt: 1_000_000, stale: false });
  assert.match(calls[0]!, /^http:\/\/wx\/v1\/forecast\?/);
  assert.match(calls[0]!, /latitude=42\.27&longitude=-83\.74/);
  assert.match(calls[0]!, /current=temperature_2m%2Cweather_code/);
  assert.match(calls[0]!, /forecast_days=1/);
  assert.doesNotMatch(calls[0]!, /fahrenheit/);
});

test('units F asks Open-Meteo for fahrenheit', async () => {
  const { get, calls } = harness();
  await get('lat=1&lon=2&units=F');
  assert.match(calls[0]!, /temperature_unit=fahrenheit/);
});

test('serves from cache within 15 minutes', async () => {
  const { get, calls, advance } = harness();
  await get('lat=1&lon=2&units=C');
  advance(15 * 60_000 - 1);
  await get('lat=1&lon=2&units=C');
  assert.equal(calls.length, 1);
});

test('cache is per location and units', async () => {
  const { get, calls } = harness();
  await get('lat=1&lon=2&units=C');
  await get('lat=1&lon=2&units=F');
  await get('lat=3&lon=2&units=C');
  assert.equal(calls.length, 3);
});

test('refetches after 15 minutes', async () => {
  const { get, calls, advance } = harness();
  await get('lat=1&lon=2&units=C');
  advance(15 * 60_000);
  await get('lat=1&lon=2&units=C');
  assert.equal(calls.length, 2);
});

test('stale on upstream failure: last value with stale=true', async () => {
  let fail = false;
  const { get, advance } = harness(() => (fail ? new Error('offline') : OM));
  await get('lat=1&lon=2&units=C');
  fail = true;
  advance(20 * 60_000);
  const r = await get('lat=1&lon=2&units=C');
  assert.equal(r.status, 200);
  assert.equal((r.body as { stale: boolean }).stale, true);
  assert.equal((r.body as { fetchedAt: number }).fetchedAt, 1_000_000);
});

test('502 with no cache and upstream failure', async () => {
  const { get } = harness(() => new Error('offline'));
  const r = await get('lat=1&lon=2&units=C');
  assert.equal(r.status, 502);
});

test('400 on missing or bad lat/lon; 404 on other paths', async () => {
  const { get, srv } = harness();
  assert.equal((await get('lon=2')).status, 400);
  assert.equal((await get('lat=abc&lon=2')).status, 400);
  assert.equal((await get('lat=95&lon=2')).status, 400);
  assert.equal((await srv.handle({ method: 'GET', path: '/nope', query: new URLSearchParams(), body: undefined })).status, 404);
});

test('describeWmo covers common codes and unknowns', () => {
  assert.equal(describeWmo(0).label, 'Clear');
  assert.equal(describeWmo(3).label, 'Overcast');
  assert.equal(describeWmo(61).label, 'Rain');
  assert.equal(describeWmo(999).label, 'Unknown');
  for (const c of [0, 1, 2, 3, 45, 51, 61, 71, 80, 95]) assert.ok(describeWmo(c).glyph.length > 0);
});

test('upstream requests carry a timeout signal', async () => {
  const { get, signals } = harness();
  await get('lat=1&lon=2&units=C');
  assert.ok(signals[0] instanceof AbortSignal);
});
