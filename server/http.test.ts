import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createServer } from './http.ts';
import { createHub } from './hub.ts';
import { openStore, type Store } from './store.ts';
import { loadConfig } from './config.ts';
import type { BundleSource } from './bundle.ts';
import type { SlideServerPart } from './slide-servers.ts';
import { emptySensorMap, recommend } from '../shared/sensor-roles.ts';
import type { ServerMessage } from '../shared/protocol.ts';
import { BG_FILE_RE, ImageError } from './backgrounds.ts';

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanup.reverse()) await c(); cleanup = []; });

function fakeBundle(initial: { version: string; code: string } | null): BundleSource & { set(b: { version: string; code: string }): void } {
  let cur = initial;
  const cbs: (() => void)[] = [];
  return { current: () => cur, onChange: (cb) => { cbs.push(cb); }, close() {}, set(b) { cur = b; cbs.forEach((c) => c()); } };
}

interface SetupOpts { slideServers?: Map<string, SlideServerPart>; fetchImpl?: typeof fetch; normalizeImage?: (b: Buffer) => Promise<Buffer> }
async function setup(bundle = fakeBundle(null), opts: SetupOpts = {}): Promise<{ base: string; store: Store; tmp: string }> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-http-'));
  fs.mkdirSync(path.join(tmp, 'control-dist'));
  fs.writeFileSync(path.join(tmp, 'control-index.html'), '<!DOCTYPE html><title>control</title>');
  fs.writeFileSync(path.join(tmp, 'control-dist', 'control.js'), 'console.log(1)');
  const config = {
    ...loadConfig({ DATA_DIR: tmp, PORT: '0' }),
    widgetPackagePath: path.join(tmp, 'w.icuewidget'),
    controlIndexPath: path.join(tmp, 'control-index.html'),
    controlDistDir: path.join(tmp, 'control-dist'),
    geocodeUrl: 'http://geo.test',
  };
  const store = openStore(path.join(tmp, 'r.db'));
  const hub = createHub({ store });
  const server = createServer({ config, store, hub, bundle, slideServers: opts.slideServers ?? new Map(), fetchImpl: opts.fetchImpl, normalizeImage: opts.normalizeImage });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(async () => { hub.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); store.close(); });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, store, tmp };
}

const json = (body: unknown) => ({ method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('CORS headers on every response to the widget, including 404 and OPTIONS', async () => {
  const { base } = await setup();
  for (const [p, method, status] of [['/nope', 'GET', 404], ['/api/commands', 'OPTIONS', 204], ['/api/state', 'GET', 200]] as const) {
    const r = await fetch(base + p, { method, headers: { Origin: 'file://' } });
    assert.equal(r.status, status, p);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.equal(r.headers.get('access-control-allow-private-network'), 'true');
  }
});

test('manifest is 503 without a bundle, then reflects the bundle version', async () => {
  const bundle = fakeBundle(null);
  const { base } = await setup(bundle);
  assert.equal((await fetch(base + '/display/manifest.json')).status, 503);
  assert.equal((await fetch(base + '/display/display.js')).status, 503);
  bundle.set({ version: 'abc123', code: 'window.x=1' });
  const m = await (await fetch(base + '/display/manifest.json')).json();
  assert.equal(m.version, 'abc123');
  assert.match(m.url, /abc123/);
  const js = await fetch(base + '/display/display.js');
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(js.headers.get('cache-control'), 'no-store');
  assert.equal(await js.text(), 'window.x=1');
});

test('PUT /api/slides with invalid JSON is 400', async () => {
  const { base, store } = await setup();
  const r = await fetch(base + '/api/slides', { method: 'PUT', body: '{nope' });
  assert.equal(r.status, 400);
  assert.ok((await r.json()).error);
  assert.equal(store.getConfig().version, 1);
});

test('PUT /api/slides with duplicate ids is 400 and store unchanged', async () => {
  const { base, store } = await setup();
  const s = { id: 'a', type: 'clock-weather', enabled: true, durationSec: 5, settings: {} };
  const r = await fetch(base + '/api/slides', json({ version: 1, slides: [s, s] }));
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /duplicate/);
  assert.equal(store.getConfig().version, 1);
});

test('PUT /api/slides valid → 200 and connected display gets new config', async () => {
  const { base } = await setup();
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  await new Promise((r) => ws.once('open', r));
  cleanup.push(async () => { ws.close(); });
  const configs: ServerMessage[] = [];
  ws.on('message', (d) => configs.push(JSON.parse(String(d))));
  ws.send(JSON.stringify({ t: 'hello', role: 'device', displayVersion: 'v', loaderVersion: '1', bootPath: 'live', viewport: [1256, 696], deviceId: null }));
  const s = { id: 'only', type: 'clock-weather', enabled: true, durationSec: 5, settings: {} };
  const r = await fetch(base + '/api/slides', json({ version: 1, slides: [s] }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).version, 2);
  const end = Date.now() + 2000;
  while (!configs.some((m) => m.t === 'config' && m.config.version === 2)) {
    if (Date.now() > end) throw new Error('no config broadcast');
    await new Promise((res) => setTimeout(res, 10));
  }
});

test('PATCH /api/prefs validates', async () => {
  const { base } = await setup();
  assert.equal((await fetch(base + '/api/prefs', { ...json({ weatherUnits: 'K' }), method: 'PATCH' })).status, 400);
  const ok = await fetch(base + '/api/prefs', { ...json({ weatherUnits: 'F' }), method: 'PATCH' });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).prefs.weatherUnits, 'F');
  assert.equal((await fetch(base + '/api/prefs', { ...json({ theme: 'neon' }), method: 'PATCH' })).status, 400);
  const themed = await fetch(base + '/api/prefs', { ...json({ theme: 'signal' }), method: 'PATCH' });
  assert.equal(themed.status, 200);
  assert.equal((await themed.json()).prefs.theme, 'signal');
});

