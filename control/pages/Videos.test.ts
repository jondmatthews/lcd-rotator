import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { modeSummary, pollInterval, statusText, Videos } from './Videos.ts';
import { ApiError, type Api, type VideosState } from '../api.ts';
import { PLAY_DEFAULTS, type VideoInfo } from '../../shared/videos.ts';

const windows: Window[] = [];
const roots: unknown[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) render(null, r as any);
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const v = (id: string, over: Partial<VideoInfo> = {}): VideoInfo => ({
  ...PLAY_DEFAULTS, id, title: `Video ${id}`, source: 'upload', sourceUrl: null, status: 'ready', progress: 1, error: null,
  durationSec: 83, width: 1280, height: 720, file: `${id}-abcdefabcdef.webm`, poster: `${id}-abcdefabcdef.jpg`, bytes: 1000,
  fit: 'whole', createdAt: 1, ...over,
});

test('statusText for every status, including a re-convert of a playable video', () => {
  assert.equal(statusText(v('a', { status: 'queued', file: null, progress: 0 })), 'Queued');
  assert.equal(statusText(v('a', { status: 'downloading', file: null, progress: 0.42 })), 'Downloading 42%');
  assert.equal(statusText(v('a', { status: 'converting', file: null, progress: 0.613 })), 'Converting 61%');
  assert.equal(statusText(v('a', { status: 'converting', progress: 0.61 })), 'Converting 61% — still playing the current version');
  assert.equal(statusText(v('a', { status: 'queued', progress: 0 })), 'Queued — still playing the current version');
  assert.equal(statusText(v('a', { status: 'failed', file: null, error: 'Video unavailable' })), 'Failed: Video unavailable');
  assert.equal(statusText(v('a')), 'Ready');
});

test('modeSummary', () => {
  assert.equal(modeSummary(v('a')), 'Whole video');
  assert.equal(modeSummary(v('a', { mode: 'segment', startSec: 5, endSec: 83 })), '0:05–1:23');
  assert.equal(modeSummary(v('a', { mode: 'duration', startSec: 10, playSec: 20 })), '20 s from 0:10');
  assert.equal(modeSummary(v('a', { mode: 'duration', random: true, playSec: 20 })), '20 s from a random point');
});

test('modeSummary says when a video continues across visits', () => {
  assert.equal(modeSummary(v('a', { resume: true })), 'Whole video · continues across visits');
  assert.equal(modeSummary(v('a', { mode: 'segment', startSec: 5, endSec: 83, resume: true })), '0:05–1:23 · continues across visits');
});

test('pollInterval: every second while anything is working, else every 10 s', () => {
  assert.equal(pollInterval([v('a'), v('b', { status: 'failed' })]), 10_000);
  for (const status of ['queued', 'downloading', 'converting'] as const) assert.equal(pollInterval([v('a'), v('b', { status })]), 1000);
  assert.equal(pollInterval([]), 10_000);
});

