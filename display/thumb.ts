// Preview mode for the control page's theme cards (/display/thumb.html?theme=<id>): the real display, shown in a
// small iframe, in one theme. It reads config and sensors over GET and never connects as a display, logs to the
// server or caches anything; see display/main.ts.
import type { DisplayConfig, SensorInfo } from '../shared/protocol.ts';
import { effectiveMap } from '../shared/sensor-roles.ts';
import { DEFAULT_THEME, isTheme } from '../shared/themes.ts';
import type { SensorSource } from './sensors.ts';

export const THUMB_SLIDE_MS = 6000;
export const THUMB_CONFIG_EVERY_MS = 4000;

/**
 * The page's preview flag (set by /display/thumb.html), or null for a normal display. follow: the Now page's
 * live preview, which shows whatever slide the LCD is on in the LCD's own theme.
 */
export function readThumbFlag(win: { __rotatorThumb?: unknown }): { theme: unknown; follow: boolean } | null {
  const f = win.__rotatorThumb;
  return typeof f === 'object' && f !== null ? { theme: (f as { theme?: unknown }).theme, follow: (f as { follow?: unknown }).follow === true } : null;
}

/**
 * The live config as the card should show it: its own theme, a short dwell so a card cycles quickly, and any
 * sensor role the LCD hasn't assigned filled from the catalog the preview is reading (on a fresh install that's
 * the mock, so the card shows readings instead of dashes).
 */
export function thumbConfig(config: DisplayConfig, theme: unknown, catalog: SensorInfo[] = [], follow = false): DisplayConfig {
  if (follow) return { ...config, sensorMap: effectiveMap(config.sensorMap, catalog) };
  return {
    ...config,
    prefs: { ...config.prefs, theme: isTheme(theme) ? theme : DEFAULT_THEME },
    slides: config.slides.map((s) => ({ ...s, durationSec: THUMB_SLIDE_MS / 1000 })),
    sensorMap: effectiveMap(config.sensorMap, catalog),
  };
}

/**
 * Which readings a preview shows: the server's (the LCD's catalog) once it has one, the mock until then.
 * refresh() re-checks and says whether the source or the set of sensors changed.
 */
export function createThumbSensors(server: SensorSource, makeMock: () => SensorSource) {
  let mock: SensorSource | null = null;
  let current: SensorSource | null = null;
  let catalog: SensorInfo[] = [];
  const ids = (list: SensorInfo[]) => list.map((x) => x.id).join('\n');
  return {
    get source() { return current; },
    get catalog() { return catalog; },
    async refresh(): Promise<boolean> {
      const fromServer = await server.list();
      const next = fromServer.length ? server : (mock ??= makeMock());
      const nextCatalog = next === server ? fromServer : await next.list();
      const changed = next !== current || ids(nextCatalog) !== ids(catalog);
      current = next;
      catalog = nextCatalog;
      return changed;
    },
  };
}
