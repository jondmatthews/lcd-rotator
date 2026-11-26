// Preview mode for the control page's theme cards (/display/thumb.html?theme=<id>): the real display, shown in a
// small iframe, in one theme. It reads config and sensors over GET and never connects as a display, logs to the
// server or caches anything; see display/main.ts.
import type { DisplayConfig } from '../shared/protocol.ts';
import { DEFAULT_THEME, isTheme } from '../shared/themes.ts';

export const THUMB_SLIDE_MS = 6000;
export const THUMB_CONFIG_EVERY_MS = 4000;

/** The page's preview flag (set by /display/thumb.html), or null for a normal display. */
export function readThumbFlag(win: { __rotatorThumb?: unknown }): { theme: unknown } | null {
  const f = win.__rotatorThumb;
  return typeof f === 'object' && f !== null ? { theme: (f as { theme?: unknown }).theme } : null;
}

/** The live config as the card should show it: its own theme, and a short dwell so a card cycles quickly. */
export function thumbConfig(config: DisplayConfig, theme: unknown): DisplayConfig {
  return {
    ...config,
    prefs: { ...config.prefs, theme: isTheme(theme) ? theme : DEFAULT_THEME },
    slides: config.slides.map((s) => ({ ...s, durationSec: THUMB_SLIDE_MS / 1000 })),
  };
}