async function mount(opts: { videos?: VideoInfo[]; canPlay?: boolean; api?: Partial<Api>; playlists?: VideosState['playlists'] } = {}) {
  const win = new Window();
  windows.push(win);
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, HTMLElement: win.HTMLElement });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: unknown[][] = [];
  let state: VideosState = { videos: opts.videos ?? [v('aaaaaaaaaa'), v('bbbbbbbbbb')], playlistVersion: 7, active: null,
    playlist: 'main', playlists: opts.playlists ?? [{ id: 'main', name: 'Main', count: 2 }],
    disk: { videosBytes: 120 * 1024 ** 2, sourcesBytes: 340 * 1024 ** 2 }, ytdlp: { version: '2026.10.26', managed: false }, trailers: null, tmdbConfigured: false };
  const fake = {
    listVideos: async (pl = 'main') => { calls.push(['list', pl]); return { ...state, playlist: pl }; },
    createPlaylist: async (name: string) => { calls.push(['create', name]); return { playlist: { id: 'pnew00000', name } }; },
    renamePlaylist: async (id: string, name: string) => { calls.push(['rename', id, name]); return {}; },
    deletePlaylist: async (id: string) => { calls.push(['deletePl', id]); return {}; },
    moveVideo: async (id: string, to: string) => { calls.push(['move', id, to]); return {}; },
    addYoutube: async (url: string, pl: string) => { calls.push(['yt', url, pl]); return {}; },
    previewYoutubePlaylist: async (url: string, pl: string) => {
      calls.push(['preview', url, pl]);
      return { listId: 'PLx1', title: 'Road trip', videoId: null, unavailable: 0, truncated: false,
        entries: ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'].map((id, i) => ({ id, title: `Song ${i}`, durationSec: 60, here: i === 0 })) };
    },
    importYoutubePlaylist: async (body: { newPlaylist?: string }) => {
      calls.push(['import', body]);
      return body.newPlaylist ? { playlist: { id: 'pnewyt000', name: 'Road trip' }, added: 4, skipped: 0 } : { playlist: { id: 'main', name: 'Main' }, added: 3, skipped: 1 };
    },
    deleteVideo: async (id: string) => { calls.push(['delete', id]); return { ok: true }; },
    setVideoOrder: async (ids: string[], ver: number, pl = 'main') => { calls.push(['order', ids, ver, pl]); return state; },
    patchVideo: async (id: string, p: unknown) => { calls.push(['patch', id, p]); return { video: state.videos[0]! }; },
    playVideo: async (id: string) => { calls.push(['play', id]); return { reached: 1 }; },
    cancelVideo: async (id: string) => { calls.push(['cancel', id]); return {}; },
    retryVideo: async (id: string) => { calls.push(['retry', id]); return {}; },
    updateYtdlp: async () => { calls.push(['update']); return { version: '2026.11.20' }; },
    ...opts.api,
  } as unknown as Api;
  roots.push(root);
  render(html`<${Videos} apiImpl=${fake} canPlayVp9=${() => opts.canPlay ?? true} />`, root as any);
  for (let i = 0; i < 100 && !root.querySelector('[data-video]'); i++) await tick(10);
  const row = (id: string) => root.querySelector(`[data-video="${id}"]`) as unknown as HTMLElement;
  const btn = (scope: { querySelectorAll(sel: string): ArrayLike<any> & Iterable<any> }, label: RegExp) =>
    [...scope.querySelectorAll('button')].find((b) => label.test(b.getAttribute('aria-label') ?? b.textContent ?? '')) as unknown as HTMLButtonElement;
  return { root, calls, row, btn, setState: (s: VideosState) => { state = s; }, win };
}

test('rows render in playlist order with status, duration and footer', async () => {
  const { root, row } = await mount({ videos: [v('aaaaaaaaaa'), v('bbbbbbbbbb', { status: 'converting', file: null, progress: 0.5 })] });
  const ids = [...root.querySelectorAll('[data-video]')].map((e) => e.getAttribute('data-video'));
  assert.deepEqual(ids, ['aaaaaaaaaa', 'bbbbbbbbbb']);
  assert.match(row('aaaaaaaaaa').textContent!, /Video aaaaaaaaaa.*1:23/s);
  assert.match(row('bbbbbbbbbb').textContent!, /Converting 50%/);
  assert.match(root.textContent!, /Videos 120 MB · originals 340 MB/);
  assert.match(root.textContent!, /yt-dlp 2026\.10\.26/);
});

test('delete asks first (in-page dialog) and only deletes on Confirm', async () => {
  const { root, row, btn, calls } = await mount();
  btn(row('aaaaaaaaaa'), /^Delete/).click();
  await tick();
  assert.ok(root.querySelector('[role="dialog"]'));
  assert.equal(calls.some((c) => c[0] === 'delete'), false);
  (root.querySelector('[data-confirm]') as unknown as HTMLButtonElement).click();
  for (let i = 0; i < 50 && !calls.some((c) => c[0] === 'delete'); i++) await tick(10);
  assert.deepEqual(calls.find((c) => c[0] === 'delete'), ['delete', 'aaaaaaaaaa']);
});

