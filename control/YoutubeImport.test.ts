import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { html } from 'htm/preact';
import { render } from 'preact';
import { totalLength, YoutubeImportDialog } from './YoutubeImport.ts';
import { ApiError, type Api } from './api.ts';
import type { YtImportResult, YtPlaylistPreview } from '../shared/youtube.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanup.splice(0)) await c(); });
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean) { for (let i = 0; i < 100 && !ok(); i++) await tick(10); assert.ok(ok(), 'timed out'); }

const PREVIEW: YtPlaylistPreview = {
  listId: 'PLx1', title: 'Road trip', videoId: null, unavailable: 2, truncated: false,
  entries: [
    { id: 'aaaaaaaaaaa', title: 'One', durationSec: 3600, here: true },
    { id: 'bbbbbbbbbbb', title: 'Two', durationSec: 3000, here: false },
    { id: 'ccccccccccc', title: 'Three', durationSec: 1200, here: false },
  ],
};

async function mount(o: { preview?: () => Promise<YtPlaylistPreview>; link?: string } = {}) {
  const win = new Window();
  Object.assign(globalThis, { document: win.document, window: win, Event: win.Event, KeyboardEvent: win.KeyboardEvent });
  const root = win.document.createElement('div');
  win.document.body.appendChild(root);
  const calls: unknown[][] = [];
  const api = {
    previewYoutubePlaylist: async (url: string, pl: string) => { calls.push(['preview', url, pl]); return (o.preview ?? (async () => PREVIEW))(); },
    importYoutubePlaylist: async (body: unknown) => { calls.push(['import', body]); return { playlist: { id: 'p1', name: 'Road trip' }, added: 3, skipped: 0 } as YtImportResult; },
  } as unknown as Api;
  render(html`<${YoutubeImportDialog} api=${api} link=${o.link ?? 'https://www.youtube.com/playlist?list=PLx1'} playlist=${{ id: 'main', name: 'Main' }}
    onDone=${(r: YtImportResult) => calls.push(['done', r])} onJustThisVideo=${() => calls.push(['just'])} onCancel=${() => calls.push(['cancel'])} />`, root as any);
  cleanup.push(async () => { render(null, root as any); await win.happyDOM.close(); });
  const q = (sel: string) => root.querySelector(sel) as unknown as HTMLElement | null;
  const confirm = () => q('[data-confirm]') as HTMLButtonElement;
  return { win, root, calls, q, confirm };
}

test('totalLength', () => {
  assert.equal(totalLength([{ durationSec: 7800 }]), 'about 2 h 10 m');
  assert.equal(totalLength([{ durationSec: 720 }]), 'about 12 m');
  assert.equal(totalLength([{ durationSec: 30 }]), 'under a minute');
  assert.equal(totalLength([{ durationSec: 600 }, { durationSec: null }]), 'at least 10 m');
  assert.equal(totalLength([{ durationSec: null }]), '');
  assert.equal(totalLength([{ durationSec: 3600 }]), 'about 1 h');
});

test('shows Reading playlist… then the title, count and skipped line', async () => {
  let release!: (p: YtPlaylistPreview) => void;
  const { root, calls, confirm } = await mount({ preview: () => new Promise((r) => { release = r; }) });
  await until(() => /Reading playlist/.test(root.textContent ?? ''));
  assert.equal(confirm().disabled, true);
  await until(() => calls.length > 0);
  assert.deepEqual(calls[0],['preview', 'https://www.youtube.com/playlist?list=PLx1', 'main']);
  release(PREVIEW);
  await until(() => /Road trip/.test(root.textContent ?? ''));
  const text = root.textContent ?? '';
  assert.match(text, /2 videos to add · about 1 h 10 m/);
  assert.match(text, /2 unavailable, 1 already in Main/);
  assert.doesNotMatch(text, /first 100/);
});

test('a truncated playlist says only the first 100 are offered', async () => {
  const { root } = await mount({ preview: async () => ({ ...PREVIEW, truncated: true }) });
  await until(() => /Only the first 100 are offered/.test(root.textContent ?? ''));
});

