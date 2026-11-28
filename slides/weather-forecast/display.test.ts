import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide, { rangeBar } from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

const DAYS = {
  days: [
    { date: '2026-11-28', code: 0, high: 72, low: 49, rain: 0 },
    { date: '2026-11-29', code: 2, high: 68, low: 50, rain: 10 },
    { date: '2026-11-30', code: 61, high: 56, low: 45, rain: 80 },
    { date: '2026-12-01', code: 95, high: 60, low: 41, rain: 65 },
    { date: '2026-12-02', code: 3, high: 64, low: 46, rain: 5 },
  ],
};
async function mount(location: unknown, units = 'F') {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const asked: string[] = [];
  const ctx = {
    settings: {}, prefs: { weatherUnits: units, clock24h: false, location }, now: () => 0, thumb: false,
    api: async (p: string) => { asked.push(p); return Response.json(DAYS); },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  for (let i = 0; i < 30 && !root.querySelector('.wf-day'); i++) await new Promise((r) => setTimeout(r, 10));
  return { root, m, win, asked };
}

test('rangeBar places a day inside the week\'s span', () => {
  assert.deepEqual(rangeBar(41, 72, 41, 72), { left: 0, width: 100 });
  const b = rangeBar(45, 56, 41, 72);
  assert.equal(Math.round(b.left), 13);
  assert.equal(Math.round(b.width), 35);
  assert.deepEqual(rangeBar(50, 50, 50, 50), { left: 0, width: 100 });   // a flat week doesn't divide by zero
});

test('five days for the Settings place: Today, then weekdays, highs, lows and rain', async () => {
  const { root, m, win, asked } = await mount({ name: 'Austin, Texas', lat: 30.27, lon: -97.74 });
  try {
    assert.deepEqual(asked, ['/daily?lat=30.27&lon=-97.74&units=F']);
    const days = [...root.querySelectorAll('.wf-day')];
    assert.equal(days.length, 5);
    assert.deepEqual(days.map((d) => d.querySelector('.wf-name')!.textContent), ['Today', 'Sun', 'Mon', 'Tue', 'Wed']);
    assert.match(days[2]!.textContent!, /56°/);
    assert.match(days[2]!.textContent!, /45°/);
    assert.match(days[2]!.querySelector('.wf-rain')!.textContent!, /80%/);
    assert.equal(days[0]!.querySelector('.wf-rain')!.textContent, '', 'under 10 % is left out');
    assert.match(root.textContent!, /Austin, Texas/);
  } finally { m.destroy(); await win.happyDOM.close(); }
});

test('no location: points to Settings and asks for nothing', async () => {
  const { root, m, win, asked } = await mount(null);
  try {
    assert.match(root.textContent!, /Set a weather location in Settings/);
    assert.deepEqual(asked, []);
  } finally { m.destroy(); await win.happyDOM.close(); }
});
