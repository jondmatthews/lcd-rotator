import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUnifi, testUnifi, UnifiError, type UnifiRequest } from './unifi.ts';

type Call = { host: string; path: string; key: string };
function fake(routes: Record<string, { status?: number; json?: unknown; bytes?: Buffer; type?: string } | Error>) {
  const calls: Call[] = [];
  const request: UnifiRequest = async (o) => {
    calls.push({ host: o.host, path: o.path, key: o.key });
    const path = o.path.split('?')[0]!;
    const r = routes[path];
    if (!r) return { status: 404, body: Buffer.from('{}'), contentType: 'application/json' };
    if (r instanceof Error) throw r;
    if (r.bytes) return { status: r.status ?? 200, body: r.bytes, contentType: r.type ?? 'image/jpeg' };
    return { status: r.status ?? 200, body: Buffer.from(JSON.stringify(r.json ?? {})), contentType: 'application/json' };
  };
  return { request, calls };
}
const keys = (k: Partial<Record<'network' | 'protect', string>>) => (app: 'network' | 'protect') => k[app] ?? null;

test('requests go to the console under /proxy/<app>/integration/v1 with that app\'s key', async () => {
  const f = fake({ '/proxy/protect/integration/v1/cameras': { json: [{ id: 'c1', name: 'Front door' }] } });
  const u = createUnifi({ host: () => '192.168.0.1', key: keys({ protect: 'pkey' }), request: f.request });
  assert.deepEqual(await u.json('protect', '/cameras'), [{ id: 'c1', name: 'Front door' }]);
  assert.deepEqual(f.calls, [{ host: '192.168.0.1', path: '/proxy/protect/integration/v1/cameras', key: 'pkey' }]);
});

test('bytes come back with their type', async () => {
  const f = fake({ '/proxy/protect/integration/v1/cameras/c1/snapshot': { bytes: Buffer.from([0xff, 0xd8]) } });
  const u = createUnifi({ host: () => 'h', key: keys({ protect: 'pkey' }), request: f.request });
  const r = await u.bytes('protect', '/cameras/c1/snapshot');
  assert.deepEqual([...r.body], [0xff, 0xd8]);
  assert.equal(r.contentType, 'image/jpeg');
});

test('errors say what is wrong: no key, refused key, unreachable, other status', async () => {
  const none = createUnifi({ host: () => 'h', key: keys({}), request: fake({}).request });
  await assert.rejects(none.json('network', '/sites'), (e: unknown) => e instanceof UnifiError && e.kind === 'nokey' && /Add a UniFi Network key/.test(e.message));
  const refused = createUnifi({ host: () => 'h', key: keys({ network: 'n' }), request: fake({ '/proxy/network/integration/v1/sites': { status: 401 } }).request });
  await assert.rejects(refused.json('network', '/sites'), (e: unknown) => e instanceof UnifiError && e.kind === 'auth' && /refused the Network key/.test(e.message));
  const down = createUnifi({ host: () => 'h', key: keys({ network: 'n' }), request: fake({ '/proxy/network/integration/v1/sites': new Error('connect EHOSTUNREACH') }).request });
  await assert.rejects(down.json('network', '/sites'), (e: unknown) => e instanceof UnifiError && e.kind === 'network' && /couldn't reach the UniFi console at h/.test(e.message));
  const odd = createUnifi({ host: () => 'h', key: keys({ network: 'n' }), request: fake({ '/proxy/network/integration/v1/sites': { status: 500 } }).request });
  await assert.rejects(odd.json('network', '/sites'), (e: unknown) => e instanceof UnifiError && e.kind === 'http' && /HTTP 500/.test(e.message));
});

test('testUnifi: client count from the first site, and the cameras', async () => {
  const f = fake({
    '/proxy/network/integration/v1/sites': { json: { data: [{ id: 's1', name: 'Default' }], totalCount: 1 } },
    '/proxy/network/integration/v1/sites/s1/clients': { json: { data: [], totalCount: 23 } },
    '/proxy/protect/integration/v1/cameras': { json: [{ id: 'c1' }, { id: 'c2' }] },
  });
  const u = createUnifi({ host: () => 'h', key: keys({ network: 'n', protect: 'p' }), request: f.request });
  assert.deepEqual(await testUnifi(u), { network: { ok: true, text: '23 clients connected' }, protect: { ok: true, text: '2 cameras' } });
  const half = createUnifi({ host: () => 'h', key: keys({ protect: 'p' }), request: f.request });
  assert.deepEqual(await testUnifi(half), { network: { ok: false, text: 'Add a UniFi Network key in Settings' }, protect: { ok: true, text: '2 cameras' } });
});

test('bytes: an answer that is not an image is an error, not passed on', async () => {
  const request: UnifiRequest = async () => ({ status: 200, body: Buffer.from('<html>login</html>'), contentType: 'text/html' });
  const u = createUnifi({ host: () => 'h', key: () => 'k', request });
  await assert.rejects(u.bytes('protect', '/cameras/c1/snapshot'), (e: unknown) => e instanceof UnifiError && /not a picture/.test(e.message));
});
