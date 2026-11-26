import type { BootPath } from '../shared/protocol.ts';

// A display running the cached bundle reloads when the hub says it's outdated. If the live bundle can't
// boot, the loader falls back to the cache again and the hub asks again: an endless reload loop.
// So a cached display honors at most one forced reload per window.
export const FORCED_RELOAD_KEY = 'rotator.lastForcedReload';
export const FORCED_RELOAD_WINDOW_MS = 10 * 60_000;

export function shouldReload(storage: Storage, bootPath: BootPath, now: number): boolean {
  let last = NaN;
  try { last = Number(storage.getItem(FORCED_RELOAD_KEY)); } catch { /* storage unavailable */ }
  if (bootPath === 'cached' && Number.isFinite(last) && last > 0 && now - last < FORCED_RELOAD_WINDOW_MS) return false;
  try { storage.setItem(FORCED_RELOAD_KEY, String(now)); } catch { /* storage unavailable */ }
  return true;
}
