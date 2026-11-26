import { DEFAULT_THEME, isTheme, type Theme } from '../shared/themes.ts';

/** Put the LCD theme on #app (display/main.css keys every theme's variables off it). Unknown → the default. */
export function applyTheme(app: HTMLElement, theme: unknown): Theme {
  const t = isTheme(theme) ? theme : DEFAULT_THEME;
  if (app.dataset.theme !== t) app.dataset.theme = t;
  return t;
}
