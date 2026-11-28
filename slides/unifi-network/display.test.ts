import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import slide, { uptimeText } from './display.ts';
import type { SlideContext } from '../../display/slide-api.ts';

test('uptimeText: days and hours, or hours and minutes', () => {
  assert.equal(uptimeText(90061), '1 d 1 h');
  assert.equal(uptimeText(3 * 3600 + 120), '3 h 2 min');
  assert.equal(uptimeText(null), '—');
});

async function mount(status: unknown) {
  const win = new Window();
  const root = win.document.createElement('section') as unknown as HTMLElement;
  win.document.body.appendChild(root as any);
  const ctx = { slideId: 'unifi-network-1', settings: {}, prefs: {}, now: () => 0, thumb: false,
    api: async () => Response.json(status), log: { debug() {}, info() {}, warn() {}, error() {} } } as unknown as SlideContext;
  const m = slide.mount(root, ctx);
  m.show();
  for (let i = 0; i < 30 && !root.querySelector('.un-down, .un-error:not([hidden])'); i++) await new Promise((r) => setTimeout(r, 10));
  return { root, m, win };
}

test('WAN rates, the graph, clients, devices and the gateway', async () => {
  const { root, m, win } = await mount({ ok: true, error: null, wan: { down: 150_000_000, up: 20_000_000 },
    history: [[1, 100_000_000, 10_000_000], [2, 150_000_000, 20_000_000]], clients: 31, devices: { online: 2, total: 3 },
    gateway: { name: 'Dream Machine', model: 'UDM Pro', uptimeSec: 90061, cpu: 12, mem: 55 } });
  try {
    assert.match(root.querySelector('.un-down')!.textContent!, /150 Mbps/);
    assert.match(root.querySelector('.un-up')!.textContent!, /↑20 Mbps/);
    assert.ok(root.querySelector('path.un-line-down')!.getAttribute('d')!.startsWith('M'));
    assert.match(root.textContent!, /Clients\s*31/);
    assert.match(root.textContent!, /Devices online\s*2 of 3/);
    assert.match(root.textContent!, /Dream Machine.*1 d 1 h/s);
  } finally { m.destroy(); await win.happyDOM.close(); }
});

test('a UniFi problem is shown in words', async () => {
  const { root, m, win } = await mount({ ok: false, error: 'Add a UniFi Network key in Settings' });
  try { assert.match(root.textContent!, /Add a UniFi Network key in Settings/); }
  finally { m.destroy(); await win.happyDOM.close(); }
});

test('no WAN numbers yet: the tiles still show, with the reason where the rates go', async () => {
  const { root, m, win } = await mount({ ok: true, error: "couldn't find the gateway among 2 devices", wan: null, history: [], clients: 31,
    devices: { online: 1, total: 2 }, gateway: null });
  try {
    assert.match(root.textContent!, /couldn't find the gateway among 2 devices/);
    assert.match(root.textContent!, /Clients\s*31/);
  } finally { m.destroy(); await win.happyDOM.close(); }
});

test('unknown rates show a dash', async () => {
  const { root, m, win } = await mount({ ok: true, error: null, wan: { down: null, up: null }, history: [], clients: 3, devices: { online: 1, total: 1 }, gateway: null });
  try { assert.match(root.querySelector('.un-down')!.textContent!, /—/); }
  finally { m.destroy(); await win.happyDOM.close(); }
});
