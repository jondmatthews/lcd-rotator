import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCameraServer } from './server.ts';
import { UnifiError, type Unifi } from '../../server/unifi.ts';
import type { SlidePartContext } from '../../server/slide-servers.ts';

function setup(o: { fail?: UnifiError } = {}) {
  let now = 1_000_000;
  const calls: string[] = [];
  let n = 0;
  const unifi: Unifi = {
    async json(app, p) {
      calls.push(`${app} ${p}`);
      if (o.fail) throw o.fail;
      return [{ id: 'c1', name: 'Front door', state: 'CONNECTED' }, { id: 'c2', name: 'Garage', state: 'DISCONNECTED' }];
    },
    async bytes(app, p) {
      calls.push(`${app} ${p}`);
      if (o.fail) throw o.fail;
      return { body: Buffer.from([0xff, 0xd8, ++n]), contentType: 'image/jpeg' };
    },
  };
  const part = createCameraServer();
  part.init!({ now: () => now, unifi, log() {} } as unknown as SlidePartContext);
  const get = (p: string) => part.handle({ method: 'GET', path: p, query: new URLSearchParams(), body: undefined });
  return { get, calls, advance: (ms: number) => { now += ms; } };
}

test('cameras: options for the settings, offline ones marked', async () => {
  const s = setup();
  const r = await s.get('/cameras');
  assert.deepEqual(r.body, [{ value: 'c1', label: 'Front door' }, { value: 'c2', label: 'Garage (offline)' }]);
  assert.deepEqual(s.calls, ['protect /cameras']);
});

test('snapshots go through, at most one fetch per camera per second', async () => {
  const s = setup();
  const a = await s.get('/snapshot/c1');
  assert.equal(a.contentType, 'image/jpeg');
  assert.deepEqual([...a.bytes!], [0xff, 0xd8, 1]);
  const b = await s.get('/snapshot/c1');
  assert.deepEqual([...b.bytes!], [0xff, 0xd8, 1], 'the same picture within the second');
  s.advance(1000);
  const c = await s.get('/snapshot/c1');
  assert.deepEqual([...c.bytes!], [0xff, 0xd8, 2]);
  assert.deepEqual(s.calls, ['protect /cameras/c1/snapshot', 'protect /cameras/c1/snapshot']);
});

test('two requests at once share one fetch', async () => {
  const s = setup();
  await Promise.all([s.get('/snapshot/c1'), s.get('/snapshot/c1')]);
  assert.equal(s.calls.length, 1);
});

test('errors come back as words; bad ids never reach the console', async () => {
  const s = setup({ fail: new UnifiError('UniFi refused the Protect key', 'auth') });
  const r = await s.get('/snapshot/c1');
  assert.equal(r.status, 502);
  assert.deepEqual(r.body, { error: 'UniFi refused the Protect key' });
  assert.equal((await s.get('/cameras')).status, 502);
  const ok = setup();
  assert.equal((await ok.get('/snapshot/..%2Fx')).status, 404);
  assert.equal((await ok.get('/snapshot/a b')).status, 404);
  assert.deepEqual(ok.calls, []);
});