test('move down sends the swapped order with the playlist version', async () => {
  const { row, btn, calls } = await mount();
  btn(row('aaaaaaaaaa'), /Move down/).click();
  for (let i = 0; i < 50 && !calls.some((c) => c[0] === 'order'); i++) await tick(10);
  assert.deepEqual(calls.find((c) => c[0] === 'order'), ['order', ['bbbbbbbbbb', 'aaaaaaaaaa'], 7, 'main']);
});

test('a reorder conflict reloads the list and says so', async () => {
  const { root, row, btn, calls } = await mount({ api: { setVideoOrder: async () => { throw new ApiError(409, 'the playlist changed elsewhere'); } } as Partial<Api> });
  const before = calls.filter((c) => c[0] === 'list').length;
  btn(row('aaaaaaaaaa'), /Move down/).click();
  for (let i = 0; i < 50 && !(/changed/.test(root.textContent!) && calls.filter((c) => c[0] === 'list').length > before); i++) await tick(10);
  assert.match(root.textContent!, /changed/);
  assert.ok(calls.filter((c) => c[0] === 'list').length > before);
});

test('edit: without VP9 playback the player is replaced by a hint; Save sends the typed times', async () => {
  const { root, row, btn, calls } = await mount({ canPlay: false });
  btn(row('aaaaaaaaaa'), /^Edit/).click();
  await tick();
  assert.equal(root.querySelector('video'), null);
  assert.match(root.textContent!, /This browser can't play the preview — type the times instead\./);
  const mode = root.querySelector('select[data-field="mode"]') as unknown as HTMLSelectElement;
  mode.value = 'segment';
  mode.dispatchEvent(new (globalThis as any).Event('change', { bubbles: true }));
  await tick();
  const set = (name: string, value: string) => {
    const el = root.querySelector(`input[data-field="${name}"]`) as unknown as HTMLInputElement;
    el.value = value;
    el.dispatchEvent(new (globalThis as any).Event('input', { bubbles: true }));
  };
  set('startSec', '0:05');
  set('endSec', '1:10');
  await tick();
  btn(row('aaaaaaaaaa'), /^Save/).click();
  for (let i = 0; i < 50 && !calls.some((c) => c[0] === 'patch'); i++) await tick(10);
  assert.deepEqual(calls.find((c) => c[0] === 'patch'), ['patch', 'aaaaaaaaaa', { mode: 'segment', startSec: 5, endSec: 70 }]);
});

test('edit with VP9 playback shows the player with Set start / Set end', async () => {
  const { root, row, btn } = await mount({ canPlay: true });
  btn(row('aaaaaaaaaa'), /^Edit/).click();
  await tick();
  const video = root.querySelector('video')!;
  assert.equal(video.getAttribute('src'), '/media/videos/aaaaaaaaaa-abcdefabcdef.webm');
  assert.equal(btn(row('aaaaaaaaaa'), /Set start here/), undefined, 'not offered for the whole video');
  const mode = root.querySelector('select[data-field="mode"]') as unknown as HTMLSelectElement;
  mode.value = 'segment';
  mode.dispatchEvent(new (globalThis as any).Event('change', { bubbles: true }));
  await tick();
  assert.ok(btn(row('aaaaaaaaaa'), /Set start here/));
  assert.ok(btn(row('aaaaaaaaaa'), /Set end here/));
});

test('play now: a 409 explains what to do', async () => {
  const { root, row, btn } = await mount({ api: { playVideo: async () => { throw new ApiError(409, 'Add a video slide on the Slides page first'); } } as Partial<Api> });
  btn(row('aaaaaaaaaa'), /Play now/).click();
  for (let i = 0; i < 50 && !/Add a video slide/.test(root.textContent!); i++) await tick(10);
  assert.match(root.textContent!, /Add a video slide on the Slides page first/);
});

test('cancel and retry appear only when they apply', async () => {
  const { row, btn } = await mount({ videos: [v('aaaaaaaaaa', { status: 'converting', progress: 0.2 }), v('bbbbbbbbbb', { status: 'failed', error: 'x', file: null })] });
  assert.ok(btn(row('aaaaaaaaaa'), /^Cancel/));
  assert.equal(btn(row('aaaaaaaaaa'), /^Retry/), undefined);
  assert.ok(btn(row('bbbbbbbbbb'), /^Retry/));
  assert.equal(btn(row('bbbbbbbbbb'), /Play now/), undefined);
});

test('segment mode with the end left as offered saves a time inside the video (no rounding past the end)', async () => {
  const { root, row, btn, calls } = await mount({ canPlay: false, videos: [v('aaaaaaaaaa', { durationSec: 19.968 })] });
  btn(row('aaaaaaaaaa'), /^Edit/).click();
  await tick();
  const mode = root.querySelector('select[data-field="mode"]') as unknown as HTMLSelectElement;
  mode.value = 'segment';
  mode.dispatchEvent(new (globalThis as any).Event('change', { bubbles: true }));
  await tick();
  btn(row('aaaaaaaaaa'), /^Save/).click();
  for (let i = 0; i < 50 && !calls.some((c) => c[0] === 'patch'); i++) await tick(10);
  const patch = calls.find((c) => c[0] === 'patch')![2] as { endSec: number };
  assert.ok(patch.endSec <= 19.968, `endSec ${patch.endSec}`);
  assert.equal(patch.endSec, 19.9);
});

// --- Plan 3b: multiple playlists ------------------------------------------------------------------
const TWO = [{ id: 'main', name: 'Main', count: 2 }, { id: 'p1aaaaaaa', name: 'Game day', count: 3 }];
const until = async (f: () => boolean) => { for (let i = 0; i < 60 && !f(); i++) await tick(10); };
const fire = (el: { dispatchEvent(e: any): unknown }, type: string) => el.dispatchEvent(new (globalThis as any).Event(type, { bubbles: true }));

test('the picker lists playlists with counts; choosing one shows its videos', async () => {
  const { root, calls } = await mount({ playlists: TWO });
  const pick = root.querySelector('select[data-playlist-picker]') as unknown as HTMLSelectElement;
  assert.deepEqual([...pick.querySelectorAll('option')].map((o) => o.textContent), ['Main (2)', 'Game day (3)']);
  pick.value = 'p1aaaaaaa';
  fire(pick, 'change');
  await until(() => calls.some((c) => c[0] === 'list' && c[1] === 'p1aaaaaaa'));
  assert.ok(calls.some((c) => c[0] === 'list' && c[1] === 'p1aaaaaaa'));
});

test('new playlist: an in-page name field, then it is created', async () => {
  const { root, btn, calls } = await mount();
  btn(root, /^New playlist/).click();
  await tick();
  const name = root.querySelector('input[data-playlist-name]') as unknown as HTMLInputElement;
  name.value = 'Game day';
  fire(name, 'input');
  await tick();
  btn(root, /^Create/).click();
  await until(() => calls.some((c) => c[0] === 'create'));
  assert.deepEqual(calls.find((c) => c[0] === 'create'), ['create', 'Game day']);
});

test('rename the viewed playlist', async () => {
  const { root, btn, calls } = await mount();
  btn(root, /^Rename/).click();
  await tick();
  const name = root.querySelector('input[data-playlist-name]') as unknown as HTMLInputElement;
  assert.equal(name.value, 'Main');
  name.value = 'Chill';
  fire(name, 'input');
  await tick();
  btn(root, /^Save name/).click();
  await until(() => calls.some((c) => c[0] === 'rename'));
  assert.deepEqual(calls.find((c) => c[0] === 'rename'), ['rename', 'main', 'Chill']);
});

test('Main has no Delete; another playlist asks first and names its videos', async () => {
  const m1 = await mount({ playlists: TWO });
  assert.equal(m1.btn(m1.root, /^Delete playlist/), undefined);
  const pick = m1.root.querySelector('select[data-playlist-picker]') as unknown as HTMLSelectElement;
  pick.value = 'p1aaaaaaa';
  fire(pick, 'change');
  await until(() => !!m1.btn(m1.root, /^Delete playlist/));
  m1.btn(m1.root, /^Delete playlist/).click();
  await tick();
  assert.match(m1.root.querySelector('[role="dialog"]')!.textContent!, /Delete Game day and its 3 videos\?/);
  assert.equal(m1.calls.some((c) => c[0] === 'deletePl'), false);
  (m1.root.querySelector('[data-confirm]') as unknown as HTMLButtonElement).click();
  await until(() => m1.calls.some((c) => c[0] === 'deletePl'));
  assert.deepEqual(m1.calls.find((c) => c[0] === 'deletePl'), ['deletePl', 'p1aaaaaaa']);
});

test('Move to sends the video to another playlist', async () => {
  const { row, calls } = await mount({ playlists: TWO });
  const sel = row('aaaaaaaaaa').querySelector('select[data-move]') as unknown as HTMLSelectElement;
  assert.deepEqual([...sel.querySelectorAll('option')].map((o) => o.getAttribute('value')), ['', 'p1aaaaaaa']);
  sel.value = 'p1aaaaaaa';
  fire(sel, 'change');
  await until(() => calls.some((c) => c[0] === 'move'));
  assert.deepEqual(calls.find((c) => c[0] === 'move'), ['move', 'aaaaaaaaaa', 'p1aaaaaaa']);
});

test('with one playlist there is no Move to', async () => {
  const { row } = await mount();
  assert.equal(row('aaaaaaaaaa').querySelector('select[data-move]'), null);
});

test('a YouTube link goes into the viewed playlist', async () => {
  const { root, calls } = await mount({ playlists: TWO });
  const pick = root.querySelector('select[data-playlist-picker]') as unknown as HTMLSelectElement;
  pick.value = 'p1aaaaaaa';
  fire(pick, 'change');
  await until(() => calls.some((c) => c[0] === 'list' && c[1] === 'p1aaaaaaa'));
  const link = root.querySelector('input[aria-label="YouTube link"]') as unknown as HTMLInputElement;
  link.value = 'https://youtu.be/abc';
  fire(link, 'input');
  await tick();
  fire(root.querySelector('form.add-link')!, 'submit');
  await until(() => calls.some((c) => c[0] === 'yt'));
  assert.deepEqual(calls.find((c) => c[0] === 'yt'), ['yt', 'https://youtu.be/abc', 'p1aaaaaaa']);
});

// --- Plan 3c: YouTube playlist import ------------------------------------------------------------
const PL_LINK = 'https://www.youtube.com/playlist?list=PLx1';
type Root = Awaited<ReturnType<typeof mount>>['root'];
async function pasteLink(root: Root, url: string) {
  const link = root.querySelector('input[aria-label="YouTube link"]') as unknown as HTMLInputElement;
  link.value = url;
  fire(link, 'input');
  await tick();
  fire(root.querySelector('form.add-link')!, 'submit');
  return link;
}
const linkValue = (root: Root) => (root.querySelector('input[aria-label="YouTube link"]') as unknown as HTMLInputElement).value;

test('a playlist link opens the import dialog instead of adding', async () => {
  const { root, calls } = await mount();
  await pasteLink(root, PL_LINK);
  await until(() => calls.some((c) => c[0] === 'preview'));
  assert.deepEqual(calls.find((c) => c[0] === 'preview'), ['preview', PL_LINK, 'main']);
  assert.ok(!calls.some((c) => c[0] === 'yt'));
  await until(() => /Add 3 videos/.test(root.textContent ?? ''));
  assert.ok(root.querySelector('[role="dialog"]'));
});

test('confirming an import into a new playlist switches to it and says what was added', async () => {
  const { root, calls } = await mount();
  await pasteLink(root, PL_LINK);
  await until(() => root.querySelector('input[data-target="new"]') !== null);
  const toNew = root.querySelector('input[data-target="new"]') as unknown as HTMLInputElement;
  toNew.checked = true;
  fire(toNew, 'change');
  await until(() => /Add 4 videos/.test(root.textContent ?? ''));
  (root.querySelector('[data-confirm]') as unknown as HTMLElement).click();
  await until(() => calls.some((c) => c[0] === 'list' && c[1] === 'pnewyt000'));
  assert.ok(calls.some((c) => c[0] === 'list' && c[1] === 'pnewyt000'));
  await until(() => /Added 4 videos to Road trip/.test(root.textContent ?? ''));
  assert.match(root.textContent ?? '', /Added 4 videos to Road trip/);
  assert.equal(root.querySelector('[role="dialog"]'), null);
  assert.equal(linkValue(root), '');
});

test('an import that skipped some says so', async () => {
  const { root } = await mount();
  await pasteLink(root, PL_LINK);
  await until(() => /Add 3 videos/.test(root.textContent ?? ''));
  (root.querySelector('[data-confirm]') as unknown as HTMLElement).click();
  await until(() => /Added 3 videos to Main, skipped 1 already there/.test(root.textContent ?? ''));
  assert.match(root.textContent ?? '', /Added 3 videos to Main, skipped 1 already there/);
});

test('Just this video adds the single link as before', async () => {
  const { root, calls } = await mount();
  const url = 'https://www.youtube.com/watch?v=bbbbbbbbbbb&list=PLx1';
  await pasteLink(root, url);
  await until(() => root.querySelector('[data-extra]') !== null);
  (root.querySelector('[data-extra]') as unknown as HTMLElement).click();
  await until(() => calls.some((c) => c[0] === 'yt'));
  assert.deepEqual(calls.find((c) => c[0] === 'yt'), ['yt', url, 'main']);
  await until(() => root.querySelector('[role="dialog"]') === null);
  assert.equal(root.querySelector('[role="dialog"]'), null);
  assert.equal(linkValue(root), '');
});

test('a video link inside a Mix adds just the video, with no dialog', async () => {
  const { root, calls } = await mount();
  const url = 'https://www.youtube.com/watch?v=bbbbbbbbbbb&list=RDbbbbbbbbbbb&start_radio=1';
  await pasteLink(root, url);
  await until(() => calls.some((c) => c[0] === 'yt'));
  assert.deepEqual(calls.find((c) => c[0] === 'yt'), ['yt', url, 'main']);
  assert.ok(!calls.some((c) => c[0] === 'preview'));
});

test('a Mix playlist page says Mixes cannot be added, without calling the server', async () => {
  const { root, calls } = await mount();
  await pasteLink(root, 'https://www.youtube.com/playlist?list=RDbbbbbbbbbbb');
  await until(() => /Mixes can't be added; open the playlist itself/.test(root.textContent ?? ''));
  assert.match(root.textContent ?? '', /Mixes can't be added; open the playlist itself/);
  assert.ok(!calls.some((c) => c[0] === 'preview' || c[0] === 'yt'));
});

test('Cancel closes the import dialog and keeps the link', async () => {
  const { root, calls } = await mount();
  await pasteLink(root, PL_LINK);
  await until(() => root.querySelector('[data-cancel]') !== null);
  (root.querySelector('[data-cancel]') as unknown as HTMLElement).click();
  await until(() => root.querySelector('[role="dialog"]') === null);
  assert.equal(root.querySelector('[role="dialog"]'), null);
  assert.equal(linkValue(root), PL_LINK);
  assert.ok(!calls.some((c) => c[0] === 'import'));
});

// --- Plan 3d: continue across visits --------------------------------------------------------------
test('edit: "Continue across visits" is offered for whole video and start-to-end, and saves', async () => {
  const { root, row, btn, calls } = await mount({ canPlay: false });
  btn(row('aaaaaaaaaa'), /^Edit/).click();
  await tick();
  const box = root.querySelector('input[data-field="resume"]') as unknown as HTMLInputElement;
  assert.ok(box, 'offered for the whole video');
  assert.equal(box.checked, false);
  assert.match(root.textContent!, /Continue across visits/);
  box.checked = true;
  box.dispatchEvent(new (globalThis as any).Event('change', { bubbles: true }));
  await tick();
  btn(row('aaaaaaaaaa'), /^Save/).click();
  for (let i = 0; i < 50 && !calls.some((c) => c[0] === 'patch'); i++) await tick(10);
  assert.deepEqual(calls.find((c) => c[0] === 'patch'), ['patch', 'aaaaaaaaaa', { resume: true }]);
});

test('edit: not offered in "play N seconds" mode; switching a continuing video there turns it off', async () => {
  const { root, row, btn, calls } = await mount({ canPlay: false, videos: [v('aaaaaaaaaa', { resume: true }), v('bbbbbbbbbb')] });
  btn(row('aaaaaaaaaa'), /^Edit/).click();
  await tick();
  assert.equal((root.querySelector('input[data-field="resume"]') as unknown as HTMLInputElement).checked, true);
  const mode = root.querySelector('select[data-field="mode"]') as unknown as HTMLSelectElement;
  mode.value = 'duration';
  mode.dispatchEvent(new (globalThis as any).Event('change', { bubbles: true }));
  await tick();
  assert.equal(root.querySelector('input[data-field="resume"]'), null);
  btn(row('aaaaaaaaaa'), /^Save/).click();
  for (let i = 0; i < 50 && !calls.some((c) => c[0] === 'patch'); i++) await tick(10);
  assert.deepEqual(calls.find((c) => c[0] === 'patch'), ['patch', 'aaaaaaaaaa', { mode: 'duration', resume: false }]);
});

// --- Plan 3e: trailer feeds -----------------------------------------------------------------------
test('a playlist with a trailer feed shows it under the playlist bar; Refresh now asks the server', async () => {
  const feed = { playlistId: 'main', fromYear: 1980, toYear: 1989, poolSize: 20, swapsPerDay: 5, lastRunAt: null, lastError: null };
  const calls: unknown[][] = [];
  const { root, btn } = await mount({ api: {
    listVideos: async (pl = 'main') => { return { videos: [v('aaaaaaaaaa')], playlistVersion: 7, active: null, playlist: pl,
      playlists: [{ id: 'main', name: 'Main', count: 1 }], disk: { videosBytes: 0, sourcesBytes: 0 }, ytdlp: { version: 'x', managed: false },
      trailers: feed, tmdbConfigured: true }; },
    refreshTrailers: async (pl: string) => { calls.push(['refresh', pl]); return { added: 2, error: null, trailers: feed }; },
  } as Partial<Api> });
  await until(() => /Trailers from TMDB/.test(root.textContent!));
  assert.match(root.textContent!, /Trailers from TMDB · 1980–1989 · keeps 20, swaps 5 a day/);
  btn(root, /Refresh now/).click();
  await until(() => calls.some((c) => c[0] === 'refresh'));
  assert.deepEqual(calls.find((c) => c[0] === 'refresh'), ['refresh', 'main']);
});

test('a playlist without a feed offers "Fill with movie trailers…"', async () => {
  const { root, btn } = await mount();
  assert.ok(btn(root, /Fill with movie trailers/));
});
