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

/** Where an item starts and stops, in seconds. `maxSec` (the slide's Duration) caps how long it plays. */
export function playRange(item: PlayItem, rand: () => number, maxSec: number | null = null): { start: number; end: number } {
  const r = itemRange(item, rand);
  return maxSec !== null && maxSec > 0 ? { start: r.start, end: Math.min(r.end, r.start + maxSec) } : r;
}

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
  private played = 0;
  private fails = 0;
  private failed = new Set<string>();
  private timer: unknown = null;
  private lastTime = 0;
  private lastProgressAt = 0;
  private unsubscribe: (() => void) | null = null;
  private readonly onEnded = () => { if (this.live) this.itemEnded(); };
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
    this.active = false;
    this.finishing = false;
    this.item = null;
    this.stopTimer();
    this.unsubscribe?.();
    this.unsubscribe = null;
    const v = this.o.video;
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
    const item = this.o.media.next(this.o.playlistId())!;
    this.item = item;
    this.range = playRange(item, this.o.rand ?? Math.random, this.o.maxItemSec());
    const v = this.o.video;
    v.setAttribute('src', `${this.o.media.url(item.file)}#t=${this.range.start}`);
    this.lastTime = v.currentTime;
    this.lastProgressAt = this.o.sched.now();
    this.startPlayback();
    this.o.media.playing(item.id);
    this.schedule();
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
    if (t >= this.range.end - END_SLACK) { this.itemEnded(); return; }
    this.schedule();
  }

  private itemEnded(): void {
    if (this.o.isPaused()) {
      // Paused rotation: stay on this video, looping its range.
      const v = this.o.video;
      v.currentTime = this.range.start;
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
