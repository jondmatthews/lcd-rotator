// Pure rotation state machine: decides which slide is on screen and when it changes.
// No DOM and no globals; time comes from the injected Scheduler.

export interface Scheduler {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
}
export interface RotationSlide { id: string; durationMs: number; selfTimed: boolean }
export const SELF_TIMED_CAP_MS = 600_000;
/** A lone self-timed slide that finishes sooner than this waits it out before showing itself again. */
export const MIN_SELF_VISIT_MS = 3000;
const MAX_TIMER_MS = 2 ** 31 - 1;   // browsers fire longer setTimeout delays immediately

export class Rotation {
  private sched: Scheduler;
  private onShow: (id: string | null) => void;
  private slides: RotationSlide[] = [];
  private index = -1;
  private started = false;
  private isPaused = false;
  private timer: unknown = null;
  private interruptTimer: unknown = null;
  private returnTo: string | null = null;   // set while an interrupt is holding
  private interruptId: string | null = null;
  private shownNull = false;
  private shownAt = 0;
  private pendingDone: string | null = null;   // a self-timed slide finished while paused: move on at resume

  constructor(sched: Scheduler, onShow: (id: string | null) => void) {
    this.sched = sched;
    this.onShow = onShow;
  }

  get current(): string | null {
    if (this.interruptId !== null) return this.interruptId;
    return this.slides[this.index]?.id ?? null;
  }
  get paused(): boolean { return this.isPaused; }

  setSlides(slides: RotationSlide[]): void {
    const cur = this.slides[this.index]?.id ?? null;
    this.slides = slides.slice();
    if (!this.started) { this.index = slides.length ? 0 : -1; return; }

    if (this.interruptId !== null) {
      const findReturn = () => (this.returnTo === null ? -1 : this.slides.findIndex((s) => s.id === this.returnTo));
      if (this.slides.some((s) => s.id === this.interruptId)) {
        // Still holding: just keep the return position valid. Never switch the screen mid-hold.
        const i = findReturn();
        this.index = i >= 0 ? i : Math.min(Math.max(this.index, 0), this.slides.length - 1);
        return;
      }
      // The interrupt's slide is gone: return right away instead of holding a blank screen.
      const i = findReturn();
      this.endInterrupt();
      if (!this.slides.length) { this.showIndex(-1); return; }
      this.showIndex(i >= 0 ? i : Math.min(Math.max(this.index, 0), this.slides.length - 1));
      return;
    }

    const keep = cur === null ? -1 : this.slides.findIndex((s) => s.id === cur);
    if (keep >= 0) { this.index = keep; return; }   // current survives: leave its timer alone
    if (!this.slides.length) { this.showIndex(-1); return; }
    this.showIndex(Math.min(Math.max(this.index, 0), this.slides.length - 1));
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.showIndex(this.slides.length ? 0 : -1);
  }

  pause(): void {
    this.isPaused = true;
    this.clearTimer();
  }

  resume(): void {
    if (!this.isPaused) return;
    this.isPaused = false;
    if (this.interruptId !== null) return;
    const finished = this.pendingDone !== null && this.pendingDone === this.slides[this.index]?.id;
    this.pendingDone = null;
    if (finished) this.step(1);
    else this.armTimer();
  }

  next(): void { this.step(1); }
  prev(): void { this.step(-1); }

  goto(id: string): void {
    const i = this.slides.findIndex((s) => s.id === id);
    if (i < 0) return;
    this.endInterrupt();
    this.showIndex(i);
  }

  interrupt(id: string, holdMs: number): void {
    if (!this.slides.some((s) => s.id === id)) return;
    if (this.returnTo === null) this.returnTo = this.slides[this.index]?.id ?? null;
    this.clearTimer();
    if (this.interruptTimer !== null) this.sched.clearTimeout(this.interruptTimer);
    this.interruptId = id;
    this.onShow(id);
    this.interruptTimer = this.sched.setTimeout(() => {
      const back = this.returnTo;
      this.endInterrupt();
      const i = back === null ? -1 : this.slides.findIndex((s) => s.id === back);
      this.showIndex(i >= 0 ? i : Math.min(Math.max(this.index, 0), this.slides.length - 1));
    }, Math.min(holdMs, MAX_TIMER_MS));
  }

  done(id: string): void {
    if (this.interruptId !== null) return;
    const cur = this.slides[this.index];
    if (!cur || cur.id !== id || !cur.selfTimed) return;
    if (this.isPaused) { this.pendingDone = id; return; }
    // Alone in the rotation and finished almost at once (nothing to play): don't re-show in a tight loop.
    const early = MIN_SELF_VISIT_MS - (this.sched.now() - this.shownAt);
    if (this.slides.length === 1 && early > 0) {
      this.clearTimer();
      this.pendingDone = id;   // a pause during the wait still moves on at resume
      this.timer = this.sched.setTimeout(() => { this.timer = null; this.step(1); }, early);
      return;
    }
    this.step(1);
  }

  private step(dir: 1 | -1): void {
    if (!this.started || !this.slides.length) return;
    this.endInterrupt();
    const n = this.slides.length;
    this.showIndex((((this.index + dir) % n) + n) % n);
  }

  private showIndex(i: number): void {
    this.clearTimer();
    this.index = i;
    if (i < 0) {
      if (!this.shownNull) { this.shownNull = true; this.onShow(null); }
      return;
    }
    this.shownNull = false;
    this.pendingDone = null;
    this.shownAt = this.sched.now();
    this.onShow(this.slides[i]!.id);
    this.armTimer();
  }

  private armTimer(): void {
    this.clearTimer();
    const s = this.slides[this.index];
    if (!s || this.isPaused) return;
    const ms = Math.min(s.selfTimed ? SELF_TIMED_CAP_MS : s.durationMs, MAX_TIMER_MS);
    this.timer = this.sched.setTimeout(() => { this.timer = null; this.step(1); }, ms);
  }

  private clearTimer(): void {
    if (this.timer !== null) { this.sched.clearTimeout(this.timer); this.timer = null; }
  }

  private endInterrupt(): void {
    if (this.interruptTimer !== null) { this.sched.clearTimeout(this.interruptTimer); this.interruptTimer = null; }
    this.interruptId = null;
    this.returnTo = null;
  }
}
