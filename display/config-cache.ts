import type { DisplayConfig } from '../shared/protocol.ts';

export const CONFIG_KEY = 'rotator.config';

export function loadCachedConfig(storage: Storage): DisplayConfig | null {
  try {
    const raw = storage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as Partial<DisplayConfig>;
    if (typeof c.version !== 'number' || !Array.isArray(c.slides) || typeof c.prefs !== 'object' || c.prefs === null) return null;
    return c as DisplayConfig;
  } catch {
    return null;
  }
}

export function saveCachedConfig(storage: Storage, c: DisplayConfig): void {
  try { storage.setItem(CONFIG_KEY, JSON.stringify(c)); } catch { /* quota or disabled storage: keep running */ }
}
