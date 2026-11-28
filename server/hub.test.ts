import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createHub, type Hub } from './hub.ts';
import { openStore, type Store } from './store.ts';
import type { ClientMessage, Role, ServerMessage } from '../shared/protocol.ts';

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanup.reverse()) await c(); cleanup = []; });

async function setup(logLimit?: number, extra: Partial<Parameters<typeof createHub>[0]> = {}): Promise<{ hub: Hub; store: Store; url: string }> {
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-hub-')), 'r.db'));
  const hub = createHub({ store, logLimit, ...extra });
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => hub.handleUpgrade(req, socket, head));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(async () => { hub.close(); await new Promise((r) => server.close(r)); store.close(); });
  return { hub, store, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws` };
}

interface TestClient { ws: WebSocket; messages: ServerMessage[]; send(m: ClientMessage): void; next(pred?: (m: ServerMessage) => boolean): Promise<ServerMessage> }

async function connect(url: string, role?: Role, o: { autoPong?: boolean } = {}): Promise<TestClient> {
  const ws = new WebSocket(url, { autoPong: o.autoPong ?? true });
  const messages: ServerMessage[] = [];
  const waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as ServerMessage;
    messages.push(m);
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) waiters.splice(i, 1)[0]!.resolve(m);
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  cleanup.push(async () => { ws.close(); });
  const client: TestClient = {
    ws, messages,
    send: (m) => ws.send(JSON.stringify(m)),
    next: (pred = () => true) => {
      const seen = messages.find(pred);
      if (seen) { messages.splice(messages.indexOf(seen), 1); return Promise.resolve(seen); }
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('timed out waiting for a server message')), 2000);
        waiters.push({ pred, resolve: (m) => { clearTimeout(t); messages.splice(messages.indexOf(m), 1); resolve(m); } });
      });
    },
  };
  if (role) {
    client.send({ t: 'hello', role, displayVersion: 'v', loaderVersion: '1', bootPath: 'live', viewport: [1256, 696], deviceId: 'd' });
    await client.next((m) => m.t === 'config');
  }
  return client;
}

const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); }
};

const status = (slideId: string) => ({ t: 'status', slideId, paused: false, fpsLimit: 5, videoId: null, video: null } as const);
const sensor = (id: string) => ({ id, device: 'D', name: 'N', type: 'temperature', kind: 'default', units: 'C', value: '1' });

test('hello gets config', async () => {
  const { url } = await setup();
  const c = await connect(url);
  c.send({ t: 'hello', role: 'device', displayVersion: 'v', loaderVersion: '1', bootPath: 'live', viewport: [1256, 696], deviceId: 'd' });
  const m = await c.next();
  assert.equal(m.t, 'config');
  assert.equal(m.t === 'config' && m.config.version, 1);
});

test('messages before hello are ignored', async () => {
  const { hub, url } = await setup();
  const c = await connect(url);
  c.send(status('x'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(hub.current(), null);
  assert.equal(hub.clients().length, 0);
});

test('preview status ignored, device status kept', async () => {
  const { hub, url } = await setup();
  const preview = await connect(url, 'preview');
  const device = await connect(url, 'device');
  preview.send(status('a'));
  device.send(status('b'));
  await until(() => hub.current()?.slideId === 'b');
  preview.send(status('c'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(hub.current()?.slideId, 'b');
  assert.equal(hub.current()?.role, 'device');
});

test('browser status used only without a device', async () => {
  const { hub, url } = await setup();
  const browser = await connect(url, 'browser');
  browser.send(status('a'));
  await until(() => hub.current()?.slideId === 'a');
  const device = await connect(url, 'device');
  device.send(status('b'));
  await until(() => hub.current()?.slideId === 'b');
  browser.send(status('c'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(hub.current()?.slideId, 'b');
});

test('catalog only from device', async () => {
  const { hub, url } = await setup();
  const preview = await connect(url, 'preview');
  const device = await connect(url, 'device');
  preview.send({ t: 'sensorCatalog', sensors: [sensor('p')] });
  device.send({ t: 'sensorCatalog', sensors: [sensor('d')] });
  await until(() => hub.catalog().length === 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(hub.catalog().map((s) => s.id), ['d']);
});

test('sendCommand reaches all registered clients', async () => {
  const { hub, url } = await setup();
  const device = await connect(url, 'device');
  const preview = await connect(url, 'preview');
  assert.equal(hub.sendCommand({ name: 'next' }), 2);
  for (const c of [device, preview]) {
    const m = await c.next((x) => x.t === 'command');
    assert.deepEqual(m, { t: 'command', command: { name: 'next' } });
  }
});

test('broadcastConfig sends current config', async () => {
  const { hub, store, url } = await setup();
  const device = await connect(url, 'device');
  store.patchPrefs({ weatherUnits: 'F' });
  hub.broadcastConfig();
  const m = await device.next((x) => x.t === 'config');
  assert.equal(m.t === 'config' && m.config.prefs.weatherUnits, 'F');
});

test('log ring buffer keeps the newest entries', async () => {
  const { hub, url } = await setup(3);
  const device = await connect(url, 'device');
  for (let i = 0; i < 5; i++) device.send({ t: 'log', level: 'info', msg: `m${i}`, at: i });
  await until(() => hub.logs().some((l) => l.msg === 'm4'));
  assert.deepEqual(hub.logs().map((l) => l.msg), ['m2', 'm3', 'm4']);
  assert.equal(hub.logs()[0]!.role, 'device');
  // `at` is server receive time; logs(since) returns entries strictly after `since`.
  const m3 = hub.logs().find((l) => l.msg === 'm3')!;
  assert.ok(hub.logs(m3.at).every((l) => l.at > m3.at));
  assert.ok(hub.logs(m3.at - 1).some((l) => l.msg === 'm3'));
});

test('disconnect removes client', async () => {
  const { hub, url } = await setup();
  const device = await connect(url, 'device');
  assert.equal(hub.clients().length, 1);
  device.ws.close();
  await until(() => hub.clients().length === 0);
});

test('a display running an outdated bundle is told to reload on hello', async () => {
  const store = openStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rotator-hub-')), 'r.db'));
  const hub = createHub({ store, currentDisplayVersion: () => 'v2' });
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => hub.handleUpgrade(req, socket, head));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(async () => { hub.close(); await new Promise((r) => server.close(r)); store.close(); });
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;

  const hello = (displayVersion: string): ClientMessage => ({ t: 'hello', role: 'device', displayVersion, loaderVersion: '1', bootPath: 'cached', viewport: [1256, 696], deviceId: 'd' });
  const old = await connect(url);
  old.send(hello('v1'));
  assert.deepEqual(await old.next((m) => m.t === 'command'), { t: 'command', command: { name: 'reload' } });

  for (const v of ['v2', 'dev']) {
    const c = await connect(url);
    c.send(hello(v));
    await c.next((m) => m.t === 'config');
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!c.messages.some((m) => m.t === 'command'), `no reload for ${v}`);
  }
});

test('invalid message is logged as a warning, connection survives', async () => {
  const { hub, url } = await setup();
  const device = await connect(url, 'device');
  device.ws.send('{garbage');
  await until(() => hub.logs().some((l) => l.level === 'warn'));
  device.send(status('ok'));
  await until(() => hub.current()?.slideId === 'ok');
});

test('onCatalog is called for accepted (device) catalogs only', async () => {
  const seen: string[][] = [];
  const { url } = await setup(undefined, { onCatalog: (list, role) => seen.push([role, ...list.map((x) => x.id)]) });
  const preview = await connect(url, 'preview');
  const device = await connect(url, 'device');
  preview.send({ t: 'sensorCatalog', sensors: [sensor('p')] });
  device.send({ t: 'sensorCatalog', sensors: [sensor('d')] });
  await until(() => seen.length === 1);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(seen, [['device', 'd']]);
});

test('current is cleared when the device that reported it disconnects', async () => {
  const { hub, url } = await setup();
  const device = await connect(url, 'device');
  device.send(status('a'));
  await until(() => hub.current()?.slideId === 'a');
  device.ws.close();
  await until(() => hub.current() === null);
});

test('current survives another client disconnecting', async () => {
  const { hub, url } = await setup();
  const device = await connect(url, 'device');
  const preview = await connect(url, 'preview');
  device.send(status('a'));
  await until(() => hub.current()?.slideId === 'a');
  preview.ws.close();
  await until(() => hub.clients().length === 1);
  assert.equal(hub.current()?.slideId, 'a');
});

test('an onCatalog that throws is logged, not fatal', async () => {
  const { hub, url } = await setup(undefined, { onCatalog: () => { throw new Error('disk full'); } });
  const device = await connect(url, 'device');
  device.send({ t: 'sensorCatalog', sensors: [sensor('d')] });
  await until(() => hub.logs().some((l) => l.level === 'error' && /disk full/.test(l.msg)));
  device.send(status('still-alive'));
  await until(() => hub.current()?.slideId === 'still-alive');
});

test('live sensor values are kept from the device and ignored from the preview', async () => {
  const { hub, url } = await setup();
  const preview = await connect(url, 'preview');
  const device = await connect(url, 'device');
  device.send({ t: 'sensorValues', values: { a: '1.5', b: '2' } });
  await until(() => hub.sensorValues().a === '1.5');
  device.send({ t: 'sensorValues', values: { a: '3' } });
  preview.send({ t: 'sensorValues', values: { a: '99', c: '9' } });
  await until(() => hub.sensorValues().a === '3');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(hub.sensorValues(), { a: '3', b: '2' });
});

test('device status with a videoId shows in current()', async () => {
  const { hub, url } = await setup();
  const device = await connect(url, 'device');
  device.send({ ...status('v1'), videoId: '0123456789' });
  await until(() => hub.current()?.slideId === 'v1');
  assert.equal(hub.current()?.videoId, '0123456789');
});

test('heartbeat: a client that stops answering pings is dropped, and its status with it', async () => {
  const { hub, url } = await setup(undefined, { heartbeatMs: 50 });
  const dead = await connect(url, 'device', { autoPong: false });   // a half-open socket from an LCD that went away
  dead.send(status('clock-1'));
  await until(() => hub.current()?.slideId === 'clock-1');
  const live = await connect(url, 'browser');
  await until(() => hub.clients().length === 1, 1000);
  assert.equal(hub.clients()[0]!.role, 'browser');
  assert.equal(hub.current(), null);
  await new Promise((r) => setTimeout(r, 200));   // several more rounds
  assert.equal(hub.clients().length, 1, 'a client that answers stays');
  assert.equal(live.ws.readyState, WebSocket.OPEN);
});

test('the device status keeps what the video slide is playing', async () => {
  const { hub, url } = await setup();
  const device = await connect(url, 'device');
  const video = { id: 'abc', posSec: 3, startSec: 0, endSec: 60, nextId: null };
  device.send({ ...status('video-1'), videoId: 'abc', video });
  await until(() => hub.current()?.slideId === 'video-1');
  assert.deepEqual(hub.current()?.video, video);
});
