import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockSensorSource, pluginSensorSource, serverSensorSource, waitForSensorPlugin, type SensorPlugin } from './sensors.ts';
import { FakeScheduler } from './testing/fake-scheduler.ts';

type Sensor = { name: string; device: string; type: string; kind: string; units: string; value: string };

function fakePlugin(sensors: Record<string, Sensor>, idsFormat: 'array' | 'json' | 'csv' = 'array', silent: string[] = []) {
  let respond: (id: string, v: unknown) => void = () => {};
  let changed: (id: string, v: string) => void = () => {};
  const answer = (method: string, req: string, v: unknown) => {
    if (silent.includes(method)) return;
    queueMicrotask(() => respond(req, v));
  };
  const ids = Object.keys(sensors);
  const field = (k: keyof Sensor, method: string) => (req: string, id: string) => answer(method, req, sensors[id]![k]);
  const plugin: SensorPlugin = {
    asyncResponse: { connect: (cb) => { respond = cb; } },
    sensorValueChanged: { connect: (cb) => { changed = cb; } },
    getAllSensorIds: (req) => answer('getAllSensorIds', req, idsFormat === 'array' ? ids : idsFormat === 'json' ? JSON.stringify(ids) : ids.join(',')),
    getSensorName: field('name', 'getSensorName'),
    getSensorDeviceName: field('device', 'getSensorDeviceName'),
    getSensorType: field('type', 'getSensorType'),
    getSensorKind: field('kind', 'getSensorKind'),
    getSensorUnits: field('units', 'getSensorUnits'),
    getSensorValue: field('value', 'getSensorValue'),
  };
  return { plugin, emit: (id: string, v: string) => changed(id, v) };
}

const coolant: Sensor = { name: 'iCUE LINK TITAN II: Coolant Temp', device: 'iCUE LINK System Hub', type: 'temperature', kind: 'default', units: '°C', value: '27.90' };
const pump: Sensor = { name: 'iCUE LINK TITAN II: Pump', device: 'iCUE LINK System Hub', type: 'pump', kind: 'default', units: 'RPM', value: '2066.00' };
const flush = () => new Promise((r) => setImmediate(r));

for (const fmt of ['array', 'json', 'csv'] as const) {
  test(`list() returns SensorInfo with id list as ${fmt}`, async () => {
    const { plugin } = fakePlugin({ c1: coolant, p1: pump }, fmt);
    const src = pluginSensorSource(plugin, new FakeScheduler());
    const list = await src.list();
    assert.deepEqual(list, [{ id: 'c1', ...coolant }, { id: 'p1', ...pump }]);
    assert.equal(src.value('c1'), '27.90');
  });
}

test('a method that never answers yields "" after the timeout and list() still resolves', async () => {
  const sched = new FakeScheduler();
  const { plugin } = fakePlugin({ c1: coolant }, 'array', ['getSensorKind']);
  const src = pluginSensorSource(plugin, sched, 4000);
  const p = src.list();
  await flush();
  sched.advance(4000);
  const list = await p;
  assert.equal(list[0]!.kind, '');
  assert.equal(list[0]!.name, coolant.name);
});

test('getAllSensorIds never answering: retried once with string ids, then an empty list', async () => {
  const sched = new FakeScheduler();
  const { plugin } = fakePlugin({ c1: coolant }, 'array', ['getAllSensorIds']);
  const reqs: unknown[] = [];
  const orig = plugin.getAllSensorIds;
  plugin.getAllSensorIds = (req) => { reqs.push(req); orig(req); };
  const p = pluginSensorSource(plugin, sched, 4000).list();
  await flush();
  sched.advance(4000);
  await flush();
  sched.advance(4000);
  assert.deepEqual(await p, []);
  assert.deepEqual(reqs.map((r) => typeof r), ['number', 'string']);
});

test('subscribe receives sensorValueChanged and value() tracks the latest', () => {
  const { plugin, emit } = fakePlugin({ c1: coolant });
  const src = pluginSensorSource(plugin, new FakeScheduler());
  const got: [string, string][] = [];
  const off = src.subscribe((id, v) => got.push([id, v]));
  emit('c1', '30.10');
  assert.equal(src.value('c1'), '30.10');
  off();
  emit('c1', '31.00');
  assert.deepEqual(got, [['c1', '30.10']]);
  assert.equal(src.value('c1'), '31.00');
  assert.equal(src.value('missing'), null);
});

