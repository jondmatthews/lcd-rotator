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
  } as SlideContext;
  const slide = registry.get('clock-weather')!.mount(root, ctx);
  slide.show();
  return { root, slide, win };
}

test('clock-weather renders a time', () => {
  const { root, slide, win } = mountClock({ units: 'C', clock24h: false }, new Date(2026, 10, 25, 15, 5));
  assert.match(root.textContent ?? '', /\d{1,2}:\d{2}/);
  assert.match(root.textContent ?? '', /3:05/);
  assert.equal(slide.fps, 5);
  slide.hide(); slide.destroy(); win.close();
});

test('clock-weather honors clock24h', () => {
  const { root, slide, win } = mountClock({ units: 'C', clock24h: true }, new Date(2026, 10, 25, 15, 5));
  assert.match(root.textContent ?? '', /15:05/);
  slide.hide(); slide.destroy(); win.close();
});

test('clock-weather update() switches format without remount', () => {
  const { root, slide, win } = mountClock({ units: 'C', clock24h: false }, new Date(2026, 10, 25, 15, 5));
  slide.update({}, { units: 'C', clock24h: true });
  assert.match(root.textContent ?? '', /15:05/);
  slide.hide(); slide.destroy(); win.close();
});

test('test-card fps follows its setting', () => {
  const mod = registry.get('test-card')!;
  assert.deepEqual(mod.settings.find((s) => s.key === 'fps')?.default, 30);
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  const ctx = { settings: { fps: 45 }, prefs: { units: 'C', clock24h: false }, now: () => 0 } as unknown as SlideContext;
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
  const ctx = { settings, prefs: { units: 'C', clock24h: false }, now: () => 0 } as unknown as SlideContext;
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
