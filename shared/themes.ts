// LCD themes: one applies to every slide. The display sets #app[data-theme]; display/main.css holds each
// theme's variables and slides add [data-theme="…"] rules only where the layout changes.
export type Theme = 'instrument' | 'signal';

export const THEMES: readonly { id: Theme; name: string }[] = [
  { id: 'instrument', name: 'Instrument' },
  { id: 'signal', name: 'Signal' },
];

export const DEFAULT_THEME: Theme = 'instrument';

export function isTheme(v: unknown): v is Theme {
  return THEMES.some((t) => t.id === v);
}