test('mock source lists the Titan sensors and drifts values every second', async () => {
  const sched = new FakeScheduler();
  const src = mockSensorSource(sched);
  const list = await src.list();
  const names = list.map((s) => s.name);
  assert.ok(names.includes('iCUE LINK TITAN II: Coolant Temp'));
  assert.ok(names.includes('iCUE LINK TITAN II: Pump'));
  assert.ok(names.includes('Package'));
  assert.ok(names.includes('Load'));
  let changes = 0;
  src.subscribe(() => changes++);
  sched.advance(1000);
  assert.ok(changes > 0);
  assert.equal(typeof src.value(list[0]!.id), 'string');
});

test('waitForSensorPlugin resolves immediately when already initialized', async () => {
  const plugin = {} as SensorPlugin;
  const win: Record<string, unknown> = { pluginSensorsdataprovider_initialized: true, plugins: { Sensorsdataprovider: plugin } };
  assert.equal(await waitForSensorPlugin(win, new FakeScheduler(), 10_000), plugin);
});

test('waitForSensorPlugin resolves on onInitialized', async () => {
  const plugin = {} as SensorPlugin;
  const win: Record<string, any> = { plugins: {} };
  const p = waitForSensorPlugin(win, new FakeScheduler(), 10_000);
  win.plugins.Sensorsdataprovider = plugin;
  win.pluginSensorsdataproviderEvents.onInitialized();
  assert.equal(await p, plugin);
});

test('waitForSensorPlugin returns null after the timeout when no plugin exists', async () => {
  const sched = new FakeScheduler();
  const p = waitForSensorPlugin({}, sched, 10_000);
  sched.advance(10_000);
  assert.equal(await p, null);
});

test('waitForSensorPlugin returns a present plugin at the timeout even without the event', async () => {
  const sched = new FakeScheduler();
  const plugin = {} as SensorPlugin;
  const win: Record<string, any> = {};
  const p = waitForSensorPlugin(win, sched, 10_000);
  win.plugins = { Sensorsdataprovider: plugin };
  sched.advance(10_000);
  assert.equal(await p, plugin);
});

test('works with a plugin that only answers numeric request ids', async () => {
  const sched = new FakeScheduler();
  const { plugin } = fakePlugin({ c1: coolant });
  // Wrap: the real plugin may coerce request ids to integers; a string like "r1" then never matches.
  let respond: (id: unknown, v: unknown) => void = () => {};
  const inner = plugin.asyncResponse.connect;
  inner((id, v) => respond(id, v));
  const numericOnly: SensorPlugin = {
    ...plugin,
    asyncResponse: { connect: (cb) => { respond = (id, v) => { const n = Number(id); if (Number.isInteger(n) && String(n) === String(id)) cb(id as string, v); }; } },
  };
  const p = pluginSensorSource(numericOnly, sched, 4000).list();
  for (let i = 0; i < 3; i++) { await flush(); sched.advance(4000); }
  const list = await p;
  assert.equal(list.length, 1);
  assert.equal(list[0]!.name, coolant.name);
});

test('collectChanged returns only values that changed since the last send', async () => {
  const { collectChanged } = await import('./sensors.ts');
  const last = new Map<string, string>();
  const vals: Record<string, string | null> = { a: '1', b: '2', c: null };
  assert.deepEqual(collectChanged(['a', 'b', 'c'], (id) => vals[id] ?? null, last), { a: '1', b: '2' });
  assert.deepEqual(collectChanged(['a', 'b', 'c'], (id) => vals[id] ?? null, last), {});
  vals.b = '3';
  assert.deepEqual(collectChanged(['a', 'b', 'c'], (id) => vals[id] ?? null, last), { b: '3' });
});

test('serverSensorSource: polls the server catalog, reports changes, keeps values when a poll fails', async () => {
  const sched = new FakeScheduler();
  const info = (value: string) => [{ id: 'a', device: 'd', name: 'n', type: 'temperature', kind: 'default', units: '°C', value }];
  const script: (() => Promise<ReturnType<typeof info>>)[] = [async () => info('1'), async () => info('2'), async () => { throw new Error('down'); }];
  const src = serverSensorSource(() => script.shift()!(), sched, 5000);
  assert.deepEqual((await src.list()).map((s) => s.value), ['1']);
  assert.equal(src.value('a'), '1');
  const seen: [string, string][] = [];
  src.subscribe((id, v) => seen.push([id, v]));
  sched.advance(5000); await new Promise((r) => setImmediate(r));
  assert.deepEqual(seen, [['a', '2']]);
  sched.advance(5000); await new Promise((r) => setImmediate(r));
  assert.equal(src.value('a'), '2');
  assert.equal(src.value('nope'), null);
});
