import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeScheduler } from '../../display/testing/fake-scheduler.ts';
import { createMedia } from '../../display/media.ts';
import { playRange, STALL_MS, VisitPlayer, type VideoLike } from './player.ts';
import type { PlayItem } from '../../shared/protocol.ts';

const item = (id: string, over: Partial<PlayItem> = {}): PlayItem => ({ id, title: id, file: `${id}.webm`, poster: `${id}.jpg`, durationSec: 10,
  mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false, resume: false, ...over });

class FakeVideo implements VideoLike {
  currentTime = 0;
  attrs = new Map<string, string>();
  loads = 0;
  plays = 0;
  private ls = new Map<string, Set<() => void>>();
  play() { this.plays++; return Promise.resolve(); }
  pause() {}
  load() { this.loads++; }
  setAttribute(n: string, v: string) { this.attrs.set(n, v); if (n === 'src') this.currentTime = Number(/#t=([\d.]+)/.exec(v)?.[1] ?? 0); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  addEventListener(t: string, cb: () => void) { if (!this.ls.has(t)) this.ls.set(t, new Set()); this.ls.get(t)!.add(cb); }
  removeEventListener(t: string, cb: () => void) { this.ls.get(t)?.delete(cb); }
  emit(t: string) { for (const cb of [...(this.ls.get(t) ?? [])]) cb(); }
  get src() { return this.attrs.get('src') ?? null; }
  get playingId() { return /\/media\/videos\/(\w+)\.webm/.exec(this.src ?? '')?.[1] ?? null; }
}

function setup(ids: (string | PlayItem)[], o: { itemsPerVisit?: number; paused?: boolean; maxItemSec?: number | null } = {}) {
  const sched = new FakeScheduler();
  const video = new FakeVideo();
  const playing: (string | null)[] = [];
  const media = createMedia({ serverUrl: 'http://srv', storage: null, onPlaying: (id) => playing.push(id) });
  media.setPlaylists([{ id: 'main', name: 'Main', items: ids.map((x) => (typeof x === 'string' ? item(x) : x)) }]);
  let done = 0;
  const warnings: unknown[] = [];
  let paused = o.paused ?? false;
  const player = new VisitPlayer({
    video, sched, media, playlistId: () => 'main', itemsPerVisit: () => o.itemsPerVisit ?? 1, maxItemSec: () => o.maxItemSec ?? null, isPaused: () => paused,
    onDone: () => { done++; }, log: { debug() {}, info() {}, warn: (m, d) => warnings.push([m, d]), error() {} }, rand: () => 0.5,
  });
  /** Let the video "play" for ms of wall time: currentTime advances with the clock. */
  const play = (ms: number, step = 100) => { for (let t = 0; t < ms; t += step) { video.currentTime += step / 1000; sched.advance(step); } };
  return { sched, video, media, player, playing, done: () => done, warnings, setPaused: (p: boolean) => { paused = p; }, play };
}

test('playRange covers the three modes', () => {
  assert.deepEqual(playRange(item('a', { durationSec: 100 }), () => 0), { start: 0, end: 100 });
  assert.deepEqual(playRange(item('a', { mode: 'segment', startSec: 5, endSec: 20, durationSec: 100 }), () => 0), { start: 5, end: 20 });
  assert.deepEqual(playRange(item('a', { mode: 'duration', startSec: 3, playSec: 4 }), () => 0), { start: 3, end: 7 });
  assert.deepEqual(playRange(item('a', { mode: 'duration', random: true, durationSec: 100, playSec: 20 }), () => 0.5), { start: 40, end: 60 });
  assert.deepEqual(playRange(item('a', { mode: 'duration', startSec: 0, playSec: 30, durationSec: 10 }), () => 0), { start: 0, end: 10 });
  assert.deepEqual(playRange(item('a', { mode: 'duration', random: true, playSec: 30, durationSec: 10 }), () => 0.9), { start: 0, end: 10 });
});

test('a visit plays N items in order, then calls done once; the next visit carries on', () => {
  const s = setup(['A', 'B', 'C'], { itemsPerVisit: 2 });
  s.player.start();
  assert.equal(s.video.playingId, 'A');
  assert.equal(s.video.attrs.get('src'), 'http://srv/media/videos/A.webm#t=0');
  s.play(10_100);
  assert.equal(s.video.playingId, 'B');
  assert.equal(s.done(), 0);
  s.play(10_100);
  assert.equal(s.done(), 1);
  s.play(5000);
  assert.equal(s.done(), 1, 'done only once');
  s.player.stop();
  s.player.start();
  assert.equal(s.video.playingId, 'C');
  assert.deepEqual(s.playing.filter((x) => x !== null), ['A', 'B', 'C']);
});

test('the ended event also finishes an item', () => {
  const s = setup(['A', 'B']);
  s.player.start();
  s.video.emit('ended');
  assert.equal(s.done(), 1);
});

test('a segment starts at its start and stops at its end', () => {
  const s = setup([item('A', { mode: 'segment', startSec: 2, endSec: 4 })]);
  s.player.start();
  assert.match(s.video.src!, /#t=2$/);
  s.play(1500);
  assert.equal(s.done(), 0);
  s.play(1000);
  assert.equal(s.done(), 1);
});

test('while paused, an item loops its range instead of moving on', () => {
  const s = setup([item('A', { mode: 'segment', startSec: 2, endSec: 4 }), 'B'], { paused: true });
  s.player.start();
  s.play(2600);
  assert.equal(s.done(), 0);
  assert.equal(s.video.playingId, 'A');
  assert.ok(s.video.currentTime < 3, `looped back to the start (${s.video.currentTime})`);
  s.setPaused(false);
  s.play(2100);
  assert.equal(s.done(), 1);
});

test('a video that stops making progress for 8 s is skipped and logged', () => {
  const s = setup(['A', 'B']);
  s.player.start();
  s.sched.advance(STALL_MS - 600);       // currentTime frozen
  assert.equal(s.video.playingId, 'A');
  s.sched.advance(1000);
  assert.equal(s.video.playingId, 'B');
  assert.equal(s.warnings.length, 1);
  assert.equal((s.warnings[0] as [string, { videoId: string }])[1].videoId, 'A');
  assert.equal(s.done(), 0);
});

test('an error skips to the next video', () => {
  const s = setup(['A', 'B']);
  s.player.start();
  s.video.emit('error');
  assert.equal(s.video.playingId, 'B');
});

test('every video failing: the visit ends after 3 failures and nothing keeps running', () => {
  const s = setup(['A', 'B', 'C', 'D', 'E']);
  s.player.start();
  for (let i = 0; i < 3; i++) s.video.emit('error');
  s.sched.advance(10);
  assert.equal(s.done(), 1);
  s.sched.advance(60_000);
  assert.equal(s.done(), 1);
  assert.equal(s.sched.pending, 0);
});

test('a playlist of 2 that both fail ends after 2', () => {
  const s = setup(['A', 'B']);
  s.player.start();
  s.video.emit('error');
  s.video.emit('error');
  s.sched.advance(10);
  assert.equal(s.done(), 1);
});

test('an empty playlist ends the visit on the next tick, not inside start()', () => {
  const s = setup([]);
  s.player.start();
  assert.equal(s.done(), 0);
  s.sched.advance(1);
  assert.equal(s.done(), 1);
});

test('stop releases the decoder and nothing fires afterwards', () => {
  const s = setup(['A']);
  s.player.start();
  s.player.stop();
  assert.equal(s.video.src, null);
  assert.equal(s.video.loads, 1);
  assert.equal(s.playing.at(-1), null);
  s.play(20_000);
  s.video.emit('ended');
  s.video.emit('error');
  assert.equal(s.done(), 0);
  assert.equal(s.sched.pending, 0);
});

test('the playing video deleted mid-play is skipped right away (not counted as a failure)', () => {
  const s = setup(['A', 'B', 'C']);
  s.player.start();
  s.play(1000);
  s.media.setPlaylists([{ id: 'main', name: 'Main', items: [item('B'), item('C')] }]);
  assert.equal(s.video.playingId, 'B');
  assert.equal(s.warnings.length, 0);
});

test('every video deleted mid-play: the visit ends', () => {
  const s = setup(['A']);
  s.player.start();
  s.media.setPlaylists([{ id: 'main', name: 'Main', items: [] }]);
  s.sched.advance(1);
  assert.equal(s.done(), 1);
});

test('restart (play now) starts a fresh visit at the cursor', () => {
  const s = setup(['A', 'B', 'C'], { itemsPerVisit: 1 });
  s.player.start();
  s.media.jumpTo('main', 'C');
  s.player.restart();
  assert.equal(s.video.playingId, 'C');
  s.play(10_100);
  assert.equal(s.done(), 1);
});

test('the slide\'s playlist deleted mid-play: it carries on with Main', () => {
  const sched = new FakeScheduler();
  const video = new FakeVideo();
  const media = createMedia({ serverUrl: 'http://srv', storage: null, onPlaying() {} });
  media.setPlaylists([{ id: 'main', name: 'Main', items: [item('M')] }, { id: 'p1', name: 'Game day', items: [item('X')] }]);
  const player = new VisitPlayer({
    video, sched, media, playlistId: () => media.resolve('p1'), itemsPerVisit: () => 1, maxItemSec: () => null, isPaused: () => false,
    onDone() {}, log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  player.start();
  assert.equal(video.playingId, 'X');
  media.setPlaylists([{ id: 'main', name: 'Main', items: [item('M')] }]);
  assert.equal(video.playingId, 'M');
});

test("the slide's Duration caps each video: a full video stops after that many seconds, then the next plays", () => {
  const s = setup([item('A', { durationSec: 100 }), item('B', { durationSec: 100 })], { itemsPerVisit: 2, maxItemSec: 4 });
  s.player.start();
  s.play(3500);
  assert.equal(s.video.playingId, 'A');
  s.play(1000);
  assert.equal(s.video.playingId, 'B', 'A stopped at 4 s');
  s.play(4500);
  assert.equal(s.done(), 1, 'B stopped at 4 s too, ending the visit');
});

test('the cap counts from where the video starts and never lengthens a shorter range', () => {
  assert.deepEqual(playRange(item('a', { mode: 'segment', startSec: 10, endSec: 60, durationSec: 100 }), () => 0, 20), { start: 10, end: 30 });
  assert.deepEqual(playRange(item('a', { mode: 'segment', startSec: 10, endSec: 15, durationSec: 100 }), () => 0, 20), { start: 10, end: 15 });
  assert.deepEqual(playRange(item('a', { durationSec: 100 }), () => 0, null), { start: 0, end: 100 });
});
