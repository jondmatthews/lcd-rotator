import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Window } from 'happy-dom';
import { registry } from '../display/slides.generated.ts';
import type { SlideContext, SlideModule } from '../display/slide-api.ts';
import type { Prefs } from '../shared/protocol.ts';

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
  } as SlideContext;
  const slide = registry.get('clock-weather')!.mount(root, ctx);
  slide.show();
  return { root, slide, win };
}

test('clock-weather renders a time', () => {
  const { root, slide, win } = mountClock({ sensorUnits: 'C', weatherUnits: 'C', clock24h: false }, new Date(2026, 10, 25, 15, 5));
  assert.match(root.textContent ?? '', /\d{1,2}:\d{2}/);
  assert.match(root.textContent ?? '', /3:05/);
  assert.equal(slide.fps, 5);
  slide.hide(); slide.destroy(); win.close();
});

test('clock-weather honors clock24h', () => {
  const { root, slide, win } = mountClock({ sensorUnits: 'C', weatherUnits: 'C', clock24h: true }, new Date(2026, 10, 25, 15, 5));
  assert.match(root.textContent ?? '', /15:05/);
  slide.hide(); slide.destroy(); win.close();
});

test('clock-weather update() switches format without remount', () => {
  const { root, slide, win } = mountClock({ sensorUnits: 'C', weatherUnits: 'C', clock24h: false }, new Date(2026, 10, 25, 15, 5));
  slide.update({}, { sensorUnits: 'C', weatherUnits: 'C', clock24h: true });
  assert.match(root.textContent ?? '', /15:05/);
  slide.hide(); slide.destroy(); win.close();
});

test('test-card fps follows its setting', () => {
  const mod = registry.get('test-card')!;
  assert.deepEqual(mod.settings.find((s) => s.key === 'fps')?.default, 30);
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  const ctx = { settings: { fps: 45 }, prefs: { sensorUnits: 'C', weatherUnits: 'C', clock24h: false }, now: () => 0 } as unknown as SlideContext;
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
  const ctx = { settings, prefs: { sensorUnits: 'C', weatherUnits: 'C', clock24h: false }, now: () => 0 } as unknown as SlideContext;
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
    settings: opts.location === undefined ? {} : { location: opts.location },
    prefs: { sensorUnits: 'C', weatherUnits: 'F', clock24h: false } as Prefs,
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

test('clock-weather: location is a declared setting', () => {
  const f = registry.get('clock-weather')!.settings.find((x) => x.key === 'location');
  assert.equal(f?.kind, 'location');
  assert.equal(f?.default, null);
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
function mountStats(values: Partial<Record<string, { value: string; units: string }>>, prefs: Prefs = { sensorUnits: 'C', weatherUnits: 'C', clock24h: false }) {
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
  return { win, slide, text, listeners, values, unsubscribed: () => unsubscribed };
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
  const { win, slide, text } = mountStats(FULL, { sensorUnits: 'F', weatherUnits: 'C', clock24h: false });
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
  slide.update({ location: { name: 'Detroit', lat: 42.33, lon: -83.05 } }, { sensorUnits: 'C', weatherUnits: 'F', clock24h: false });
  await tick();
  pending[1]!(weatherJson({ tempNow: 40, label: 'Detroit weather' }));
  await tick(); await tick();
  pending[0]!(weatherJson({ tempNow: 99, label: 'Ann Arbor weather' }));
  await tick(); await tick();
  assert.ok((row().textContent ?? '').includes('Detroit weather'), row().textContent ?? '');
  slide.destroy(); win.close();
});
