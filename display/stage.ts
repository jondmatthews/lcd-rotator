import type { Logger } from './log.ts';
import type { MountedSlide, SlideContext, SlideModule } from './slide-api.ts';
import type { Prefs, SlideInstance } from '../shared/protocol.ts';

export const DEFAULT_FPS = 5;

interface Entry {
  inst: SlideInstance;
  section: HTMLElement;
  slide: MountedSlide | null;   // null when the type is unknown or mount threw
  failure: { reason: string; err?: unknown } | null;
  settingsKey: string;
}

interface StageOpts {
  root: HTMLElement;
  registry: Map<string, SlideModule>;
  makeContext(inst: SlideInstance, prefs: Prefs): SlideContext;
  setFps(fps: number): void;
  log: Logger;
}

// Owns the DOM: one <section> per slide instance, crossfaded by toggling `active`.
// A slide that fails never takes the stage down; it just reports false from show().
export class Stage {
  private opts: StageOpts;
  private entries = new Map<string, Entry>();
  private prefsKey = '';
  private shown: string | null | undefined = undefined;  // undefined = nothing yet; null = the "nothing" card
  private nothing: HTMLElement;
  private nothingTimer: number | undefined;
  private broken = new Set<string>();     // slides known not to show (mount failed or show threw)
  private reported = new Set<string>();   // slides already logged as broken for the current config

  constructor(opts: StageOpts) {
    this.opts = opts;
    opts.root.classList.add('stage');
    this.nothing = this.doc.createElement('div');
    this.nothing.id = 'nothing';
    this.nothing.innerHTML = '<div class="nothing-time"></div><div class="nothing-msg">No slides enabled</div>';
    opts.root.appendChild(this.nothing);
  }

  private get doc(): Document { return this.opts.root.ownerDocument; }
  // Timers come from the page's own window so the stage works in any document (and tests can close it).
  private get win(): Window { return this.doc.defaultView ?? window; }

  get mountedIds(): string[] {
    return [...this.entries.values()].filter((e) => e.slide).map((e) => e.inst.id);
  }

  sync(instances: SlideInstance[], prefs: Prefs): void {
    const prefsKey = JSON.stringify(prefs);
    const prefsChanged = prefsKey !== this.prefsKey;
    this.prefsKey = prefsKey;
    const wanted = new Set(instances.map((i) => i.id));
    this.reported.clear();

    for (const [id, e] of this.entries) {
      const next = instances.find((i) => i.id === id);
      if (!wanted.has(id) || (next && next.type !== e.inst.type)) this.unmount(id);
    }
    for (const inst of instances) {
      const e = this.entries.get(inst.id);
      if (!e) { this.mount(inst, prefs); continue; }
      const settingsKey = JSON.stringify(inst.settings);
      const changed = settingsKey !== e.settingsKey || prefsChanged;
      if (changed && !e.slide) { this.unmount(inst.id); this.mount(inst, prefs); continue; }   // retry a failed mount
      if (changed && e.slide) {
        this.broken.delete(inst.id);
        this.guard(inst.id, 'update', () => e.slide!.update(inst.settings, prefs));
      }
      e.inst = inst;
      e.settingsKey = settingsKey;
      this.opts.root.appendChild(e.section);   // keep DOM order = config order
    }
  }

  show(id: string | null): boolean {
    if (id === null) {
      this.deactivateCurrent();
      this.shown = null;
      this.nothing.classList.add('active');
      this.tickNothing();
      this.nothingTimer = this.win.setInterval(() => this.tickNothing(), 10_000);
      this.opts.setFps(DEFAULT_FPS);
      return true;
    }
    const e = this.entries.get(id);
    if (!e || !e.slide) return this.fail(id, e?.failure ?? { reason: 'not mounted' });
    let err: unknown;
    try { e.slide.show(); } catch (x) { err = x; }
    if (err !== undefined) return this.fail(id, { reason: 'threw in show', err });
    if (this.shown !== id) this.deactivateCurrent();
    e.section.classList.add('active');
    this.shown = id;
    this.opts.setFps(e.slide.fps ?? DEFAULT_FPS);
    return true;
  }

  /** Skip within the slide on screen; false when it has nothing to skip. */
  skip(): boolean {
    const id = this.shown;
    const e = typeof id === 'string' ? this.entries.get(id) : undefined;
    const slide = e?.slide;
    if (!slide?.skip || typeof id !== 'string') return false;
    return this.guard(id, 'skip', () => slide.skip!());
  }

  /** true when every slide in the current config is known to be unshowable */
  allFailed(): boolean {
    return this.entries.size > 0 && [...this.entries.keys()].every((id) => this.broken.has(id));
  }

  // A slide that can't be shown is logged once per config. The screen keeps a working slide if one is
  // up; otherwise it falls back to the "nothing" card so it is never blank.
  private fail(id: string, failure: { reason: string; err?: unknown }): false {
    this.broken.add(id);
    if (!this.reported.has(id)) {
      this.reported.add(id);
      const type = this.entries.get(id)?.inst.type;
      this.opts.log.error(`slide "${id}"${type ? ` (type "${type}")` : ''} cannot be shown: ${failure.reason}`, failure.err);
    }
    const cur = typeof this.shown === 'string' ? this.entries.get(this.shown) : undefined;
    const working = cur?.slide && !this.broken.has(cur.inst.id);
    if (!working && this.shown !== null) this.show(null);
    return false;
  }

  selfTimed(id: string): boolean {
    return this.entries.get(id)?.slide?.selfTimed === true;
  }

  private mount(inst: SlideInstance, prefs: Prefs): void {
    const section = this.doc.createElement('section');
    section.className = 'slide';
    section.dataset.slideId = inst.id;
    section.dataset.slideType = inst.type;
    this.opts.root.appendChild(section);
    const entry: Entry = { inst, section, slide: null, failure: null, settingsKey: JSON.stringify(inst.settings) };
    this.entries.set(inst.id, entry);
    this.broken.delete(inst.id);
    const mod = this.opts.registry.get(inst.type);
    if (!mod) { entry.failure = { reason: `unknown slide type "${inst.type}"` }; this.broken.add(inst.id); return; }
    try {
      entry.slide = mod.mount(section, this.opts.makeContext(inst, prefs));
    } catch (err) {
      entry.failure = { reason: 'threw in mount', err };
      this.broken.add(inst.id);
    }
  }

  private unmount(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    if (this.shown === id) { this.guard(id, 'hide', () => e.slide?.hide()); this.shown = undefined; }
    this.guard(id, 'destroy', () => e.slide?.destroy());
    e.section.remove();
    this.entries.delete(id);
    this.broken.delete(id);
  }

  private deactivateCurrent(): void {
    if (this.shown === null) {
      this.nothing.classList.remove('active');
      this.win.clearInterval(this.nothingTimer);
    } else if (this.shown !== undefined) {
      const prev = this.entries.get(this.shown);
      if (prev) {
        prev.section.classList.remove('active');
        this.guard(prev.inst.id, 'hide', () => prev.slide?.hide());
      }
    }
    this.shown = undefined;
  }

  private tickNothing(): void {
    const t = this.nothing.querySelector('.nothing-time');
    if (t) t.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  private guard(id: string, what: string, fn: () => void): boolean {
    try { fn(); return true; } catch (err) {
      this.opts.log.error(`slide "${id}" threw in ${what}`, err);
      return false;
    }
  }
}
