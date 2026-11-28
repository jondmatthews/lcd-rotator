import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide, { coolingRows, labelFor } from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';
import type { SensorInfo } from '../../shared/protocol.ts';

const s = (id: string, device: string, name: string, value: string, kind = 'default', type = 'fan', units = 'RPM'): SensorInfo => ({ id, device, name, type, kind, units, value });
const LIST: SensorInfo[] = [
  s('mb1', 'Gigabyte Technology Co., Ltd. X870E AORUS PRO', 'Fan #1', '2045.45'),
  s('g1', 'NVIDIA GeForce RTX 4070 Ti SUPER', 'Fan #1', '0.00'),
  s('p1', 'iCUE LINK System Hub', 'iCUE LINK TITAN II: Pump', '2068.00', 'default', 'pump'),
  s('lx1', 'iCUE LINK System Hub', 'iCUE LINK LX RGB #1: Fan', '1159.00'),
  s('vrm', 'iCUE LINK System Hub', '5 inch LCD Screen Module: VRM Fan', '2085.00'),
  s('t1', 'VENGEANCE RGB DDR5', 'Temp #1', '41', 'default', 'temperature', '°C'),
];

test('labelFor: short names people recognise', () => {
  assert.equal(labelFor(LIST[0]!), 'X870E AORUS PRO Fan #1');
  assert.equal(labelFor(LIST[1]!), 'RTX 4070 Ti SUPER Fan #1');
  assert.equal(labelFor(LIST[2]!), 'TITAN II pump');
  assert.equal(labelFor(LIST[3]!), 'LX RGB #1');
  assert.equal(labelFor(LIST[4]!), 'LCD Screen Module VRM fan');
});

test('coolingRows: every RPM sensor not hidden, pumps first; a stopped fan says so', () => {
  const rows = coolingRows(LIST, ['vrm']);
  assert.deepEqual(rows.map((r) => r.id), ['p1', 'mb1', 'g1', 'lx1']);
  assert.equal(rows.find((r) => r.id === 'g1')!.text, 'Stopped');
  assert.equal(rows.find((r) => r.id === 'p1')!.text, '2,068');
  assert.ok(rows.find((r) => r.id === 'p1')!.fill > 0.4 && rows.find((r) => r.id === 'p1')!.fill <= 1);
});

test('draws the coolant temperature and a row per fan and pump', () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const ctx = {
    settings: { hide: [] }, prefs: { sensorUnits: 'C' }, now: () => 0, thumb: false,
    sensorList: () => LIST, sensor: (r: string) => (r === 'coolant' ? { value: '28.4', units: '°C', name: 'Coolant Temp' } : null),
    sensors: { value: () => null, onChange: () => () => {} },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  assert.match(root.querySelector('.co-coolant')!.textContent!, /28°/);
  assert.equal(root.querySelectorAll('.co-row').length, 5);
  m.destroy();
  void win.happyDOM.close();
});

test('no coolant reading: a dim dash, not a bright bar', () => {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  const ctx = { settings: {}, prefs: { sensorUnits: 'C' }, now: () => 0, sensorList: () => [], sensor: () => null,
    sensors: { value: () => null, onChange: () => () => {} }, log: { warn() {} } } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  assert.equal(root.querySelector('.co-coolant')!.hasAttribute('data-missing'), true);
  m.destroy();
  void win.happyDOM.close();
});
