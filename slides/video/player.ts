// One visit of the video slide: play the next N playlist items, each in its play mode, then finish.
// Pure logic over a <video>-like element and an injected clock, so it can be tested without a browser.
import type { Scheduler } from '../../display/rotation.ts';
import type { Logger } from '../../display/log.ts';
import type { MediaApi } from '../../display/media.ts';
import type { PlayItem } from '../../shared/protocol.ts';

export interface VideoLike {
  currentTime: number;
  play(): Promise<void> | void;
  pause(): void;
  load(): void;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, cb: () => void): void;
  removeEventListener(type: string, cb: () => void): void;
}

export const STALL_MS = 8000;    // no progress this long (including the first load): skip the video
export const CHECK_MS = 500;
export const MAX_FAILS = 3;      // a visit gives up after this many failures in a row
const END_SLACK = 0.05;
export const RESUME_REWIND_SEC = 2;   // a continuing video picks up this much before where it stopped

/** Where an item starts and stops, in seconds. `maxSec` (the slide's Duration) caps how long it plays.
 *  `from`: a continuing video's bookmark; it starts RESUME_REWIND_SEC before it (never before its own start). */
export function playRange(item: PlayItem, rand: () => number, maxSec: number | null = null, from: number | null = null): { start: number; end: number } {
  const own = itemRange(item, rand);
  const r = from === null ? own : { start: Math.max(own.start, from - RESUME_REWIND_SEC), end: own.end };
  return maxSec !== null && maxSec > 0 ? { start: r.start, end: Math.min(r.end, r.start + maxSec) } : r;
}

const tenth = (t: number) => Math.round(t * 10) / 10;

function itemRange(item: PlayItem, rand: () => number): { start: number; end: number } {
  const d = item.durationSec;
  switch (item.mode) {
    case 'segment':
      return { start: item.startSec, end: Math.min(item.endSec ?? d, d) };
    case 'duration': {
      const start = item.random ? Math.round(rand() * Math.max(0, d - item.playSec) * 10) / 10 : item.startSec;
      return { start, end: Math.min(start + item.playSec, d) };
    }
    default:
      return { start: 0, end: d };
  }
}

export interface VisitOpts {
  video: VideoLike;
  sched: Scheduler;
  media: MediaApi;
  playlistId(): string;
  itemsPerVisit(): number;
  /** The longest one video plays, in seconds (the slide's Duration); null: no cap. */
  maxItemSec(): number | null;
  isPaused(): boolean;
  onDone(): void;
  log: Logger;
  rand?: () => number;
}

export class VisitPlayer {
  private o: VisitOpts;
  private active = false;
  private finishing = false;
  private item: PlayItem | null = null;
  private range = { start: 0, end: 0 };
  private pl = '';
  /** The item's own end, before the Duration cap. */
  private ownEnd = 0;
  /** A continuing video's bookmark it started from (null: from its start). */
  private from: number | null = null;
  /** Paused past the cap: playing on to its own end (Resume cuts it where it is). */
  private overrun = false;
  /** A continuing video got to its own end on this play (paused, it may be looping): nothing left to resume. */
  private reachedEnd = false;
  private played = 0;
  private fails = 0;
  private failed = new Set<string>();
  private timer: unknown = null;
  private lastTime = 0;
  private lastProgressAt = 0;
  private unsubscribe: (() => void) | null = null;
  private readonly onEnded = () => { if (this.live) this.itemEnded(true); };
  private readonly onError = () => { if (this.live) this.fail('error'); };

  constructor(o: VisitOpts) {
    this.o = o;
    o.video.addEventListener('ended', this.onEnded);
    o.video.addEventListener('error', this.onError);
  }

  private get live(): boolean { return this.active && !this.finishing && this.item !== null; }

  /** Begin a visit at the playlist's cursor. */
  start(): void {
    this.stopTimer();
    this.active = true;
    this.finishing = false;
    this.played = 0;
    this.fails = 0;
    this.failed.clear();
    this.unsubscribe?.();
    this.unsubscribe = this.o.media.onChange(() => this.playlistChanged());
    this.playNext();
  }

  /** "Play now": a fresh visit from the (moved) cursor. */
  restart(): void { this.start(); }

  /** Leave the screen: stop, and release the decoder so memory doesn't build up visit after visit. */
  stop(): void {
    const wasLive = this.live;
    const item = this.item;
    this.active = false;
    this.finishing = false;
    this.item = null;
    this.stopTimer();
    this.unsubscribe?.();
    this.unsubscribe = null;
    const v = this.o.video;
    if (wasLive && item?.resume && !this.reachedEnd) this.o.media.hold(this.pl, item, Math.max(tenth(v.currentTime), this.from ?? 0));   // hidden part-way
    v.pause();
    v.removeAttribute('src');
    v.load();
    this.o.media.playing(null);
  }

