import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Window } from 'happy-dom';
import { registry } from '../display/slides.generated.ts';
import type { SlideContext, SlideModule } from '../display/slide-api.ts';
import type { Prefs } from '../shared/protocol.ts';
import { loadCells, loadDash } from './system-stats/display.ts';
import { dayPosition, iconFor, rangeCell } from './clock-weather/display.ts';

const folders = fs.readdirSync(import.meta.dirname, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(import.meta.dirname, d.name, 'display.ts')))
  .map((d) => d.name);

test('every slide folder is registered under its folder name', () => {
  assert.ok(folders.includes('clock-weather') && folders.includes('test-card'));
  assert.deepEqual([...registry.keys()].sort(), [...folders].sort());
});

for (const folder of folders) {
  test(`${folder}: module contract`, async () => {
    const mod = (await import(`./${folder}/display.ts`)).default as SlideModule;
    assert.equal(mod.type, folder);
    assert.ok(mod.name.length > 0);
    assert.ok(mod.version.length > 0);
    const keys = mod.settings.map((s) => s.key);
    assert.equal(new Set(keys).size, keys.length, 'setting keys unique');
    assert.equal(typeof mod.mount, 'function');
  });
}

function mountClock(prefs: Prefs, at: Date) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const ctx = {
    settings: {}, prefs, now: () => at.getTime(),
    sensors: { value: () => null, onChange: () => () => {} },
    api: async () => new Response('{}'), done() {}, log: { debug() {}, info() {}, warn() {}, error() {} },
    sensor: () => null,
  } as unknown as SlideContext;
  const slide = registry.get('clock-weather')!.mount(root, ctx);
  slide.show();
  return { root, slide, win };
}