test('Add counts only new videos for the viewed playlist, all of them for a new playlist', async () => {
  const { root, calls, q, confirm } = await mount();
  await until(() => confirm().textContent?.trim() === 'Add 2 videos');
  assert.match(root.textContent ?? '', /New playlist "Road trip"/);
  const toNew = q('input[data-target="new"]') as HTMLInputElement;
  toNew.checked = true;
  toNew.dispatchEvent(new (globalThis as any).window.Event('change', { bubbles: true }));
  await until(() => confirm().textContent?.trim() === 'Add 3 videos');
  confirm().click();
  await until(() => calls.some((c) => c[0] === 'done'));
  assert.deepEqual(calls.find((c) => c[0] === 'import'), ['import', {
    videos: PREVIEW.entries.map((e) => ({ id: e.id, title: e.title })), newPlaylist: 'Road trip' }]);
});

test('into the viewed playlist only the new ones are sent', async () => {
  const { calls, confirm } = await mount();
  await until(() => confirm().textContent?.trim() === 'Add 2 videos');
  confirm().click();
  await until(() => calls.some((c) => c[0] === 'import'));
  assert.deepEqual(calls.find((c) => c[0] === 'import'), ['import', {
    videos: [{ id: 'bbbbbbbbbbb', title: 'Two' }, { id: 'ccccccccccc', title: 'Three' }], playlist: 'main' }]);
});

test('a long playlist mostly here: offers the rest for the viewed playlist, the first 100 for a new one', async () => {
  const entries = Array.from({ length: 150 }, (_, i) => ({ id: `v${String(i).padStart(10, '0')}`, title: `S${i}`, durationSec: 60, here: i < 100 }));
  const { root, q, calls, confirm } = await mount({ preview: async () => ({ ...PREVIEW, unavailable: 0, entries }) });
  await until(() => confirm().textContent?.trim() === 'Add 50 videos');
  assert.doesNotMatch(root.textContent ?? '', /first 100/);
  const toNew = q('input[data-target="new"]') as HTMLInputElement;
  toNew.checked = true;
  toNew.dispatchEvent(new (globalThis as any).window.Event('change', { bubbles: true }));
  await until(() => confirm().textContent?.trim() === 'Add 100 videos');
  assert.match(root.textContent ?? '', /Only the first 100 are offered/);
  confirm().click();
  await until(() => calls.some((c) => c[0] === 'import'));
  const sent = (calls.find((c) => c[0] === 'import')![1] as { videos: { id: string }[] }).videos.map((v) => v.id);
  assert.deepEqual(sent, entries.slice(0, 100).map((e) => e.id));
});

test('one new video reads "Add 1 video"', async () => {
  const { confirm } = await mount({ preview: async () => ({ ...PREVIEW, entries: PREVIEW.entries.slice(0, 2) }) });
  await until(() => confirm().textContent?.trim() === 'Add 1 video');
});

test('everything already here: "Add 0 videos" is disabled', async () => {
  const { confirm } = await mount({ preview: async () => ({ ...PREVIEW, entries: PREVIEW.entries.map((e) => ({ ...e, here: true })) }) });
  await until(() => confirm().textContent?.trim() === 'Add 0 videos');
  assert.equal(confirm().disabled, true);
});

test('Just this video appears only for a link with a video id', async () => {
  const plain = await mount();
  await until(() => /Road trip/.test(plain.root.textContent ?? ''));
  assert.equal(plain.q('[data-extra]'), null);
  const withVideo = await mount({ link: 'https://www.youtube.com/watch?v=bbbbbbbbbbb&list=PLx1' });
  await until(() => withVideo.q('[data-extra]') !== null);
  withVideo.q('[data-extra]')!.click();
  assert.deepEqual(withVideo.calls.at(-1), ['just']);
});

test('a preview error shows in the dialog and Add stays disabled', async () => {
  const { root, calls, q, confirm } = await mount({ preview: async () => { throw new ApiError(422, 'The playlist does not exist.'); } });
  await until(() => /does not exist/.test(root.textContent ?? ''));
  assert.equal(confirm().disabled, true);
  q('[data-cancel]')!.click();
  assert.deepEqual(calls.at(-1), ['cancel']);
});
