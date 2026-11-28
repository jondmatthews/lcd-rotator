// Display memory thresholds (see docs/superpowers/specs/2026-11-28-memory-thresholds-design.md). iCUE's browser
// rounds performance.memory, so these are coarse: a warning at 150 MB of JS heap (again every further 50 MB), and
// at 300 MB a reload at the next slide change, at most once an hour (remembered across the reload).
export const MEMORY_WARN_BYTES = 150_000_000;
export const MEMORY_WARN_STEP_BYTES = 50_000_000;
export const MEMORY_RELOAD_BYTES = 300_000_000;
export const MEMORY_RELOAD_WINDOW_MS = 60 * 60_000;
export const MEMORY_RELOAD_KEY = 'rotator.lastMemoryReload';

interface Log { info(msg: string, data?: unknown): void; warn(msg: string, data?: unknown): void }

export function createMemoryWatch(o: { storage: Storage; now: () => number; log: Log }) {
  let warnAt = MEMORY_WARN_BYTES;
  let due = false;
  let blockedSaid = false;
  const lastReload = (): number => {
    try { const v = Number(o.storage.getItem(MEMORY_RELOAD_KEY)); return Number.isFinite(v) ? v : 0; } catch { return 0; }
  };
  return {
    /** One reading of usedJSHeapSize (bytes). */
    check(used: number): void {
      if (used >= warnAt) {
        o.log.warn('memory high', { mb: Math.round(used / 1_000_000) });
        warnAt = used + MEMORY_WARN_STEP_BYTES;
      }
      const wasDue = due;
      due = used >= MEMORY_RELOAD_BYTES;
      if (due && !wasDue && o.now() - lastReload() >= MEMORY_RELOAD_WINDOW_MS) o.log.warn('memory too high: reloading at the next slide change');
    },
    /** At a slide change: true when the display should reload now (and it's recorded so it can't loop). */
    reloadDue(): boolean {
      if (!due) return false;
      if (o.now() - lastReload() < MEMORY_RELOAD_WINDOW_MS) {
        if (!blockedSaid) { blockedSaid = true; o.log.warn('memory too high, but the display reloaded for memory within the hour'); }
        return false;
      }
      blockedSaid = false;
      try { o.storage.setItem(MEMORY_RELOAD_KEY, String(o.now())); } catch { /* storage unavailable: still reload */ }
      return true;
    },
  };
}
