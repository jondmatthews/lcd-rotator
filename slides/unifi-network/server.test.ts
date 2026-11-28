import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNetworkServer, formatRate, pickGateway } from './server.ts';
import { UnifiError, type Unifi } from '../../server/unifi.ts';
import type { SlidePartContext } from '../../server/slide-servers.ts';

const DEVICES = [
  { id: 'sw1', name: 'Office switch', model: 'USW Lite 8', state: 'ONLINE', features: ['switching'] },
  { id: 'gw1', name: 'Dream Machine', model: 'UDM Pro', state: 'ONLINE', features: ['switching', 'gateway'] },
  { id: 'ap1', name: 'Hall AP', model: 'U7 Pro', state: 'OFFLINE', features: ['accessPoint'] },
];
function setup(o: { fail?: UnifiError } = {}) {
  let now = 1_000_000;
  let rx = 100_000_000;
  const calls: string[] = [];
  const unifi: Unifi = {
    async json(_app, p) {
      calls.push(p);
      if (o.fail) throw o.fail;
      if (p === '/sites') return { data: [{ id: 's1' }] };
      if (p.startsWith('/sites/s1/devices?')) return { data: DEVICES, totalCount: 3 };
      if (p === '/sites/s1/devices/gw1/statistics/latest') return { uptimeSec: 90061, cpuUtilizationPct: 12.4, memoryUtilizationPct: 55, uplink: { txRateBps: 20_000_000, rxRateBps: rx } };
      if (p.startsWith('/sites/s1/clients')) return { data: [], totalCount: 31 };
      return {};
    },
    async bytes() { throw new Error('unused'); },
  };
  const part = createNetworkServer();
  part.init!({ now: () => now, unifi, log() {} } as unknown as SlidePartContext);
  const p = part as unknown as { sample(): Promise<void> };
  const get = () => part.handle({ method: 'GET', path: '/status', query: new URLSearchParams(), body: undefined });
  return { part, get, calls, sample: async (nextRx?: number) => { if (nextRx !== undefined) rx = nextRx; now += 5000; await p.sample(); } };
}

test('formatRate: bits per second in kbps, Mbps or Gbps', () => {
  assert.equal(formatRate(800_000), '800 kbps');
  assert.equal(formatRate(245_300_000), '245 Mbps');
  assert.equal(formatRate(9_400_000), '9.4 Mbps');
  assert.equal(formatRate(1_230_000_000), '1.23 Gbps');
  assert.equal(formatRate(0), '0 kbps');
});

test('pickGateway: the device with the gateway feature, else a gateway model', () => {
  assert.equal(pickGateway(DEVICES)!.id, 'gw1');
  assert.equal(pickGateway([{ id: 'x', model: 'UCG Ultra' }, { id: 'y', model: 'USW' }])!.id, 'x');
  assert.equal(pickGateway([]), null);
});

test('status: WAN down/up now and over time, clients, devices online, the gateway', async () => {
  const s = setup();
  await s.sample();
  await s.sample(150_000_000);
  const b = (await s.get()).body as Record<string, any>;
  assert.equal(b.ok, true);
  assert.deepEqual(b.wan, { down: 150_000_000, up: 20_000_000 });
  assert.deepEqual(b.history.map((h: number[]) => h[1]), [100_000_000, 150_000_000]);
  assert.equal(b.clients, 31);
  assert.deepEqual(b.devices, { online: 2, total: 3 });
  assert.deepEqual(b.gateway, { name: 'Dream Machine', model: 'UDM Pro', uptimeSec: 90061, cpu: 12, mem: 55 });
  s.part.close!();
});

test('the device list and client count are not fetched every 5 seconds', async () => {
  const s = setup();
  for (let i = 0; i < 6; i++) await s.sample();
  assert.equal(s.calls.filter((c) => c.startsWith('/sites/s1/devices?')).length, 1);
  assert.equal(s.calls.filter((c) => c.startsWith('/sites/s1/clients')).length, 1);
  assert.equal(s.calls.filter((c) => c.endsWith('/statistics/latest')).length, 6);
  s.part.close!();
});

test('a UniFi problem is reported in words', async () => {
  const s = setup({ fail: new UnifiError('Add a UniFi Network key in Settings', 'nokey') });
  await s.sample();
  assert.deepEqual((await s.get()).body, { ok: false, error: 'Add a UniFi Network key in Settings' });
  s.part.close!();
});
