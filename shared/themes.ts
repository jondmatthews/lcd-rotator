// LCD themes: one applies to every slide. The display sets #app[data-theme]; display/main.css holds each
// theme's variables and slides add [data-theme="…"] rules only where the layout changes.
export type Theme = 'instrument' | 'signal';

/** Every theme, in the order the control page shows them. Adding one: an entry here plus its CSS block. */
export const THEMES: readonly { id: Theme; name: string; description: string }[] = [
  { id: 'instrument', name: 'Instrument', description: 'Quiet black with ring gauges and a day scale.' },
  { id: 'signal', name: 'Signal', description: 'HUD panels, segmented bars and a soft glow.' },
];

export const DEFAULT_THEME: Theme = 'instrument';

export function isTheme(v: unknown): v is Theme {
  return THEMES.some((t) => t.id === v);
}
