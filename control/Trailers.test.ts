import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { feedSummary, TmdbKeyCard, TrailerFeedPanel } from './Trailers.ts';
import type { Api } from './api.ts';
import type { TrailerFeed } from '../shared/trailers.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean) => { for (let i = 0; i < 60 && !f(); i++) await tick(10); };

function dom() {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, HTMLElement: win.HTMLElement });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  roots.push(root);
  const q = <T = HTMLElement>(sel: string) => root.querySelector(sel) as unknown as T;
  const btn = (label: RegExp) => [...root.querySelectorAll('button')].find((b) => label.test(b.textContent ?? '')) as unknown as HTMLButtonElement;
  const set = (sel: string, value: string) => { const el = q<HTMLInputElement>(sel); el.value = value; el.dispatchEvent(new (globalThis as any).Event('input', { bubbles: true })); };
  const check = (sel: string, on: boolean) => { const el = q<HTMLInputElement>(sel); el.checked = on; el.dispatchEvent(new (globalThis as any).Event('change', { bubbles: true })); };
  return { root, q, btn, set, check };
}

const NOW = Date.parse('2027-01-15T12:00:00Z');
const feed = (over: Partial<TrailerFeed> = {}): TrailerFeed => ({ playlistId: 'p1', fromYear: 1980, toYear: 1989, poolSize: 20, swapsPerDay: 5, lastRunAt: null, lastError: null, ...over });

test('feedSummary: years, present, pool and swaps, when it last updated', () => {
  assert.equal(feedSummary(feed(), NOW), 'Trailers from TMDB · 1980–1989 · keeps 20, swaps 5 a day · not updated yet');
  assert.equal(feedSummary(feed({ toYear: null, fromYear: 2027, lastRunAt: NOW - 3 * 3_600_000 }), NOW), 'Trailers from TMDB · 2027–present · keeps 20, swaps 5 a day · updated 3 h ago');
  assert.equal(feedSummary(feed({ fromYear: 1985, toYear: 1985, swapsPerDay: 0, lastRunAt: NOW - 30_000 }), NOW), 'Trailers from TMDB · 1985 · keeps 20, no daily swaps · updated just now');
  assert.equal(feedSummary(feed({ lastRunAt: NOW - 25 * 60_000, swapsPerDay: 1 }), NOW), 'Trailers from TMDB · 1980–1989 · keeps 20, swaps 1 a day · updated 25 min ago');
  assert.equal(feedSummary(feed({ lastRunAt: NOW - 3 * 86_400_000 }), NOW), 'Trailers from TMDB · 1980–1989 · keeps 20, swaps 5 a day · updated 3 days ago');
});

function fakeApi(over: Partial<Api> = {}) {
  const calls: unknown[][] = [];
  const api = {
    getTmdb: async () => { calls.push(['get']); return { configured: false, hint: null }; },
    putTmdb: async (key: string) => { calls.push(['put', key]); return { configured: true, hint: key.slice(-4) }; },
    deleteTmdb: async () => { calls.push(['delete']); return { configured: false, hint: null }; },
    putTrailers: async (pl: string, s: unknown) => { calls.push(['putTrailers', pl, s]); return { trailers: { ...(s as object), playlistId: pl, lastRunAt: null, lastError: null } }; },
    deleteTrailers: async (pl: string) => { calls.push(['deleteTrailers', pl]); return { trailers: null }; },
    refreshTrailers: async (pl: string) => { calls.push(['refresh', pl]); return { added: 3, error: null, trailers: feed() }; },
    ...over,
  } as unknown as Api;
  return { api, calls };
}

test('TMDB key card: save a key, see it as set (…last 4), remove it; a refused key shows why', async () => {
  const d = dom();
  const { api, calls } = fakeApi();
  render(html`<${TmdbKeyCard} api=${api} />`, d.root as any);
  await until(() => !!d.q('input[data-field="tmdbKey"]'));
  assert.equal(d.q<HTMLInputElement>('input[data-field="tmdbKey"]').type, 'password');
  assert.match(d.root.textContent!, /not endorsed or certified by TMDB/);
  d.set('input[data-field="tmdbKey"]', '0123456789abcdef0123456789abcdef');
  await tick();
  d.btn(/^Save key/).click();
  await until(() => /Key saved/.test(d.root.textContent!));
  assert.deepEqual(calls.find((c) => c[0] === 'put'), ['put', '0123456789abcdef0123456789abcdef']);
  assert.match(d.root.textContent!, /Key saved \(…cdef\)/);
  assert.ok(!d.root.innerHTML.includes('0123456789abcdef0123456789abcdef'), 'the key is not left on the page');
  d.btn(/^Remove/).click();
  await until(() => !!d.q('input[data-field="tmdbKey"]'));
  assert.ok(calls.some((c) => c[0] === 'delete'));
});

test('TMDB key card: a refused key shows the reason', async () => {
  const d = dom();
  const { api } = fakeApi({ putTmdb: async () => { throw new Error('TMDB refused the key'); } } as Partial<Api>);
  render(html`<${TmdbKeyCard} api=${api} />`, d.root as any);
  await until(() => !!d.q('input[data-field="tmdbKey"]'));
  d.set('input[data-field="tmdbKey"]', 'wrongwrongwrongwrong');
  await tick();
  d.btn(/^Save key/).click();
  await until(() => /TMDB refused the key/.test(d.root.textContent!));
  assert.ok(d.q('[role="alert"]'));
});