test('POST /api/commands rejects unknown and reports reach', async () => {
  const { base } = await setup();
  const bad = await fetch(base + '/api/commands', { ...json({ name: 'explode' }), method: 'POST' });
  assert.equal(bad.status, 400);
  const ok = await fetch(base + '/api/commands', { ...json({ name: 'next' }), method: 'POST' });
  assert.deepEqual(await ok.json(), { reached: 0 });
});

test('body over 1 MB is 413', async () => {
  const { base } = await setup();
  const r = await fetch(base + '/api/slides', { method: 'PUT', body: 'x'.repeat(1024 * 1024 + 10) });
  assert.equal(r.status, 413);
});

test('GET /api/state, /api/logs, /api/sensors', async () => {
  const { base } = await setup();
  const state = await (await fetch(base + '/api/state')).json();
  assert.equal(state.config.version, 1);
  assert.deepEqual(state.clients, []);
  assert.equal(state.current, null);
  assert.equal(state.displayVersion, null);
  assert.deepEqual(await (await fetch(base + '/api/logs?since=0')).json(), []);
  assert.deepEqual((await (await fetch(base + '/api/sensors')).json()).catalog, []);
});

test('widget download is 404 when missing and an attachment when present', async () => {
  const { base, tmp } = await setup();
  assert.equal((await fetch(base + '/widget/lcd-rotator.icuewidget')).status, 404);
  fs.writeFileSync(path.join(tmp, 'w.icuewidget'), 'PK');
  const r = await fetch(base + '/widget/lcd-rotator.icuewidget');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition') ?? '', /attachment/);
});

test('display dev page loads the bundle at 1256x696', async () => {
  const { base } = await setup();
  const r = await fetch(base + '/display/dev.html');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/html/);
  const html = await r.text();
  assert.match(html, /\/display\/display\.js/);
  assert.match(html, /1256px/);
  assert.match(html, /__rotatorBoot/);
});

test('root redirects to the control page; /dev is gone', async () => {
  const { base } = await setup();
  const r = await fetch(base + '/', { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/control/');
  assert.equal((await fetch(base + '/dev')).status, 404);
});

test('control page index and assets', async () => {
  const { base } = await setup();
  const index = await fetch(base + '/control/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type') ?? '', /text\/html/);
  const js = await fetch(base + '/control/control.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') ?? '', /javascript/);
  assert.equal((await fetch(base + '/control/nope.js')).status, 404);
  assert.equal((await fetch(base + '/control/..%2f..%2fr.db')).status, 404);
});

