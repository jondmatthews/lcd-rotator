// LCD themes: one applies to every slide. The display sets #app[data-theme]; display/main.css holds each
// theme's variables, and slides add [data-layout="panels"] rules where the panels layout differs from the rings one.
export type Theme = 'instrument' | 'signal' | 'graphite' | 'mono' | 'slate' | 'daylight' | 'blueprint' | 'swiss' | 'glass'
  | 'editorial' | 'synthwave' | 'phosphor' | 'watch';

/**
 * The two layout families Clock and System stats are drawn in (#app[data-layout]): ring gauges with a day scale,
 * or framed panels with segmented bars. A theme styles its family through CSS variables (see display/main.css).
 */
export type ThemeLayout = 'rings' | 'panels';

/** Every theme, in the order the control page shows them. Adding one: an entry here plus its CSS block. */
export const THEMES: readonly { id: Theme; name: string; description: string; layout: ThemeLayout; tone?: 'light' }[] = [
  { id: 'instrument', name: 'Instrument', layout: 'rings', description: 'Quiet black with ring gauges and a day scale.' },
  { id: 'signal', name: 'Signal', layout: 'panels', description: 'HUD panels, segmented bars and a soft glow.' },
  { id: 'graphite', name: 'Graphite', layout: 'panels', description: 'Charcoal with hairline panels, thin line bars and very light numbers.' },
  { id: 'mono', name: 'Mono', layout: 'rings', description: 'Black and white with thin rings and one red-orange accent.' },
  { id: 'slate', name: 'Slate', layout: 'panels', description: 'Blue-grey rounded cards with bold numbers, like phone widgets.' },
  { id: 'daylight', name: 'Daylight', layout: 'rings', tone: 'light', description: 'A light theme: pale grey, ink-black type and one blue accent.' },
  { id: 'blueprint', name: 'Blueprint', layout: 'panels', description: 'Navy drawing grid, cyan lines, ruler-tick bars and monospace labels.' },
  { id: 'swiss', name: 'Swiss', layout: 'panels', description: 'Poster type: heavy white numbers, thick rules and signal red.' },
  { id: 'glass', name: 'Glass', layout: 'panels', description: 'Frosted panels over your background photo.' },
  { id: 'editorial', name: 'Editorial', layout: 'rings', description: 'Warm black with cream serif numbers and a touch of gold.' },
  { id: 'synthwave', name: 'Synthwave', layout: 'rings', description: 'An 80s neon night: striped sun, grid floor, magenta and cyan.' },
  { id: 'phosphor', name: 'Phosphor', layout: 'panels', description: 'A green-screen terminal with scanlines and block bars.' },
  { id: 'watch', name: 'Digital watch', layout: 'rings', tone: 'light', description: 'An 80s calculator watch: grey-green screen and 7-segment digits.' },
];

export const DEFAULT_THEME: Theme = 'instrument';

/** A theme's layout family (rings for anything unknown, like the default). */
export function themeLayout(t: unknown): ThemeLayout {
  return THEMES.find((x) => x.id === t)?.layout ?? 'rings';
}

/** Whether a theme is light or dark (for things drawn outside CSS variables, like map tiles). */
export function themeTone(t: unknown): 'dark' | 'light' {
  return THEMES.find((x) => x.id === t)?.tone ?? 'dark';
}

export function isTheme(v: unknown): v is Theme {
  return THEMES.some((t) => t.id === v);
}
