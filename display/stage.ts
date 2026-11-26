import type { Logger } from './log.ts';
import type { MountedSlide, SlideContext, SlideModule } from './slide-api.ts';
import type { Prefs, SlideInstance } from '../shared/protocol.ts';

export const DEFAULT_FPS = 5;

interface Entry {
  inst: SlideInstance;
  section: HTMLElement;
  slide: MountedSlide | null;   // null when the type is unknown or mount threw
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

    for (const [id, e] of this.entries) {
      const next = instances.find((i) => i.id === id);
      if (!wanted.has(id) || (next && next.type !== e.inst.type)) this.unmount(id);
    }
    for (const inst of instances) {
      const e = this.entries.get(inst.id);
      if (!e) { this.mount(inst, prefs); continue; }
      const settingsKey = JSON.stringify(inst.settings);
      if (e.slide && (settingsKey !== e.settingsKey || prefsChanged)) {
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
    if (!e || !e.slide) {
      this.opts.log.error(`slide "${id}" cannot be shown (${e ? `type "${e.inst.type}" failed to mount` : 'not mounted'})`);
      return false;
    }
    if (this.shown !== id) this.deactivateCurrent();
    if (!this.guard(id, 'show', () => e.slide!.show())) return false;
    e.section.classList.add('active');
    this.shown = id;
    this.opts.setFps(e.slide.fps ?? DEFAULT_FPS);
    return true;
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
    const entry: Entry = { inst, section, slide: null, settingsKey: JSON.stringify(inst.settings) };
    this.entries.set(inst.id, entry);
    const mod = this.opts.registry.get(inst.type);
    if (!mod) { this.opts.log.error(`slide "${inst.id}": unknown slide type "${inst.type}"`); return; }
    this.guard(inst.id, 'mount', () => { entry.slide = mod.mount(section, this.opts.makeContext(inst, prefs)); });
  }

  private unmount(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    if (this.shown === id) { this.guard(id, 'hide', () => e.slide?.hide()); this.shown = undefined; }
    this.guard(id, 'destroy', () => e.slide?.destroy());
    e.section.remove();
    this.entries.delete(id);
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