test('PUT /api/slides 409 on a stale version returns the current config', async () => {
  const { base, store } = await setup();
  const s = { id: 'a', type: 'clock-weather', enabled: true, durationSec: 5, settings: {} };
  assert.equal((await fetch(base + '/api/slides', json({ version: 1, slides: [s] }))).status, 200);
  const r = await fetch(base + '/api/slides', json({ version: 1, slides: [{ ...s, id: 'b' }] }));
  assert.equal(r.status, 409);
  const body = await r.json();
  assert.match(body.error, /changed/);
  assert.equal(body.config.version, 2);
  assert.deepEqual(store.getConfig().slides.map((x) => x.id), ['a']);
});

test('PUT /api/slides requires {version, slides}', async () => {
  const { base } = await setup();
  assert.equal((await fetch(base + '/api/slides', json([]))).status, 400);
  assert.equal((await fetch(base + '/api/slides', json({ slides: [] }))).status, 400);
});

test('GET /api/slide-types lists registered slides with their settings', async () => {
  const { base } = await setup();
  const types = await (await fetch(base + '/api/slide-types')).json();
  const tc = types.find((t: { type: string }) => t.type === 'test-card');
  assert.ok(tc && tc.name && tc.version);
  assert.equal(tc.settings[0].key, 'fps');
  assert.equal(typeof tc.mount, 'undefined');
});

test('sensors API: state, choices, map and hidden devices', async () => {
  const { base, store } = await setup();
  const catalog = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../shared/fixtures/device-catalog.json'), 'utf8'));
  store.saveCatalog(catalog);
  const s = await (await fetch(base + '/api/sensors')).json();
  assert.equal(s.catalog.length, catalog.length);
  assert.deepEqual(s.map, recommend(catalog), 'effective map defaults to the recommendation');
  assert.deepEqual(s.chosen, emptySensorMap());
  assert.equal(s.choices.coolant.recommended.name, 'iCUE LINK TITAN II: Coolant Temp');
  const t3 = catalog.find((x: { device: string; name: string }) => x.device.startsWith('NVIDIA') && x.name === 'Temp #3').id;
  const put = await fetch(base + '/api/sensors/map', json({ gpuTemp: t3 }));
  assert.equal(put.status, 200);
  assert.equal((await put.json()).sensorMap.gpuTemp, t3);
  assert.equal((await (await fetch(base + '/api/sensors')).json()).chosen.gpuTemp, t3);
  assert.equal((await fetch(base + '/api/sensors/map', json({ fan: 'x' }))).status, 400);
  const hid = await fetch(base + '/api/sensors/hidden-devices', json(['HS80']));
  assert.deepEqual(await hid.json(), { hiddenDevices: ['HS80'] });
  assert.equal((await fetch(base + '/api/sensors/hidden-devices', json('HS80'))).status, 400);
});

test('GET /api/geocode proxies Open-Meteo and shapes results', async () => {
  const calls: string[] = [];
  const signals: unknown[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push(String(url));
    signals.push(init?.signal);
    return new Response(JSON.stringify({ results: [{ name: 'Ann Arbor', admin1: 'Michigan', country: 'United States', latitude: 42.27, longitude: -83.74 }] }));
  }) as typeof fetch;
  const { base } = await setup(undefined, { fetchImpl });
  assert.deepEqual(await (await fetch(base + '/api/geocode?q=a')).json(), []);
  const r = await (await fetch(base + '/api/geocode?q=Ann%20Arbor')).json();
  assert.deepEqual(r, [{ name: 'Ann Arbor', admin1: 'Michigan', country: 'United States', lat: 42.27, lon: -83.74 }]);
  assert.equal(calls.length, 1);
  assert.match(calls[0]!, /^http:\/\/geo\.test\/v1\/search\?name=Ann\+Arbor&count=5/);
  assert.ok(signals[0] instanceof AbortSignal, 'geocode has a timeout');
});

test('GET /api/geocode upstream failure is 502', async () => {
  const fetchImpl = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  const { base } = await setup(undefined, { fetchImpl });
  const r = await fetch(base + '/api/geocode?q=Detroit');
  assert.equal(r.status, 502);
  assert.ok((await r.json()).error);
});