test('clock-weather renders a time', () => {
  const { root, slide, win } = mountClock({ sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument' }, new Date(2026, 10, 25, 15, 5));
  assert.match(root.textContent ?? '', /\d{1,2}:\d{2}/);
  assert.match(root.textContent ?? '', /3:05/);
  assert.equal(slide.fps, 5);
  slide.hide(); slide.destroy(); win.close();
});

test('clock-weather honors clock24h', () => {
  const { root, slide, win } = mountClock({ sensorUnits: 'C', weatherUnits: 'C', clock24h: true, theme: 'instrument' }, new Date(2026, 10, 25, 15, 5));
  assert.match(root.textContent ?? '', /15:05/);
  slide.hide(); slide.destroy(); win.close();
});

test('clock-weather update() switches format without remount', () => {
  const { root, slide, win } = mountClock({ sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument' }, new Date(2026, 10, 25, 15, 5));
  slide.update({}, { sensorUnits: 'C', weatherUnits: 'C', clock24h: true, theme: 'instrument' });
  assert.match(root.textContent ?? '', /15:05/);
  slide.hide(); slide.destroy(); win.close();
});

test('test-card fps follows its setting', () => {
  const mod = registry.get('test-card')!;
  assert.deepEqual(mod.settings.find((s) => s.key === 'fps')?.default, 30);
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  const ctx = { settings: { fps: 45 }, prefs: { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument' }, now: () => 0 } as unknown as SlideContext;
  const slide = mod.mount(root, ctx);
  assert.equal(slide.fps, 45);
  slide.update({ fps: 20 }, ctx.prefs);
  assert.equal(slide.fps, 20);
  slide.destroy(); win.close();
});

function testCardHarness(settings: Record<string, unknown>) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  const pending = new Set<number>();
  let seq = 0;
  (win as any).requestAnimationFrame = () => { seq++; pending.add(seq); return seq; };
  (win as any).cancelAnimationFrame = (id: number) => { pending.delete(id); };
  const ctx = { settings, prefs: { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument' }, now: () => 0 } as unknown as SlideContext;
  const slide = registry.get('test-card')!.mount(root, ctx);
  return { win, slide, pending, ctx };
}

test('test-card: showing again does not start a second animation loop', () => {
  const { win, slide, pending } = testCardHarness({ fps: 30 });
  slide.show(); slide.show(); slide.show();
  assert.equal(pending.size, 1);
  slide.hide();
  assert.equal(pending.size, 0);
  slide.destroy(); win.close();
});

test('test-card: fps is clamped to its declared 5..60', () => {
  for (const [given, want] of [[0, 5], [-3, 5], [999, 60], [30, 30]] as const) {
    const { win, slide, ctx } = testCardHarness({ fps: given });
    assert.equal(slide.fps, want, `mount fps ${given}`);
    slide.update({ fps: given }, ctx.prefs);
    assert.equal(slide.fps, want, `update fps ${given}`);
    slide.destroy(); win.close();
  }
});

// ---- clock-weather: weather row ----
const ANN_ARBOR = { name: 'Ann Arbor', lat: 42.27, lon: -83.74 };
const tick = () => new Promise((r) => setImmediate(r));

function mountWeather(opts: { location?: unknown; api: (path: string) => Promise<Response>; now?: number }) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const calls: string[] = [];
  const ctx = {
    settings: {},   // the weather location is a Setting (prefs), not per slide
    prefs: { sensorUnits: 'C', weatherUnits: 'F', clock24h: false, theme: 'instrument', location: opts.location ?? null } as Prefs,
    now: () => opts.now ?? Date.now(),
    sensors: { value: () => null, onChange: () => () => {} },
    api: (p: string) => { calls.push(p); return opts.api(p); },
    done() {}, log: { debug() {}, info() {}, warn() {}, error() {} },
    sensor: () => null,
  } as unknown as SlideContext;
  const slide = registry.get('clock-weather')!.mount(root, ctx);
  const row = () => root.querySelector('.cw-weather') as HTMLElement;
  return { win, slide, calls, row, ctx };
}
const weatherJson = (over: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ tempNow: 72, code: 2, label: 'Partly cloudy', glyph: '⛅', high: 75, low: 60, fetchedAt: Date.now(), stale: false, ...over }));

test('the weather slides have no per-slide location (it lives in Settings)', () => {
  for (const type of ['clock-weather', 'weather-detail']) assert.equal(registry.get(type)!.settings.some((x) => x.kind === 'location'), false, type);
});

test('clock-weather: a per-slide location left over from before is ignored', async () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  const calls: string[] = [];
  const ctx = {
    settings: { location: ANN_ARBOR }, prefs: { sensorUnits: 'C', weatherUnits: 'F', clock24h: false, theme: 'instrument', location: null } as Prefs,
    now: () => Date.now(), sensors: { value: () => null, onChange: () => () => {} },
    api: (p: string) => { calls.push(p); return Promise.resolve(weatherJson()); }, done() {}, log: { debug() {}, info() {}, warn() {}, error() {} }, sensor: () => null,
  } as unknown as SlideContext;
  const slide = registry.get('clock-weather')!.mount(root, ctx);
  slide.show();
  await tick();
  assert.equal(calls.length, 0);
  slide.destroy(); win.close();
});

test('clock-weather: no location hides the weather row and makes no request', async () => {
  const { win, slide, calls, row } = mountWeather({ api: async () => weatherJson() });
  slide.show();
  await tick();
  assert.equal(calls.length, 0);
  assert.equal(row().hidden, true);
  slide.destroy(); win.close();
});

test('clock-weather: renders weather from ctx.api in the weather units (not the sensor units)', async () => {
  const { win, slide, calls, row } = mountWeather({ location: ANN_ARBOR, api: async () => weatherJson() });
  slide.show();
  await tick(); await tick();
  assert.deepEqual(calls, ['/weather?lat=42.27&lon=-83.74&units=F']);
  assert.equal(row().hidden, false);
  const text = row().textContent ?? '';
  for (const part of ['72°', 'Partly cloudy', 'H 75', 'L 60']) assert.ok(text.includes(part), `${part} in "${text}"`);
  slide.destroy(); win.close();
});

test('clock-weather: api failure keeps the last value', async () => {
  let fail = false;
  const { win, slide, row } = mountWeather({ location: ANN_ARBOR, api: async () => (fail ? new Response('{}', { status: 502 }) : weatherJson()) });
  slide.show();
  await tick(); await tick();
  fail = true;
  slide.hide();
  slide.show();
  await tick(); await tick();
  assert.ok((row().textContent ?? '').includes('72°'));
  slide.destroy(); win.close();
});

test('clock-weather: a stale value shows its age', async () => {
  const twoHoursAgo = Date.now() - 2 * 3_600_000;
  const { win, slide, row } = mountWeather({ location: ANN_ARBOR, api: async () => weatherJson({ stale: true, fetchedAt: twoHoursAgo }) });
  slide.show();
  await tick(); await tick();
  assert.ok((row().textContent ?? '').includes('2h ago'), row().textContent ?? '');
  slide.destroy(); win.close();
});

// ---- system-stats ----
function mountStats(values: Partial<Record<string, { value: string; units: string }>>, prefs: Prefs = { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument' }) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const listeners = new Set<() => void>();
  let unsubscribed = 0;
  const ctx = {
    settings: {}, prefs, now: () => 0,
    sensors: { value: () => null, onChange: (cb: () => void) => { listeners.add(cb); return () => { unsubscribed++; listeners.delete(cb); }; } },
    sensor: (role: string) => (values[role] ? { ...values[role]!, name: role } : null),
    api: async () => new Response('{}'), done() {}, log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const slide = registry.get('system-stats')!.mount(root, ctx);
  const text = (role: string) => (root.querySelector(`[data-role="${role}"] .ss-value`) as HTMLElement | null)?.textContent ?? null;
  return { win, root, slide, text, listeners, values, unsubscribed: () => unsubscribed };
}

const FULL = {
  cpuTemp: { value: '52.38', units: '°C' }, cpuLoad: { value: '6.06', units: '%' },
  gpuTemp: { value: '41.26', units: '°C' }, gpuLoad: { value: '5.00', units: '%' },
  coolant: { value: '27.90', units: '°C' }, pump: { value: '2066.00', units: 'RPM' },
};

test('system-stats renders all six roles', () => {
  const { win, slide, text } = mountStats(FULL);
  slide.show();
  assert.deepEqual(['cpuTemp', 'cpuLoad', 'gpuTemp', 'gpuLoad', 'coolant', 'pump'].map(text), ['52°', '6%', '41°', '5%', '28°', '2,066']);
  assert.equal(slide.fps, 5);
  slide.destroy(); win.close();
});

test('system-stats: unmapped role shows —', () => {
  const { win, slide, text } = mountStats({ cpuTemp: FULL.cpuTemp });
  slide.show();
  assert.equal(text('cpuTemp'), '52°');
  assert.equal(text('pump'), '—');
  assert.equal(text('gpuLoad'), '—');
  slide.destroy(); win.close();
});

test('system-stats follows the sensor units preference, not the weather one', () => {
  const { win, slide, text } = mountStats(FULL, { sensorUnits: 'F', weatherUnits: 'C', clock24h: false, theme: 'instrument' });
  slide.show();
  assert.equal(text('coolant'), '82°');
  assert.equal(text('cpuLoad'), '6%');
  slide.destroy(); win.close();
});

test('system-stats updates on sensor change and stops listening when hidden', () => {
  const h = mountStats({ ...FULL });
  h.slide.show();
  h.values.coolant = { value: '30.4', units: '°C' };
  for (const cb of h.listeners) cb();
  assert.equal(h.text('coolant'), '30°');
  h.slide.hide();
  assert.equal(h.listeners.size, 0);
  assert.ok(h.unsubscribed() >= 1);
  h.slide.show();
  assert.equal(h.listeners.size, 1);
  h.slide.destroy(); h.win.close();
});

test('clock-weather: a late response for the previous location is ignored', async () => {
  const pending: ((r: Response) => void)[] = [];
  const { win, slide, row } = mountWeather({ location: ANN_ARBOR, api: () => new Promise<Response>((res) => pending.push(res)) });
  slide.show();
  await tick();
  slide.update({}, { sensorUnits: 'C', weatherUnits: 'F', clock24h: false, theme: 'instrument', location: { name: 'Detroit', lat: 42.33, lon: -83.05 } });
  await tick();
  pending[1]!(weatherJson({ tempNow: 40, label: 'Detroit weather' }));
  await tick(); await tick();
  pending[0]!(weatherJson({ tempNow: 99, label: 'Ann Arbor weather' }));
  await tick(); await tick();
  assert.ok((row().textContent ?? '').includes('Detroit weather'), row().textContent ?? '');
  slide.destroy(); win.close();
});

// ---- system-stats: load gauges ----
const fill = (root: HTMLElement, role: string) => root.querySelector(`.ss-fill[data-for="${role}"]`)!;
const roleBox = (root: HTMLElement, role: string) => root.querySelector(`[data-role="${role}"]`)!;

test('system-stats: loadDash maps 0–100 % onto the 270° arc (75 of 100 units), rounded and clamped', () => {
  assert.equal(loadDash('0'), '0 100');
  assert.equal(loadDash('6.06'), '4.5 100');
  assert.equal(loadDash('50'), '37.5 100');
  assert.equal(loadDash('100'), '75 100');
  assert.equal(loadDash('130'), '75 100');
  assert.equal(loadDash('-3'), '0 100');
  assert.equal(loadDash(null), null);
  assert.equal(loadDash(''), null);
  assert.equal(loadDash('n/a'), null);
});

test('system-stats: each ring fill reflects its load and follows sensor changes', () => {
  const h = mountStats({ ...FULL });
  h.slide.show();
  const { root } = h;
  assert.equal(fill(root, 'cpuLoad').getAttribute('stroke-dasharray'), '4.5 100');
  assert.equal(fill(root, 'gpuLoad').getAttribute('stroke-dasharray'), '3.75 100');
  assert.equal(fill(root, 'cpuLoad').hasAttribute('data-empty'), false);
  h.values.cpuLoad = { value: '100', units: '%' };
  for (const cb of h.listeners) cb();
  assert.equal(fill(root, 'cpuLoad').getAttribute('stroke-dasharray'), '75 100');
  assert.equal(h.text('cpuLoad'), '100%');
  h.slide.destroy(); h.win.close();
});

test('system-stats: an unmapped load hides its ring fill and dims the dash', () => {
  const h = mountStats({ cpuTemp: FULL.cpuTemp, cpuLoad: FULL.cpuLoad });
  h.slide.show();
  const { root } = h;
  assert.equal(fill(root, 'gpuLoad').hasAttribute('data-empty'), true);
  assert.equal(fill(root, 'cpuLoad').hasAttribute('data-empty'), false);
  assert.equal(roleBox(root, 'gpuLoad').hasAttribute('data-missing'), true);
  assert.equal(roleBox(root, 'pump').hasAttribute('data-missing'), true);
  assert.equal(roleBox(root, 'cpuTemp').hasAttribute('data-missing'), false);
  h.slide.destroy(); h.win.close();
});

test('system-stats: a long temperature (°F) is marked so it can shrink to fit the ring', () => {
  const h = mountStats({ ...FULL, cpuTemp: { value: '95', units: '°C' }, gpuTemp: { value: '10', units: '°C' } }, { sensorUnits: 'F', weatherUnits: 'F', clock24h: true, theme: 'instrument' });
  h.slide.show();
  const { root } = h;
  assert.equal(h.text('cpuTemp'), '203°');
  assert.equal(roleBox(root, 'cpuTemp').hasAttribute('data-long'), true);
  assert.equal(roleBox(root, 'gpuTemp').hasAttribute('data-long'), false);
  h.slide.destroy(); h.win.close();
});

// ---- clock-weather: icon, minus sign, day scale ----
test('clock-weather: iconFor maps WMO codes to icons', () => {
  const cases: [number | undefined, string | null][] = [
    [0, 'clear'], [1, 'partly'], [2, 'partly'], [3, 'cloudy'], [45, 'fog'], [55, 'drizzle'], [63, 'rain'],
    [81, 'rain'], [73, 'snow'], [86, 'snow'], [95, 'storm'], [99, 'storm'], [42, null], [undefined, null],
  ];
  for (const [code, want] of cases) assert.equal(iconFor(code), want, `code ${code}`);
});

test('clock-weather: the weather column draws the icon for the condition code', async () => {
  const { win, slide, row } = mountWeather({ location: ANN_ARBOR, api: async () => weatherJson({ code: 3, label: 'Overcast' }) });
  slide.show();
  await tick(); await tick();
  assert.equal(row().querySelector('svg.cw-icon')?.getAttribute('data-icon'), 'cloudy');
  slide.destroy(); win.close();
});

test('clock-weather: no icon for an unknown code (the label still shows)', async () => {
  const { win, slide, row } = mountWeather({ location: ANN_ARBOR, api: async () => weatherJson({ code: 42, label: 'Unknown' }) });
  slide.show();
  await tick(); await tick();
  assert.equal(row().querySelector('svg.cw-icon'), null);
  assert.ok((row().textContent ?? '').includes('Unknown'));
  slide.destroy(); win.close();
});

test('clock-weather: below-zero readings use a real minus sign', async () => {
  const { win, slide, row } = mountWeather({ location: ANN_ARBOR, api: async () => weatherJson({ tempNow: -4, high: 12, low: -9 }) });
  slide.show();
  await tick(); await tick();
  const text = row().textContent ?? '';
  for (const part of ['−4°', 'H 12°', 'L −9°']) assert.ok(text.includes(part), `${part} in "${text}"`);
  slide.destroy(); win.close();
});

test('clock-weather: dayPosition places a time of day along the scale', () => {
  assert.equal(dayPosition(new Date(2026, 10, 26, 0, 0), 1440), 0);
  assert.equal(dayPosition(new Date(2026, 10, 26, 12, 0), 1440), 720);
  assert.equal(dayPosition(new Date(2026, 10, 26, 15, 42), 1440), 942);
  assert.equal(dayPosition(new Date(2026, 10, 26, 23, 59), 1440), 1439);
});

test('clock-weather: the day scale marks now and labels hours in the clock format', () => {
  const at = new Date(2026, 10, 25, 12, 0);
  const { root, slide, win } = mountClock({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' }, at);
  const x = dayPosition(at).toFixed(1);
  assert.equal(root.querySelector('.cw-now')!.getAttribute('x1'), x);
  assert.equal(root.querySelector('.cw-elapsed')!.getAttribute('x2'), x);
  const labels = () => [...root.querySelectorAll('.cw-day-labels span')].map((s) => s.textContent);
  assert.deepEqual(labels(), ['00', '06', '12', '18', '24']);
  slide.update({}, { sensorUnits: 'C', weatherUnits: 'F', clock24h: false, theme: 'instrument' });
  assert.deepEqual(labels(), ['12a', '6a', '12p', '6p', '12a']);
  slide.hide(); slide.destroy(); win.close();
});

// ---- themes: Signal look for system-stats ----
test('system-stats: loadCells lights round(load/100*n) of n cells, clamped; none without a number', () => {
  assert.equal(loadCells('0'), 0);
  assert.equal(loadCells('6.06'), 1);
  assert.equal(loadCells('50'), 10);
  assert.equal(loadCells('100'), 20);
  assert.equal(loadCells('150'), 20);
  assert.equal(loadCells('-5'), 0);
  assert.equal(loadCells(null), 0);
  assert.equal(loadCells('n/a'), 0);
  assert.equal(loadCells('50', 10), 5);
});

test('system-stats: each gauge has a 20-cell load bar and corner brackets; lit cells follow the load', () => {
  const h = mountStats({ ...FULL });
  h.slide.show();
  const bar = (role: string) => h.root.querySelector(`.ss-bar[data-for="${role}"]`) as HTMLElement;
  const lit = (role: string) => bar(role).querySelectorAll('.ss-cell[data-on]').length;
  assert.equal(bar('cpuLoad').querySelectorAll('.ss-cell').length, 20);
  assert.equal(bar('gpuLoad').querySelectorAll('.ss-cell').length, 20);
  assert.equal(lit('gpuLoad'), loadCells('5.00'));
  h.values.gpuLoad = { value: '50', units: '%' };
  for (const cb of h.listeners) cb();
  assert.equal(lit('gpuLoad'), 10);
  h.values.gpuLoad = { value: '10', units: '%' };
  for (const cb of h.listeners) cb();
  assert.equal(lit('gpuLoad'), 2);   // cells turn back off, not only on
  for (const g of h.root.querySelectorAll('.ss-gauge')) assert.equal(g.querySelectorAll('.ss-bracket').length, 4);
  h.slide.destroy(); h.win.close();
});

test('system-stats: an unmapped load leaves every cell off', () => {
  const h = mountStats({ cpuTemp: FULL.cpuTemp });
  h.slide.show();
  assert.equal(h.root.querySelectorAll('.ss-bar[data-for="cpuLoad"] .ss-cell[data-on]').length, 0);
  h.slide.destroy(); h.win.close();
});

// ---- themes: Signal look for clock-weather ----
test('clock-weather: rangeCell places now between today\'s low and high, clamped', () => {
  assert.equal(rangeCell(33, 33, 45), 0);
  assert.equal(rangeCell(45, 33, 45), 9);
  assert.equal(rangeCell(39, 33, 45), 5);
  assert.equal(rangeCell(50, 33, 45), 9);
  assert.equal(rangeCell(20, 33, 45), 0);
  assert.equal(rangeCell(40, 40, 40), 0);   // no spread
  assert.equal(rangeCell(40, 45, 33), 0);   // nonsense range
  assert.equal(rangeCell(39, 33, 45, 4), 2);
});

test('clock-weather: Signal header names the location; the range bar lights one cell', async () => {
  const { win, slide, row } = mountWeather({ location: ANN_ARBOR, api: async () => weatherJson({ tempNow: 39, high: 45, low: 33 }) });
  slide.show();
  await tick(); await tick();
  const root = row().parentElement!.parentElement!;
  assert.equal(root.querySelector('.cw-place')!.textContent, 'Ann Arbor');
  assert.equal(root.querySelectorAll('.cw-bracket').length, 4);
  const cells = [...row().querySelectorAll('.cw-cell')];
  assert.equal(cells.length, 10);
  assert.deepEqual(cells.map((c, i) => c.hasAttribute('data-on') ? i : -1).filter((i) => i >= 0), [5]);
  slide.destroy(); win.close();
});

test('clock-weather: the location name is escaped; no location leaves the header place empty', async () => {
  const a = mountWeather({ location: { ...ANN_ARBOR, name: '<b>Ann</b>' }, api: async () => weatherJson() });
  a.slide.show();
  await tick(); await tick();
  const place = a.row().parentElement!.parentElement!.querySelector('.cw-place')!;
  assert.equal(place.textContent, '<b>Ann</b>');
  assert.equal(place.querySelector('b'), null);
  a.slide.destroy(); a.win.close();
  const b = mountWeather({ api: async () => weatherJson() });
  b.slide.show();
  await tick();
  assert.equal(b.row().parentElement!.parentElement!.querySelector('.cw-place')!.textContent, '');
  b.slide.destroy(); b.win.close();
});

test('clock-weather: changing the location updates the header place', async () => {
  const { win, slide, row } = mountWeather({ location: ANN_ARBOR, api: async () => weatherJson() });
  slide.show();
  await tick();
  slide.update({}, { sensorUnits: 'C', weatherUnits: 'F', clock24h: false, theme: 'signal', location: { name: 'Detroit', lat: 42.33, lon: -83.05 } });
  assert.equal(row().parentElement!.parentElement!.querySelector('.cw-place')!.textContent, 'Detroit');
  slide.destroy(); win.close();
});

test('every slide type has a one-line description for the Add-slide menu', () => {
  for (const m of registry.values()) {
    assert.equal(typeof (m as SlideModule).description, 'string', m.type);
    assert.ok((m as SlideModule).description.length > 10 && (m as SlideModule).description.length < 90, m.type);
  }
});

test('video: the overlay temperature setting only applies while the overlay is on', () => {
  const role = registry.get('video')!.settings.find((f) => f.key === 'overlayRole')!;
  assert.equal(role.when, 'overlay');
});
