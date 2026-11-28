import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTmdb, TmdbError } from './tmdb.ts';

type Call = { url: URL; headers: Record<string, string> };
function fakeFetch(reply: (u: URL) => { status?: number; body?: unknown } | Error) {
  const calls: Call[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    const r = reply(url);
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { f, calls };
}
const V3 = '0123456789abcdef0123456789abcdef';
const V4 = 'eyJhbGciOiJIUzI1NiJ9.e30.sig';

test('a v3 key goes in the query; a v4 token goes in the Authorization header', async () => {
  const { f, calls } = fakeFetch(() => ({ body: { success: true } }));
  const t = createTmdb({ baseUrl: 'http://tmdb.test/3', fetch: f });
  await t.check(V3);
  assert.equal(calls[0]!.url.pathname, '/3/authentication');
  assert.equal(calls[0]!.url.searchParams.get('api_key'), V3);
  assert.equal(calls[0]!.headers.authorization, undefined);
  await t.check(V4);
  assert.equal(calls[1]!.url.searchParams.get('api_key'), null);
  assert.equal(calls[1]!.headers.authorization, `Bearer ${V4}`);
});

test('discover asks for one release window, most popular first, no adult titles', async () => {
  const { f, calls } = fakeFetch(() => ({ body: { page: 2, total_pages: 7, results: [
    { id: 11, title: 'Star Wars', release_date: '1977-05-25', popularity: 80.5 },
    { id: 'x', title: 'broken' },
  ] } }));
  const t = createTmdb({ baseUrl: 'http://tmdb.test/3', fetch: f });
  const r = await t.discover(V3, { gte: '1970-01-01', lte: '1979-12-31', minVotes: 100 }, 2);
  assert.deepEqual(r, { totalPages: 7, results: [{ id: 11, title: 'Star Wars', releaseDate: '1977-05-25', popularity: 80.5 }] });
  const q = calls[0]!.url.searchParams;
  assert.equal(calls[0]!.url.pathname, '/3/discover/movie');
  assert.equal(q.get('primary_release_date.gte'), '1970-01-01');
  assert.equal(q.get('primary_release_date.lte'), '1979-12-31');
  assert.equal(q.get('sort_by'), 'popularity.desc');
  assert.equal(q.get('include_adult'), 'false');
  assert.equal(q.get('vote_count.gte'), '100');
  assert.equal(q.get('page'), '2');
  await t.discover(V3, { gte: '2027-01-01', lte: '2027-12-31', minVotes: null }, 1);
  assert.equal(calls[1]!.url.searchParams.get('vote_count.gte'), null);
});

test('videos lists a movie\'s videos, malformed ones dropped', async () => {
  const { f, calls } = fakeFetch(() => ({ body: { id: 11, results: [
    { key: 'vZ734NWnAHA', site: 'YouTube', type: 'Trailer', official: true, published_at: '2017-01-01T00:00:00.000Z' },
    { key: 5, site: 'YouTube' },
  ] } }));
  const t = createTmdb({ baseUrl: 'http://tmdb.test/3', fetch: f });
  assert.deepEqual(await t.videos(V3, 11), [{ key: 'vZ734NWnAHA', site: 'YouTube', type: 'Trailer', official: true, published_at: '2017-01-01T00:00:00.000Z' }]);
  assert.equal(calls[0]!.url.pathname, '/3/movie/11/videos');
});

test('errors say what went wrong and never contain the key', async () => {
  const refused = createTmdb({ baseUrl: 'http://tmdb.test/3', fetch: fakeFetch(() => ({ status: 401, body: { status_message: 'Invalid API key' } })).f });
  await assert.rejects(refused.check(V3), (e: unknown) => e instanceof TmdbError && e.kind === 'auth' && /TMDB refused the key/.test(e.message) && !e.message.includes(V3));
  const down = createTmdb({ baseUrl: 'http://tmdb.test/3', fetch: fakeFetch(() => new Error(`connect ECONNREFUSED for ?api_key=${V3}`)).f });
  await assert.rejects(down.discover(V3, { gte: '2000-01-01', lte: '2000-12-31', minVotes: null }, 1),
    (e: unknown) => e instanceof TmdbError && e.kind === 'network' && /couldn't reach TMDB/.test(e.message) && !e.message.includes(V3));
  const busy = createTmdb({ baseUrl: 'http://tmdb.test/3', fetch: fakeFetch(() => ({ status: 503 })).f });
  await assert.rejects(busy.videos(V3, 1), (e: unknown) => e instanceof TmdbError && e.kind === 'http' && /HTTP 503/.test(e.message));
});