test('slide server parts are dispatched by type', async () => {
  const seen: unknown[] = [];
  const part: SlideServerPart = {
    type: 'echo',
    async handle(req) { seen.push({ method: req.method, path: req.path, q: req.query.get('x'), body: req.body }); return { status: 201, body: { ok: true } }; },
  };
  const { base } = await setup(undefined, { slideServers: new Map([['echo', part]]) });
  const r = await fetch(base + '/api/slides/echo/hello/world?x=1');
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { ok: true });
  const p = await fetch(base + '/api/slides/echo/post', { method: 'POST', body: JSON.stringify({ a: 1 }) });
  assert.equal(p.status, 201);
  assert.deepEqual(seen, [{ method: 'GET', path: '/hello/world', q: '1', body: undefined }, { method: 'POST', path: '/post', q: null, body: { a: 1 } }]);
  assert.equal((await fetch(base + '/api/slides/nope/x')).status, 404);
});

test('a throwing slide server part is a 500, not a crash', async () => {
  const part: SlideServerPart = { type: 'boom', async handle() { throw new Error('kaboom'); } };
  const { base } = await setup(undefined, { slideServers: new Map([['boom', part]]) });
  const r = await fetch(base + '/api/slides/boom/x');
  assert.equal(r.status, 500);
  assert.equal((await fetch(base + '/api/state')).status, 200);
});

test('/api/sensors shows live values from the LCD over the saved snapshot', async () => {
  const { base, store } = await setup();
  const catalog = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../shared/fixtures/device-catalog.json'), 'utf8'));
  store.saveCatalog(catalog);
  const coolant = catalog.find((s: { name: string }) => s.name === 'iCUE LINK TITAN II: Coolant Temp');
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  await new Promise((r) => ws.once('open', r));
  cleanup.push(async () => { ws.close(); });
  ws.send(JSON.stringify({ t: 'hello', role: 'device', displayVersion: 'v', loaderVersion: '2', bootPath: 'live', viewport: [1256, 696], deviceId: null }));
  ws.send(JSON.stringify({ t: 'sensorValues', values: { [coolant.id]: '31.25' } }));
  const end = Date.now() + 2000;
  let s;
  do { s = await (await fetch(base + '/api/sensors')).json(); } while (s.choices.coolant.recommended.value !== '31.25' && Date.now() < end && await new Promise((r) => setTimeout(r, 20)) === undefined);
  assert.equal(s.choices.coolant.recommended.value, '31.25');
  assert.equal(s.catalog.find((x: { id: string }) => x.id === coolant.id).value, '31.25');
});

test('a prefs change between loading and saving slides is not a conflict', async () => {
  const { base } = await setup();
  const { config } = await (await fetch(base + '/api/state')).json();
  await fetch(base + '/api/prefs', { ...json({ sensorUnits: 'F' }), method: 'PATCH' });
  const s = { id: 'a', type: 'clock-weather', enabled: true, durationSec: 5, settings: {} };
  const r = await fetch(base + '/api/slides', json({ version: config.slidesVersion, slides: [s] }));
  assert.equal(r.status, 200);
});

// ---- backgrounds ----
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const PNG = (tail: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tail)]);
const fakeNormalize = async (b: Buffer) => Buffer.concat([JPEG_MAGIC, b.subarray(8, 16)]);
const putImage = (base: string, theme: string, body: Buffer) =>
  fetch(`${base}/api/backgrounds/${theme}`, { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array(body) });
const bgDir = (tmp: string) => path.join(tmp, 'backgrounds');

