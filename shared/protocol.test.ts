import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClientMessage, parseCommand } from './protocol.ts';

const hello = {
  t: 'hello', role: 'device', displayVersion: 'abc', loaderVersion: '1', bootPath: 'live',
  viewport: [1256, 696], deviceId: 'dev-1',
};

test('valid hello round-trips', () => {
  assert.deepEqual(parseClientMessage(JSON.stringify(hello)), hello);
});
test('hello with unknown role is rejected', () => {
  assert.equal(parseClientMessage(JSON.stringify({ ...hello, role: 'admin' })), null);
});
test('hello with bad viewport is rejected', () => {
  assert.equal(parseClientMessage(JSON.stringify({ ...hello, viewport: [1256] })), null);
});
test('non-JSON is rejected', () => {
  assert.equal(parseClientMessage('{nope'), null);
});
test('log with unknown level is rejected', () => {
  assert.equal(parseClientMessage(JSON.stringify({ t: 'log', level: 'fatal', msg: 'x', at: 1 })), null);
});
test('log with data accepted', () => {
  const m = { t: 'log', level: 'warn', msg: 'x', data: { a: 1 }, at: 5 };
  assert.deepEqual(parseClientMessage(JSON.stringify(m)), m);
});
test('status with null slideId accepted', () => {
  const m = { t: 'status', slideId: null, paused: false, fpsLimit: null };
  assert.deepEqual(parseClientMessage(JSON.stringify(m)), m);
});
test('sensorCatalog with malformed sensor rejected', () => {
  assert.equal(parseClientMessage(JSON.stringify({ t: 'sensorCatalog', sensors: [{ id: 1 }] })), null);
});
test('unknown message type rejected', () => {
  assert.equal(parseClientMessage(JSON.stringify({ t: 'boom' })), null);
});

test('parseCommand accepts goto with slideId', () => {
  assert.deepEqual(parseCommand({ name: 'goto', slideId: 'a' }), { name: 'goto', slideId: 'a' });
});
test('parseCommand rejects goto without slideId', () => {
  assert.equal(parseCommand({ name: 'goto' }), null);
});
test('parseCommand rejects interrupt with holdSec 0', () => {
  assert.equal(parseCommand({ name: 'interrupt', slideId: 'a', holdSec: 0 }), null);
});
test('parseCommand accepts interrupt', () => {
  assert.deepEqual(parseCommand({ name: 'interrupt', slideId: 'a', holdSec: 5 }), { name: 'interrupt', slideId: 'a', holdSec: 5 });
});
test('parseCommand rejects unknown name', () => {
  assert.equal(parseCommand({ name: 'explode' }), null);
});
test('parseCommand strips extra fields from simple commands', () => {
  assert.deepEqual(parseCommand({ name: 'pause', junk: 1 }), { name: 'pause' });
});

test('parseCommand rejects interrupt holdSec above one hour', () => {
  assert.equal(parseCommand({ name: 'interrupt', slideId: 'a', holdSec: 3601 }), null);
  assert.ok(parseCommand({ name: 'interrupt', slideId: 'a', holdSec: 3600 }));
});

test('sensorValues message: string values only', () => {
  assert.deepEqual(parseClientMessage(JSON.stringify({ t: 'sensorValues', values: { a: '1', b: '2.5' } })), { t: 'sensorValues', values: { a: '1', b: '2.5' } });
  assert.equal(parseClientMessage(JSON.stringify({ t: 'sensorValues', values: { a: 1 } })), null);
  assert.equal(parseClientMessage(JSON.stringify({ t: 'sensorValues', values: [] })), null);
});

test('normalizePrefs reads the current shape and the legacy single units', async () => {
  const { normalizePrefs } = await import('./protocol.ts');
  assert.deepEqual(normalizePrefs({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true }), { sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument' });
  assert.deepEqual(normalizePrefs({ units: 'F', clock24h: false }), { sensorUnits: 'F', weatherUnits: 'F', clock24h: false, theme: 'instrument' });
  assert.deepEqual(normalizePrefs(undefined), { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument' });
  assert.deepEqual(normalizePrefs({ sensorUnits: 'K' }), { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument' });
});

test('normalizePrefs: theme defaults to instrument and ignores unknown themes', async () => {
  const { normalizePrefs } = await import('./protocol.ts');
  assert.equal(normalizePrefs(undefined).theme, 'instrument');
  assert.equal(normalizePrefs({ theme: 'signal' }).theme, 'signal');
  assert.equal(normalizePrefs({ theme: 'neon' }).theme, 'instrument');
  assert.equal(normalizePrefs({ units: 'F', clock24h: true }).theme, 'instrument');   // a config saved before themes
});

test('normalizeBackgrounds: null for every theme, drops malformed entries, keeps valid ones', async () => {
  const { normalizeBackgrounds } = await import('./protocol.ts');
  assert.deepEqual(normalizeBackgrounds(undefined), { instrument: null, signal: null });
  assert.deepEqual(normalizeBackgrounds({ signal: { brightness: 0.2, blur: 3 } }), { instrument: null, signal: null });
  assert.deepEqual(normalizeBackgrounds({ signal: { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 'x', blur: 3 } }), { instrument: null, signal: null });
  const ok = { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.2, blur: 3 };
  assert.deepEqual(normalizeBackgrounds({ signal: ok, neon: ok }), { instrument: null, signal: ok });
});
