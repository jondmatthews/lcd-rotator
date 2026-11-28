import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMedia, findVideoSlide } from './media.ts';
import type { PlayItem, Playlist, SlideInstance } from '../shared/protocol.ts';

const item = (id: string): PlayItem => ({ id, title: id, file: `${id}.webm`, poster: `${id}.jpg`, durationSec: 10,
  mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false });
const main = (...ids: string[]): Playlist[] => [{ id: 'main', name: 'Main', items: ids.map(item) }];
function memStorage(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } } as Storage;
}
const mk = (storage: Storage | null = memStorage(), playing: (string | null)[] = []) =>
  createMedia({ serverUrl: 'http://srv:8787', storage, onPlaying: (id) => playing.push(id) });

test('next walks the playlist and wraps; peek does not advance', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  assert.equal(m.peek('main')?.id, 'A');
  assert.deepEqual([m.next('main'), m.next('main'), m.next('main'), m.next('main')].map((x) => x?.id), ['A', 'B', 'C', 'A']);
  assert.equal(m.peek('main')?.id, 'B');
  assert.deepEqual(m.items('main').map((x) => x.id), ['A', 'B', 'C']);
});

test('the cursor survives a reload (same storage)', () => {
  const s = memStorage();
  const m1 = mk(s);
  m1.setPlaylists(main('A', 'B', 'C'));
  m1.next('main');
  const m2 = mk(s);
  m2.setPlaylists(main('A', 'B', 'C'));
  assert.equal(m2.next('main')?.id, 'B');
});

test('removing the next video keeps the position: the one after it plays', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  m.next('main');                       // A played; B is next
  m.setPlaylists(main('A', 'C'));       // B deleted
  assert.equal(m.next('main')?.id, 'C');
});

test('removing the last item wraps to the start', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  m.next('main'); m.next('main');       // C is next
  m.setPlaylists(main('A', 'B'));
  assert.equal(m.next('main')?.id, 'A');
});

test('reordering keeps the same video next', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  m.next('main');                       // B next
  m.setPlaylists(main('C', 'A', 'B'));
  assert.equal(m.next('main')?.id, 'B');
  assert.equal(m.next('main')?.id, 'C');
});

test('jumpTo makes that video next and tells listeners; unknown ids are refused', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  const jumps: string[] = [];
  const off = m.onJump((p) => jumps.push(p));
  assert.equal(m.jumpTo('main', 'C'), true);
  assert.deepEqual(jumps, ['main']);
  assert.equal(m.next('main')?.id, 'C');
  assert.equal(m.jumpTo('main', 'Z'), false);
  assert.equal(m.jumpTo('other', 'A'), false);
  off();
  m.jumpTo('main', 'A');
  assert.deepEqual(jumps, ['main']);
});

test('onChange fires when playlists change, not when they are the same', () => {
  const m = mk();
  let n = 0;
  m.onChange(() => n++);
  m.setPlaylists(main('A'));
  m.setPlaylists(main('A'));
  m.setPlaylists(main('A', 'B'));
  assert.equal(n, 2);
});

test('empty or unknown playlist: next and peek are null', () => {
  const m = mk();
  m.setPlaylists(main());
  assert.equal(m.next('main'), null);
  assert.equal(m.peek('main'), null);
  assert.equal(m.next('nope'), null);
  assert.deepEqual(m.items('nope'), []);
});

test('url points at the server; playing() reports and remembers', () => {
  const playing: (string | null)[] = [];
  const m = mk(memStorage(), playing);
  assert.equal(m.url('a.webm'), 'http://srv:8787/media/videos/a.webm');
  m.playing('A');
  m.playing('A');   // no repeat report
  m.playing(null);
  assert.deepEqual(playing, ['A', null]);
  assert.equal(m.nowPlaying(), null);
});

test('without storage (preview mode) the cursor still works in memory', () => {
  const m = mk(null);
  m.setPlaylists(main('A', 'B'));
  assert.equal(m.next('main')?.id, 'A');
  assert.equal(m.next('main')?.id, 'B');
});

test('corrupt stored cursor is ignored', () => {
  const s = memStorage();
  s.setItem('rotator.videoCursor', '{nope');
  const m = mk(s);
  m.setPlaylists(main('A', 'B'));
  assert.equal(m.next('main')?.id, 'A');
});

const slide = (id: string, type: string, enabled = true): SlideInstance => ({ id, type, enabled, durationSec: 30, settings: {} });
const resolveIn = (known: string[]) => (id: string) => (known.includes(id) ? id : 'main');
test('findVideoSlide: the first enabled video slide in rotation order', () => {
  const r = resolveIn(['main']);
  assert.equal(findVideoSlide([slide('c', 'clock-weather'), slide('v0', 'video', false), slide('v1', 'video'), slide('v2', 'video')], 'main', r)?.id, 'v1');
  assert.equal(findVideoSlide([slide('c', 'clock-weather'), slide('v0', 'video', false)], 'main', r), null);
});

// --- Plan 3b: multiple playlists ------------------------------------------------------------------
const onPl = (id: string, playlist?: string): SlideInstance => ({ ...slide(id, 'video'), settings: playlist ? { playlist } : {} });
test('findVideoSlide picks the first enabled slide playing that playlist; a deleted playlist counts as Main', () => {
  const r = resolveIn(['main', 'p1']);
  const slides = [onPl('a'), onPl('b', 'p1'), onPl('c', 'pgone')];
  assert.equal(findVideoSlide(slides, 'p1', r)?.id, 'b');
  assert.equal(findVideoSlide(slides, 'main', r)?.id, 'a');
  assert.equal(findVideoSlide([onPl('c', 'pgone')], 'main', r)?.id, 'c');
  assert.equal(findVideoSlide([onPl('a')], 'p1', r), null);
});