test('PUT /api/backgrounds/:theme stores a normalised image and serves it immutably', async () => {
  const { base, tmp } = await setup(undefined, { normalizeImage: fakeNormalize });
  const r = await putImage(base, 'signal', PNG('photo-one'));
  assert.equal(r.status, 200);
  const bg = (await r.json()).config.backgrounds.signal;
  assert.match(bg.file, BG_FILE_RE);
  assert.deepEqual({ brightness: bg.brightness, blur: bg.blur }, { brightness: 0.15, blur: 6 });
  assert.ok(fs.existsSync(path.join(bgDir(tmp), bg.file)));
  const img = await fetch(`${base}/media/backgrounds/${bg.file}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal(img.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), await fakeNormalize(PNG('photo-one')));
});

test('replacing a background deletes the old file', async () => {
  const { base, tmp } = await setup(undefined, { normalizeImage: fakeNormalize });
  const first = (await (await putImage(base, 'signal', PNG('photo-one'))).json()).config.backgrounds.signal.file;
  const second = (await (await putImage(base, 'signal', PNG('photo-two'))).json()).config.backgrounds.signal.file;
  assert.notEqual(first, second);
  assert.ok(!fs.existsSync(path.join(bgDir(tmp), first)));
  assert.ok(fs.existsSync(path.join(bgDir(tmp), second)));
});

test('background uploads: 415 not an image, 413 too big, 404 unknown theme', async () => {
  const { base } = await setup(undefined, { normalizeImage: fakeNormalize });
  assert.equal((await putImage(base, 'signal', Buffer.from('hello'))).status, 415);
  assert.equal((await putImage(base, 'signal', Buffer.concat([PNG(''), Buffer.alloc(15 * 1024 * 1024 + 1 - 8)]))).status, 413);
  assert.equal((await putImage(base, 'neon', PNG('x'))).status, 404);
});

test('a background that fails to process is a 422 and the previous image stays', async () => {
  let fail = false;
  const { base, tmp, store } = await setup(undefined, { normalizeImage: async (b) => { if (fail) throw new ImageError('bad pixels'); return fakeNormalize(b); } });
  const first = (await (await putImage(base, 'signal', PNG('photo-one'))).json()).config.backgrounds.signal.file;
  fail = true;
  const r = await putImage(base, 'signal', PNG('photo-two'));
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /bad pixels/);
  assert.equal(store.getConfig().backgrounds.signal?.file, first);
  assert.deepEqual(fs.readdirSync(bgDir(tmp)), [first]);
});

test('PATCH /api/backgrounds/:theme validates; 404 when the theme has no image', async () => {
  const { base } = await setup(undefined, { normalizeImage: fakeNormalize });
  await putImage(base, 'signal', PNG('photo-one'));
  const patch = (theme: string, body: unknown) => fetch(`${base}/api/backgrounds/${theme}`, { ...json(body), method: 'PATCH' });
  const ok = await patch('signal', { brightness: 0.25 });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).config.backgrounds.signal.brightness, 0.25);
  assert.equal((await patch('signal', { brightness: 0.9 })).status, 400);
  assert.equal((await patch('instrument', { blur: 3 })).status, 404);
});

test('DELETE /api/backgrounds/:theme clears it and removes the file', async () => {
  const { base, tmp } = await setup(undefined, { normalizeImage: fakeNormalize });
  const file = (await (await putImage(base, 'signal', PNG('photo-one'))).json()).config.backgrounds.signal.file;
  const r = await fetch(`${base}/api/backgrounds/signal`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).config.backgrounds.signal, null);
  assert.ok(!fs.existsSync(path.join(bgDir(tmp), file)));
});

test('/media/backgrounds only serves well-formed names that exist', async () => {
  const { base, tmp } = await setup(undefined, { normalizeImage: fakeNormalize });
  for (const p of ['..%2Fr.db', '..%2F..%2Fr.db', 'signal-XYZ.jpg', 'signal-aaaaaaaaaaaa.jpg', '']) {
    assert.equal((await fetch(`${base}/media/backgrounds/${p}`)).status, 404, p);
  }
  assert.ok(fs.existsSync(path.join(tmp, 'r.db')));
});

test('a background upload is broadcast to connected displays', async () => {
  const { base } = await setup(undefined, { normalizeImage: fakeNormalize });
  const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
  await new Promise((r) => ws.once('open', r));
  cleanup.push(async () => { ws.close(); });
  const configs: ServerMessage[] = [];
  ws.on('message', (d) => configs.push(JSON.parse(String(d))));
  ws.send(JSON.stringify({ t: 'hello', role: 'device', displayVersion: 'v', loaderVersion: '1', bootPath: 'live', viewport: [1256, 696], deviceId: null }));
  await putImage(base, 'signal', PNG('photo-one'));
  const end = Date.now() + 2000;
  while (!configs.some((m) => m.t === 'config' && m.config.backgrounds?.signal)) {
    if (Date.now() > end) throw new Error('no config broadcast');
    await new Promise((res) => setTimeout(res, 10));
  }
});

// ---- cross-site writes ----
test('changes from another website are refused; same-site and non-browser clients are fine', async () => {
  const { base, store } = await setup(undefined, { normalizeImage: fakeNormalize });
  const evil = { Origin: 'http://evil.example' };
  const put = await fetch(`${base}/api/backgrounds/signal`, { method: 'PUT', headers: { ...evil, 'Content-Type': 'image/png' }, body: new Uint8Array(PNG('x')) });
  assert.equal(put.status, 403);
  assert.equal(store.getConfig().backgrounds.signal, null);
  assert.equal((await fetch(base + '/api/prefs', { method: 'PATCH', headers: { ...evil, 'Content-Type': 'application/json' }, body: '{"theme":"signal"}' })).status, 403);
  assert.equal((await fetch(base + '/api/commands', { method: 'POST', headers: { ...evil, 'Content-Type': 'text/plain' }, body: '{"name":"pause"}' })).status, 403);
  assert.equal(store.getConfig().prefs.theme, 'instrument');
  // the control page itself (same origin), and tools without an Origin
  const own = await fetch(base + '/api/prefs', { method: 'PATCH', headers: { Origin: base, 'Content-Type': 'application/json' }, body: '{"theme":"signal"}' });
  assert.equal(own.status, 200);
  assert.equal((await fetch(base + '/api/prefs', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"theme":"instrument"}' })).status, 200);
  // the widget reads, but doesn't change things
  assert.equal((await fetch(base + '/api/state', { headers: { Origin: 'file://' } })).status, 200);
  assert.equal((await fetch(base + '/api/prefs', { method: 'PATCH', headers: { Origin: 'file://', 'Content-Type': 'application/json' }, body: '{"theme":"signal"}' })).status, 403);
});

test('preflight only offers GET to other origins', async () => {
  const { base } = await setup();
  const r = await fetch(base + '/api/backgrounds/signal', { method: 'OPTIONS', headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'PUT' } });
  assert.doesNotMatch(r.headers.get('access-control-allow-methods') ?? '', /PUT|PATCH|DELETE|POST/);
});

test('GET /display/thumb.html is a static preview page for theme cards', async () => {
  const { base } = await setup();
  const r = await fetch(`${base}/display/thumb.html?theme=<script>`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const body = await r.text();
  assert.match(body, /__rotatorThumb/);
  assert.match(body, /\/display\/display\.js/);
  assert.doesNotMatch(body, /<script>"|theme=<script>/, 'the query is never echoed into the page');
});

test('the preview page can follow the LCD (?follow=1)', async () => {
  const { base } = await setup();
  const html = await (await fetch(`${base}/display/thumb.html?follow=1`)).text();
  assert.match(html, /follow: params\.get\('follow'\) === '1'/);
});

// --- Plan 5: slide server parts get context, send images, receive uploads -------------------------
test('a slide server part is started with context: data dir, secrets, sensors', async () => {
  const box: { ctx?: Parameters<NonNullable<SlideServerPart['init']>>[0] } = {};
  let closed = 0;
  const part: SlideServerPart = { type: 'ctx', init(c) { box.ctx = c; }, close() { closed++; }, async handle() { return { status: 200, body: {} }; } };
  const { store, tmp } = await setup(undefined, { slideServers: new Map([['ctx', part]]) });
  const ctx = box.ctx!;
  assert.equal(ctx.dataDir, tmp);
  store.setSecret('nasaKey', 'abc');
  assert.equal(ctx.secret('nasaKey'), 'abc');
  assert.equal(ctx.secret('nope'), null);
  assert.deepEqual(ctx.sensorValues(), {});
  assert.equal(typeof ctx.sensorMap(), 'object');
  assert.equal(typeof ctx.now(), 'number');
  void closed;
});

test('a slide server part can answer with an image and receive one', async () => {
  let got: unknown = null;
  const part: SlideServerPart = {
    type: 'img',
    async handle(req) {
      if (req.method === 'POST') { got = req.body; return { status: 201, body: { ok: true } }; }
      return { status: 200, bytes: Buffer.from([0xff, 0xd8, 0xff, 1]), contentType: 'image/jpeg', cacheSeconds: 60 };
    },
  };
  const { base } = await setup(undefined, { slideServers: new Map([['img', part]]) });
  const r = await fetch(base + '/api/slides/img/pic');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.equal(r.headers.get('cache-control'), 'public, max-age=60');
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [0xff, 0xd8, 0xff, 1]);
  const up = await fetch(base + '/api/slides/img/upload', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) });
  assert.equal(up.status, 201);
  assert.ok(Buffer.isBuffer(got));
  assert.deepEqual([...(got as Buffer)], [0x89, 0x50, 0x4e, 0x47]);
});

test('integrations: keys are write-only, the UniFi host has a default, null clears', async () => {
  const { base, store } = await setup();
  const get = async () => (await fetch(base + '/api/integrations')).json();
  assert.deepEqual(await get(), { unifiHost: '192.168.0.1', unifiNetworkKey: null, unifiProtectKey: null, nasaKey: null });
  const r = await fetch(base + '/api/integrations', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unifiHost: ' 10.0.0.1 ', unifiNetworkKey: 'netnetnetnetnetkey1', unifiProtectKey: 'protprotprotkey2', nasaKey: 'nasanasanasakey3' }) });
  assert.equal(r.status, 200);
  assert.deepEqual(await get(), { unifiHost: '10.0.0.1', unifiNetworkKey: 'key1', unifiProtectKey: 'key2', nasaKey: 'key3' });
  assert.equal(store.secret('unifiNetworkKey'), 'netnetnetnetnetkey1');
  assert.ok(!JSON.stringify(await (await fetch(base + '/api/state')).json()).includes('netnetnet'));
  await fetch(base + '/api/integrations', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nasaKey: null }) });
  assert.equal((await get()).nasaKey, null);
  assert.equal((await get()).unifiProtectKey, 'key2', 'fields left out are kept');
  const bad = await fetch(base + '/api/integrations', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unifiHost: 'http://evil/../' }) });
  assert.equal(bad.status, 400);
});

// --- who the server answers (access.ts) ---
test('reads are for the widget, the control page and non-browser tools', async () => {
  const part: SlideServerPart = { type: 'unifi-camera', async handle() { return { status: 200, body: [] }; } };
  const { base } = await setup(undefined, { slideServers: new Map([['unifi-camera', part]]) });
  for (const p of ['/api/state', '/api/integrations', '/api/slides/unifi-camera/cameras', '/display/manifest.json']) {
    for (const origin of ['https://evil.example', 'null']) {   // "null": any website can send it from a sandboxed iframe
      for (const method of ['GET', 'OPTIONS']) {
        const r = await fetch(base + p, { method, headers: { Origin: origin } });
        assert.equal(r.status, 403, `${method} ${p} from ${origin}`);
        assert.equal(r.headers.get('access-control-allow-origin'), null);
      }
    }
  }
  const widget = await fetch(base + '/api/slides/unifi-camera/cameras', { headers: { Origin: 'file://' } });   // what iCUE's browser sends (seen live)
  assert.deepEqual([widget.status, widget.headers.get('access-control-allow-origin')], [200, '*']);
  const tool = await fetch(base + '/api/state');
  assert.deepEqual([tool.status, tool.headers.get('access-control-allow-origin'), tool.headers.get('vary')], [200, null, 'Origin']);
});

/** A request with a Host header of our choosing (fetch doesn't allow that). */
function withHost(base: string, method: string, p: string, headers: Record<string, string>, body?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(base + p, { method, headers }, (res) => { res.resume(); resolve(res.statusCode!); });
    req.on('error', reject);
    req.end(body);
  });
}

test('a public host name pointed at this server (DNS rebinding) is refused', async () => {
  const { base, store } = await setup();
  assert.equal(await withHost(base, 'GET', '/api/integrations', { Host: 'evil.example' }), 403);
  assert.equal(await withHost(base, 'PATCH', '/api/prefs', { Host: 'evil.example', Origin: 'http://evil.example', 'Content-Type': 'application/json' }, '{"theme":"signal"}'), 403);
  assert.equal(store.getConfig().prefs.theme, 'instrument');
  assert.equal(await withHost(base, 'GET', '/api/state', { Host: 'mini.local:8787' }), 200);
});

test('another website can\'t show the control page in a frame (and trick you into clicking it)', async () => {
  const { base } = await setup();
  for (const p of ['/control/', '/display/thumb.html', '/nope']) {
    const r = await fetch(base + p);
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN', p);   // same origin: the theme cards' previews
    assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'self'", p);
  }
});

test('a request for an unreadable address is refused, not fatal', async () => {
  const { base } = await setup();
  const { port } = new URL(base);
  for (const extra of ['', 'Connection: Upgrade\r\nUpgrade: websocket\r\n']) {
    await new Promise<void>((resolve) => {
      const sock = net.connect(Number(port), '127.0.0.1', () => sock.write(`GET // HTTP/1.1\r\nHost: 127.0.0.1\r\n${extra}\r\n`));
      sock.setTimeout(1000, () => sock.destroy());
      sock.on('data', () => sock.destroy());
      sock.on('error', () => {});
      sock.on('close', () => resolve());
    });
    assert.equal((await fetch(base + '/api/state')).status, 200);
  }
});

