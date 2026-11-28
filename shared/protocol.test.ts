import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THEMES as ALL_THEMES } from './themes.ts';
const noBackgrounds = () => Object.fromEntries(ALL_THEMES.map((t) => [t.id, null]));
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
  const m = { t: 'status', slideId: null, paused: false, fpsLimit: null, videoId: null, video: null };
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
  assert.deepEqual(normalizePrefs({ sensorUnits: 'C', weatherUnits: 'F', clock24h: true }), { sensorUnits: 'C', weatherUnits: 'F', clock24h: true, theme: 'instrument', location: null });
  assert.deepEqual(normalizePrefs({ units: 'F', clock24h: false }), { sensorUnits: 'F', weatherUnits: 'F', clock24h: false, theme: 'instrument', location: null });
  assert.deepEqual(normalizePrefs(undefined), { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument', location: null });
  assert.deepEqual(normalizePrefs({ sensorUnits: 'K' }), { sensorUnits: 'C', weatherUnits: 'C', clock24h: false, theme: 'instrument', location: null });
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
  assert.deepEqual(normalizeBackgrounds(undefined), noBackgrounds());
  assert.deepEqual(normalizeBackgrounds({ signal: { brightness: 0.2, blur: 3 } }), noBackgrounds());
  assert.deepEqual(normalizeBackgrounds({ signal: { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 'x', blur: 3 } }), noBackgrounds());
  const ok = { file: 'signal-aaaaaaaaaaaa.jpg', brightness: 0.2, blur: 3 };
  assert.deepEqual(normalizeBackgrounds({ signal: ok, neon: ok }), { ...noBackgrounds(), signal: ok });
});

// --- Plan 3: video ---------------------------------------------------------
import { normalizePlaylists } from './protocol.ts';

test('parseCommand accepts playVideo with a videoId', () => {
  assert.deepEqual(parseCommand({ name: 'playVideo', videoId: '0123456789' }), { name: 'playVideo', videoId: '0123456789' });
});
test('parseCommand rejects playVideo with an empty or non-string videoId', () => {
  assert.equal(parseCommand({ name: 'playVideo', videoId: '' }), null);
  assert.equal(parseCommand({ name: 'playVideo', videoId: 7 }), null);
  assert.equal(parseCommand({ name: 'playVideo' }), null);
});
test('status without videoId (an older display) parses with videoId null', () => {
  const m = parseClientMessage(JSON.stringify({ t: 'status', slideId: 'a', paused: false, fpsLimit: 5 }));
  assert.deepEqual(m, { t: 'status', slideId: 'a', paused: false, fpsLimit: 5, videoId: null, video: null });
});
test('status with a string videoId keeps it; a non-string becomes null', () => {
  const base = { t: 'status', slideId: 'a', paused: false, fpsLimit: 5 };
  assert.equal((parseClientMessage(JSON.stringify({ ...base, videoId: 'abc' })) as { videoId: unknown }).videoId, 'abc');
  assert.equal((parseClientMessage(JSON.stringify({ ...base, videoId: 5 })) as { videoId: unknown }).videoId, null);
});

const item = { id: '0123456789', title: 'Clip', file: '0123456789-abcdefabcdef.webm', poster: '0123456789-abcdefabcdef.jpg',
  durationSec: 12.5, mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false };
test('normalizePlaylists: a missing value (config cached before Plan 3) is []', () => {
  assert.deepEqual(normalizePlaylists(undefined), []);
  assert.deepEqual(normalizePlaylists('nope'), []);
});
test('normalizePlaylists keeps a valid playlist unchanged', () => {
  const pl = [{ id: 'main', name: 'Main', items: [item] }];
  assert.deepEqual(normalizePlaylists(pl), pl);
});
test('normalizePlaylists drops a malformed item and a malformed playlist', () => {
  const { file: _f, ...noFile } = item;
  assert.deepEqual(normalizePlaylists([{ id: 'main', name: 'Main', items: [noFile, item] }, { id: 5 }]),
    [{ id: 'main', name: 'Main', items: [item] }]);
  assert.deepEqual(normalizePlaylists([{ id: 'main', name: 'Main', items: [{ ...item, mode: 'loop' }] }])[0]!.items, []);
});
test('normalizePlaylists: an item cached before resume existed loads with resume false', () => {
  const { resume: _r, ...old } = item;
  assert.equal(normalizePlaylists([{ id: 'main', name: 'Main', items: [old] }])[0]!.items[0]!.resume, false);
  assert.equal(normalizePlaylists([{ id: 'main', name: 'Main', items: [{ ...old, resume: true }] }])[0]!.items[0]!.resume, true);
  assert.deepEqual(normalizePlaylists([{ id: 'main', name: 'Main', items: [{ ...old, resume: 'yes' }] }])[0]!.items, []);
});

// --- Plan 4: what the video slide is playing, and Skip video ---------------------------------------
test('status carries the playing video\'s range and position; a malformed one reads as null; older displays send none', () => {
  const base = { t: 'status', slideId: 'video-1', paused: false, fpsLimit: 30, videoId: 'abc' };
  const video = { id: 'abc', posSec: 12.5, startSec: 0, endSec: 60, nextId: 'def' };
  assert.deepEqual((parseClientMessage(JSON.stringify({ ...base, video })) as { video: unknown }).video, video);
  assert.equal((parseClientMessage(JSON.stringify({ ...base, video: { ...video, posSec: 'soon' } })) as { video: unknown }).video, null);
  assert.equal((parseClientMessage(JSON.stringify({ ...base, video: { ...video, nextId: undefined } })) as { video: { nextId: unknown } }).video.nextId, null);
  assert.equal((parseClientMessage(JSON.stringify(base)) as { video: unknown }).video, null);
});
test('parseCommand accepts nextVideo', () => {
  assert.deepEqual(parseCommand({ name: 'nextVideo' }), { name: 'nextVideo' });
});

// ---- one weather location for every slide (Settings) ----
test('normalizePrefs: weather location is null unless a valid place', async () => {
  const { normalizePrefs } = await import('./protocol.ts');
  assert.equal(normalizePrefs(undefined).location, null);
  const austin = { name: 'Austin, Texas', lat: 30.27, lon: -97.74 };
  assert.deepEqual(normalizePrefs({ location: austin }).location, austin);
  for (const bad of [{ name: 'x', lat: 91, lon: 0 }, { name: 'x', lat: 0, lon: 181 }, { lat: 1, lon: 2 }, { name: '', lat: 1, lon: 2 }, 'Austin'])
    assert.equal(normalizePrefs({ location: bad }).location, null, JSON.stringify(bad));
});