test('resolve: a known playlist is itself, anything else is Main', () => {
  const m = mk();
  m.setPlaylists([...main('A'), { id: 'p1', name: 'Game day', items: [item('X')] }]);
  assert.equal(m.resolve('p1'), 'p1');
  assert.equal(m.resolve('pgone'), 'main');
  assert.equal(m.resolve('main'), 'main');
});

test('each playlist keeps its own place', () => {
  const m = mk();
  m.setPlaylists([...main('A', 'B'), { id: 'p1', name: 'Game day', items: [item('X'), item('Y')] }]);
  assert.equal(m.next('main')?.id, 'A');
  assert.equal(m.next('p1')?.id, 'X');
  assert.equal(m.next('main')?.id, 'B');
  assert.equal(m.next('p1')?.id, 'Y');
});

// --- Plan 3d: where a continuing video stopped ----------------------------------------------------
test('hold puts the video back as next and remembers where it stopped; it survives a reload', () => {
  const s = memStorage();
  const m = mk(s);
  m.setPlaylists(main('A', 'B', 'C'));
  const a = m.next('main')!;
  assert.equal(m.bookmark('main'), null);
  m.hold('main', a, 42);
  assert.equal(m.peek('main')?.id, 'A');
  assert.deepEqual(m.bookmark('main'), { videoId: 'A', file: 'A.webm', atSec: 42 });
  const m2 = mk(s);
  m2.setPlaylists(main('A', 'B', 'C'));
  assert.equal(m2.peek('main')?.id, 'A');
  assert.deepEqual(m2.bookmark('main'), { videoId: 'A', file: 'A.webm', atSec: 42 });
});

test('next keeps the bookmark; clearBookmark forgets it and leaves the cursor alone', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  m.hold('main', m.next('main')!, 42);
  assert.equal(m.next('main')?.id, 'A');
  assert.deepEqual(m.bookmark('main'), { videoId: 'A', file: 'A.webm', atSec: 42 }, 'still there while A plays again');
  m.clearBookmark('main');
  assert.equal(m.bookmark('main'), null);
  assert.equal(m.peek('main')?.id, 'B');
});

test('hold is ignored once Play now moved the cursor', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  const a = m.next('main')!;
  m.jumpTo('main', 'C');
  m.hold('main', a, 42);
  assert.equal(m.peek('main')?.id, 'C');
  assert.equal(m.bookmark('main'), null);
});

test('hold is ignored for a video next() did not just hand out', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  m.next('main');
  m.hold('main', item('B'), 42);
  assert.equal(m.peek('main')?.id, 'B');
  assert.equal(m.bookmark('main'), null);
});

test('Play now on that video drops its bookmark; Play now on another video keeps it', () => {
  const m = mk();
  m.setPlaylists(main('A', 'B', 'C'));
  m.hold('main', m.next('main')!, 42);
  m.jumpTo('main', 'B');
  assert.deepEqual(m.bookmark('main'), { videoId: 'A', file: 'A.webm', atSec: 42 });
  m.jumpTo('main', 'A');
  assert.equal(m.bookmark('main'), null);
});

test('each playlist keeps its own bookmark', () => {
  const m = mk();
  m.setPlaylists([...main('A', 'B'), { id: 'p1', name: 'Game day', items: [item('X'), item('Y')] }]);
  m.hold('main', m.next('main')!, 5);
  m.hold('p1', m.next('p1')!, 7);
  assert.equal(m.bookmark('main')?.videoId, 'A');
  assert.equal(m.bookmark('p1')?.atSec, 7);
  m.clearBookmark('p1');
  assert.equal(m.bookmark('main')?.atSec, 5);
});

test('a stored cursor from before bookmarks still loads; a damaged bookmark reads as none', () => {
  const s = memStorage();
  s.setItem('rotator.videoCursor', JSON.stringify({ main: { nextId: 'B', nextIndex: 1 }, p1: { nextId: 'X', nextIndex: 0, bookmark: { videoId: 'X', atSec: 'soon' } } }));
  const m = mk(s);
  m.setPlaylists([...main('A', 'B'), { id: 'p1', name: 'Game day', items: [item('X'), item('Y')] }]);
  assert.equal(m.peek('main')?.id, 'B');
  assert.equal(m.bookmark('main'), null);
  assert.equal(m.bookmark('p1'), null);
});

test('playing with a range reports every start (even the same video again) and gives its position', () => {
  const playing: (string | null)[] = [];
  let now = 1000;
  const m = createMedia({ serverUrl: 'http://srv', storage: null, onPlaying: (id) => playing.push(id), now: () => now });
  m.setPlaylists(main('A', 'B', 'C'));
  m.next('main');
  m.playing('A', { startSec: 10, endSec: 40, playlistId: 'main' });
  now += 5000;
  assert.deepEqual(m.videoStatus(), { id: 'A', posSec: 15, startSec: 10, endSec: 40, nextId: 'B' });
  now += 60_000;
  assert.equal(m.videoStatus()!.posSec, 40, 'never past the end');
  m.playing('A', { startSec: 10, endSec: 40, playlistId: 'main' });   // looped while paused
  assert.equal(m.videoStatus()!.posSec, 10);
  assert.deepEqual(playing, ['A', 'A']);
  m.playing(null);
  assert.equal(m.videoStatus(), null);
});
