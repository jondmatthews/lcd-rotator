import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide, { linePath, rolesFor } from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

test('linePath: time across, value up; a flat line sits in the middle', () => {
  assert.equal(linePath([[0, 0], [50, 5], [100, 10]], 0, 100, 200, 100, 0, 10), 'M0.0,100.0L100.0,50.0L200.0,0.0');
  assert.equal(linePath([[0, 5], [100, 5]], 0, 100, 200, 100, 5, 5), 'M0.0,50.0L200.0,50.0');
  assert.equal(linePath([], 0, 100, 200, 100, 0, 1), '');
});

test('rolesFor: temperatures, loads, or both', () => {
  assert.deepEqual(rolesFor('temps'), ['cpuTemp', 'gpuTemp', 'coolant']);
  assert.deepEqual(rolesFor('loads'), ['cpuLoad', 'gpuLoad']);
  assert.deepEqual(rolesFor('both'), ['cpuTemp', 'gpuTemp', 'coolant', 'cpuLoad', 'gpuLoad']);
});

test('draws a panel per role with data: label, the value now in the sensor units, and the window\'s range', async () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const asked: string[] = [];
  const series = { cpuTemp: [[1, 40], [2, 50]], coolant: [[1, 30], [2, 31]] };
  const ctx = {
    settings: { window: 30, show: 'temps' }, prefs: { sensorUnits: 'F' }, now: () => 2, thumb: false,
    api: async (p: string) => { asked.push(p); return Response.json({ now: 2, minutes: 30, series }); },
    sensor: (r: string) => ({ value: r === 'cpuTemp' ? '50' : '31', units: '°C', name: r }),
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  for (let i = 0; i < 30 && root.querySelectorAll('.sh-panel').length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(asked, ['/history?window=30']);
  const panels = [...root.querySelectorAll('.sh-panel')].map((p) => p.textContent!.replace(/\s+/g, ' ').trim());
  assert.equal(panels.length, 2);
  assert.match(panels[0]!, /CPU temp.*122°.*104°–122°/);
  assert.match(panels[1]!, /Coolant.*88°/);
  assert.ok(root.querySelector('.sh-panel path.sh-line')!.getAttribute('d')!.startsWith('M'));
  m.destroy();
  await win.happyDOM.close();
});
