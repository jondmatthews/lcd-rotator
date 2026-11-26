import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createApi } from './api.ts';

function fakeFetch(respond: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return respond(url, init); }) as typeof fetch;
  return { f, calls };
}

test('ApiError carries status, server message and body', async () => {
  const { f } = fakeFetch(() => new Response(JSON.stringify({ error: 'slides changed elsewhere', config: { version: 7 } }), { status: 409 }));
  const api = createApi(f);
  await assert.rejects(api.putSlides(1, []), (e: unknown) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 409);
    assert.equal(e.message, 'slides changed elsewhere');
    assert.equal((e.body as { config: { version: number } }).config.version, 7);
    return true;
  });
});

test('putSlides sends {version, slides} as JSON', async () => {
  const { f, calls } = fakeFetch(() => new Response(JSON.stringify({ version: 2 })));
  await createApi(f).putSlides(1, [{ id: 'a', type: 't', enabled: true, durationSec: 5, settings: {} }]);
  assert.equal(calls[0]!.url, '/api/slides');
  assert.equal(calls[0]!.init?.method, 'PUT');
  assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), { version: 1, slides: [{ id: 'a', type: 't', enabled: true, durationSec: 5, settings: {} }] });
});

test('command, prefs, geocode and logs hit the right routes', async () => {
  const { f, calls } = fakeFetch(() => new Response('[]'));
  const api = createApi(f, 'http://host:8787');
  await api.command({ name: 'pause' });
  await api.patchPrefs({ weatherUnits: 'F' });
  await api.geocode('Ann Arbor');
  await api.getLogs(42);
  assert.deepEqual(calls.map((c) => `${c.init?.method ?? 'GET'} ${c.url}`), [
    'POST http://host:8787/api/commands',
    'PATCH http://host:8787/api/prefs',
    'GET http://host:8787/api/geocode?q=Ann%20Arbor',
    'GET http://host:8787/api/logs?since=42',
  ]);
});

test('network failure becomes ApiError with status 0', async () => {
  const f = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
  await assert.rejects(createApi(f).getState(), (e: unknown) => e instanceof ApiError && e.status === 0);
});
