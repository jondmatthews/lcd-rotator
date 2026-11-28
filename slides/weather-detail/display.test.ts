import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

const DETAIL = {
  now: { temp: 51, feels: 48, code: 2, label: 'Partly cloudy', humidity: 61, wind: 8 },
  hours: Array.from({ length: 12 }, (_, i) => ({ time: `${String(9 + i).padStart(2, '0')}:00`, temp: 49 + i, code: 1, rain: i * 5 })),
  day: { high: 58, low: 40, uv: 3, sunrise: '07:02', sunset: '17:31' },
  aqi: { value: 42, label: 'Good' },
};
async function mount(where: { location?: unknown }, more: Record<string, unknown> = { weatherUnits: 'F', clock24h: false }) {
  const settings = {};   // the place is a Setting (prefs.location), not per slide
  const prefs = { ...more, location: where.location ?? null };
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const asked: string[] = [];
  const ctx = {
    settings, prefs, now: () => 0, thumb: false,
    api: async (p: string) => { asked.push(p); return Response.json(DETAIL); },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  for (let i = 0; i < 30 && !/Partly cloudy/.test(root.textContent ?? ''); i++) await new Promise((r) => setTimeout(r, 10));
  return { root, m, win, asked };
}

test('asks for the Settings place in the weather units and shows now, the hours and the day', async () => {
  const { root, m, win, asked } = await mount({ location: { name: 'Austin, Texas', lat: 30.27, lon: -97.74 } });
  assert.deepEqual(asked, ['/detail?lat=30.27&lon=-97.74&units=F']);
  assert.match(root.querySelector('.wd-temp')!.textContent!, /51°/);
  assert.match(root.textContent!, /Feels 48°/);
  assert.equal(root.querySelectorAll('.wd-hour').length, 12);
  assert.match(root.querySelector('.wd-hour')!.textContent!, /9 AM/);
  assert.match(root.textContent!, /Air quality.*42.*Good/s);
  assert.match(root.textContent!, /7:02 AM/);
  assert.match(root.textContent!, /Austin, Texas/);
  m.destroy();
  await win.happyDOM.close();
});

test('24-hour clock shows hours as 09:00', async () => {
  const { root, m, win } = await mount({ location: { name: 'Austin', lat: 1, lon: 2 } }, { weatherUnits: 'C', clock24h: true });
  assert.match(root.querySelector('.wd-hour')!.textContent!, /09:00/);
  m.destroy();
  await win.happyDOM.close();
});

test('no place yet: says where to pick one and asks for nothing', async () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  const asked: string[] = [];
  const m = slide.mount(root, { settings: {}, prefs: { weatherUnits: 'C', location: null }, now: () => 0, api: async (p: string) => { asked.push(p); return Response.json({}); }, log: { warn() {} } } as unknown as SlideContext);
  m.show();
  await new Promise((r) => setTimeout(r, 30));
  assert.match(root.textContent!, /Set a weather location in Settings/);
  assert.deepEqual(asked, []);
  m.destroy();
  await win.happyDOM.close();
});