  private playNext(): void {
    if (!this.active || this.finishing) return;
    const items = this.o.media.items(this.o.playlistId());
    if (this.played >= this.o.itemsPerVisit()) { this.finish(); return; }
    if (!items.length || this.fails >= MAX_FAILS || this.failed.size >= items.length) { this.finishSoon(); return; }
    this.pl = this.o.playlistId();
    const item = this.o.media.next(this.pl)!;
    const rand = this.o.rand ?? Math.random;
    this.item = item;
    this.from = this.bookmarkFor(item, rand);
    this.overrun = false;
    this.reachedEnd = false;
    this.range = playRange(item, rand, this.o.maxItemSec(), this.from);
    this.ownEnd = playRange(item, rand).end;
    const v = this.o.video;
    v.setAttribute('src', `${this.o.media.url(item.file)}#t=${this.range.start}`);
    this.lastTime = v.currentTime;
    this.lastProgressAt = this.o.sched.now();
    this.startPlayback();
    this.report(this.range.start);
    this.schedule();
  }

  /** Tell the page what's playing: this item's range (to its own end while paused past the cap), from `atSec`. */
  private report(atSec: number): void {
    if (!this.item) return;
    this.o.media.playing(this.item.id, { startSec: this.range.start, endSec: this.overrun ? this.ownEnd : this.range.end, playlistId: this.pl, atSec });
  }

  /**
   * Skip video: on to the next one now (a continuing video forgets its place). It counts as played, so the last
   * video of a visit ends the visit, except while the rotation is paused: then the next video plays and loops,
   * as paused videos do (a visit can't end while paused, so ending it would leave nothing in charge).
   */
  skip(): void {
    if (!this.live) return;
    const item = this.item!;
    if (item.resume && this.o.media.bookmark(this.pl)?.videoId === item.id) this.o.media.clearBookmark(this.pl);
    if (!this.o.isPaused()) this.played++;
    this.fails = 0;
    this.playNext();
  }

  /** Where this item resumes from, if it continues across visits and its bookmark still fits. A bookmark for
   *  this video that no longer fits (re-converted, range changed, resume off) is dropped. */
  private bookmarkFor(item: PlayItem, rand: () => number): number | null {
    const b = this.o.media.bookmark(this.pl);
    if (!b || b.videoId !== item.id) return null;
    const own = playRange(item, rand);
    if (item.resume && b.file === item.file && b.atSec > own.start && b.atSec < own.end) return b.atSec;
    this.o.media.clearBookmark(this.pl);
    return null;
  }

  private startPlayback(): void {
    try { void Promise.resolve(this.o.video.play()).catch(() => { /* the stall check catches a video that won't start */ }); }
    catch { /* same */ }
  }

  private schedule(): void {
    this.stopTimer();
    this.timer = this.o.sched.setTimeout(() => { this.timer = null; this.tick(); }, CHECK_MS);
  }

  private tick(): void {
    if (!this.live) return;
    const now = this.o.sched.now();
    const t = this.o.video.currentTime;
    if (t > this.lastTime + 0.01) { this.lastTime = t; this.lastProgressAt = now; }
    else if (now - this.lastProgressAt >= STALL_MS) { this.fail('stalled'); return; }
    const end = this.overrun && this.o.isPaused() ? this.ownEnd : this.range.end;
    if (t >= end - END_SLACK) { this.itemEnded(); return; }
    this.schedule();
  }

  /** `atVideoEnd`: the element's ended event, so the cap can't have cut it off. */
  private itemEnded(atVideoEnd = false): void {
    const item = this.item!;
    const t = this.o.video.currentTime;
    const cut = item.resume && !this.reachedEnd && !atVideoEnd && this.range.end < this.ownEnd - END_SLACK && t < this.ownEnd - END_SLACK;
    if (cut && this.o.isPaused()) {
      // Paused rotation: a continuing video keeps going to its own end, then loops like any other.
      this.overrun = true;
      this.report(this.o.video.currentTime);
      this.schedule();
      return;
    }
    if (cut) {
      // Cut off by the Duration (or by Resume during an overrun): the playlist stays on it, and this visit ends here.
      this.o.media.hold(this.pl, item, tenth(Math.max(t, this.range.end)));
      this.finish();
      return;
    }
    if (item.resume) {
      this.reachedEnd = true;
      if (this.o.media.bookmark(this.pl)?.videoId === item.id) this.o.media.clearBookmark(this.pl);
    }
    if (this.o.isPaused()) {
      // Paused rotation: stay on this video, looping its range.
      const v = this.o.video;
      v.currentTime = this.range.start;
      this.report(this.range.start);
      this.lastTime = this.range.start;
      this.lastProgressAt = this.o.sched.now();
      this.startPlayback();
      this.schedule();
      return;
    }
    this.played++;
    this.fails = 0;
    this.playNext();
  }

  private fail(reason: string): void {
    const id = this.item?.id ?? null;
    this.o.log.warn(`video skipped (${reason})`, { videoId: id });
    this.fails++;
    if (id) this.failed.add(id);
    this.playNext();
  }

  private playlistChanged(): void {
    if (!this.live) return;
    const items = this.o.media.items(this.o.playlistId());
    if (!items.some((x) => x.id === this.item!.id)) this.playNext();   // deleted while playing: move on, not a failure
  }

  private finishSoon(): void {
    this.finishing = true;
    this.stopTimer();
    this.timer = this.o.sched.setTimeout(() => { this.timer = null; this.finish(); }, 0);
  }

  private finish(): void {
    this.stopTimer();
    if (!this.active) return;
    this.finishing = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.o.onDone();
  }

  private stopTimer(): void {
    if (this.timer !== null) { this.o.sched.clearTimeout(this.timer); this.timer = null; }
  }
}