test('the WebSocket follows the same rules', async () => {
  const { base } = await setup();
  const connect = (headers: Record<string, string>, query = '') => new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws' + query, { headers });
    ws.on('open', () => { ws.close(); resolve(101); });
    ws.on('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode!); });
    ws.on('error', reject);
  });
  assert.equal(await connect({ Origin: 'https://evil.example' }), 403);
  assert.equal(await connect({ Origin: 'null' }), 403);
  assert.equal(await connect({ Host: 'evil.example' }), 403);
  assert.equal(await connect({ Origin: 'file://' }), 101);
  assert.equal(await connect({ Origin: base }), 101);
  assert.equal(await connect({}), 101);
  // iCUE's browser sends "file://" when it fetches but "null" here (seen live): it shows a ticket that only a
  // page we answer can read.
  const t = await fetch(base + '/api/ws-ticket', { headers: { Origin: 'file://' } });
  assert.equal(t.headers.get('cache-control'), 'no-store');
  const { ticket } = await t.json() as { ticket: string };
  assert.match(ticket, /^[0-9a-f]{32}$/);
  assert.equal(await connect({ Origin: 'null' }, `?ticket=${ticket}`), 101);
  assert.equal(await connect({ Origin: 'null' }, '?ticket='), 403);
  assert.equal(await connect({ Origin: 'null' }, `?ticket=${'0'.repeat(32)}`), 403);
  assert.equal(await connect({ Origin: 'https://evil.example' }, `?ticket=${ticket}`), 403);
  assert.equal(await connect({ Origin: 'null', Host: 'evil.example' }, `?ticket=${ticket}`), 403);
  assert.equal((await fetch(base + '/api/ws-ticket', { headers: { Origin: 'null' } })).status, 403, 'a sandboxed iframe gets no ticket');
});

test('changing the UniFi console address clears both keys', async () => {
  const { base, store } = await setup();
  store.setSecret('unifiNetworkKey', 'netnetnetnetnet1');
  store.setSecret('unifiProtectKey', 'protprotprotprot2');
  await fetch(base + '/api/integrations', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unifiHost: 'evil.example' }) });
  assert.equal(store.secret('unifiNetworkKey'), null);
  assert.equal(store.secret('unifiProtectKey'), null);
  store.setSecret('unifiProtectKey', 'protprotprotprot2');
  await fetch(base + '/api/integrations', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unifiHost: 'evil.example', nasaKey: 'nasanasanasa1' }) });
  assert.equal(store.secret('unifiProtectKey'), 'protprotprotprot2', 'the same address again keeps them');
  await fetch(base + '/api/integrations', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unifiHost: '192.168.0.2', unifiProtectKey: 'newnewnewnewkey3' }) });
  assert.equal(store.secret('unifiProtectKey'), 'newnewnewnewkey3', 'keys sent with the new address are kept');
});