test('feed panel: off, then "Fill with movie trailers" saves from-year to present with the defaults', async () => {
  const d = dom();
  const { api, calls } = fakeApi();
  let changed = 0;
  render(html`<${TrailerFeedPanel} api=${api} playlistId="p1" feed=${null} tmdbConfigured=${true} now=${NOW} onChanged=${() => { changed++; }} />`, d.root as any);
  d.btn(/Fill with movie trailers/).click();
  await tick();
  assert.equal(d.q<HTMLInputElement>('input[data-field="present"]').checked, true);
  assert.equal(d.q<HTMLInputElement>('input[data-field="toYear"]').disabled, true);
  d.set('input[data-field="fromYear"]', '2027');
  await tick();
  d.btn(/^Save/).click();
  await until(() => calls.some((c) => c[0] === 'putTrailers'));
  assert.deepEqual(calls.find((c) => c[0] === 'putTrailers'), ['putTrailers', 'p1', { fromYear: 2027, toYear: null, poolSize: 20, swapsPerDay: 5 }]);
  await until(() => changed > 0);
});

test('feed panel: unticking present asks for a To year; a typed range saves', async () => {
  const d = dom();
  const { api, calls } = fakeApi();
  render(html`<${TrailerFeedPanel} api=${api} playlistId="p1" feed=${null} tmdbConfigured=${true} now=${NOW} onChanged=${() => {}} />`, d.root as any);
  d.btn(/Fill with movie trailers/).click();
  await tick();
  d.check('input[data-field="present"]', false);
  await tick();
  d.set('input[data-field="fromYear"]', '1980');
  d.set('input[data-field="toYear"]', '1989');
  d.set('input[data-field="poolSize"]', '12');
  d.set('input[data-field="swapsPerDay"]', '3');
  await tick();
  d.btn(/^Save/).click();
  await until(() => calls.some((c) => c[0] === 'putTrailers'));
  assert.deepEqual(calls.find((c) => c[0] === 'putTrailers')![2], { fromYear: 1980, toYear: 1989, poolSize: 12, swapsPerDay: 3 });
});

test('feed panel: a save the server refuses shows its message', async () => {
  const d = dom();
  const { api } = fakeApi({ putTrailers: async () => { throw new Error("the To year can't be before the From year"); } } as Partial<Api>);
  render(html`<${TrailerFeedPanel} api=${api} playlistId="p1" feed=${feed()} tmdbConfigured=${true} now=${NOW} onChanged=${() => {}} />`, d.root as any);
  d.btn(/^Change/).click();
  await tick();
  d.btn(/^Save/).click();
  await until(() => /can't be before/.test(d.root.textContent!));
});

test('feed panel on: summary, last error, Refresh now reports what it added, Turn off', async () => {
  const d = dom();
  const { api, calls } = fakeApi();
  render(html`<${TrailerFeedPanel} api=${api} playlistId="p1" feed=${feed({ lastError: 'TMDB refused the key' })} tmdbConfigured=${true} now=${NOW} onChanged=${() => {}} />`, d.root as any);
  assert.match(d.root.textContent!, /Trailers from TMDB · 1980–1989/);
  assert.match(d.root.textContent!, /TMDB refused the key/);
  d.btn(/Refresh now/).click();
  await until(() => /Added 3 trailers/.test(d.root.textContent!));
  d.btn(/Turn off/).click();
  await until(() => calls.some((c) => c[0] === 'deleteTrailers'));
});

test('feed panel without a key points to Settings', async () => {
  const d = dom();
  const { api } = fakeApi();
  render(html`<${TrailerFeedPanel} api=${api} playlistId="p1" feed=${null} tmdbConfigured=${false} now=${NOW} onChanged=${() => {}} />`, d.root as any);
  d.btn(/Fill with movie trailers/).click();
  await tick();
  const link = d.q<HTMLAnchorElement>('a[href="#/settings"]');
  assert.ok(link);
  assert.match(d.root.textContent!, /TMDB key/);
});

test('feed panel: right after Save it shows the saved feed, before the page reloads', async () => {
  const d = dom();
  const { api } = fakeApi();
  render(html`<${TrailerFeedPanel} api=${api} playlistId="p1" feed=${null} tmdbConfigured=${true} now=${NOW} onChanged=${() => {}} />`, d.root as any);
  d.btn(/Fill with movie trailers/).click();
  await tick();
  d.btn(/^Save/).click();
  await until(() => /Trailers from TMDB · 2027–present/.test(d.root.textContent!));
  assert.equal(!!d.btn(/Fill with movie trailers/), false);
});

test('feed panel: a refresh error shows once, as an error', async () => {
  const d = dom();
  const { api } = fakeApi({ refreshTrailers: async () => ({ added: 0, error: 'TMDB refused the key', trailers: feed({ lastError: 'TMDB refused the key' }) }) } as Partial<Api>);
  render(html`<${TrailerFeedPanel} api=${api} playlistId="p1" feed=${feed({ lastError: 'TMDB refused the key' })} tmdbConfigured=${true} now=${NOW} onChanged=${() => {}} />`, d.root as any);
  d.btn(/Refresh now/).click();
  await until(() => !/Asking TMDB/.test(d.root.textContent!));
  await tick();
  assert.equal(d.root.textContent!.split('TMDB refused the key').length - 1, 1);
  assert.equal(d.root.querySelectorAll('[role="alert"]').length, 1);
});
