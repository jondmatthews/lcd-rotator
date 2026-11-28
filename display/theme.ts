import { DEFAULT_THEME, isTheme, themeLayout, type Theme } from '../shared/themes.ts';

/**
 * A theme's backdrop: .decor sits under the background photo (a photo replaces it) and .decor-over above the
 * slides (scanlines); both are empty boxes each theme's CSS may draw in. Created once.
 */
function ensureDecor(app: HTMLElement): void {
  if (app.querySelector(':scope > .decor')) return;
  const doc = app.ownerDocument;
  const under = doc.createElement('div');
  under.className = 'decor';
  under.innerHTML = '<i class="decor-a"></i><i class="decor-b"></i>';
  const over = doc.createElement('div');
  over.className = 'decor-over';
  app.prepend(under);
  app.append(over);
}

/** Put the LCD theme on #app and its layout family on #app (display/main.css keys every theme's variables off them). Unknown → the default. */
export function applyTheme(app: HTMLElement, theme: unknown): Theme {
  const t = isTheme(theme) ? theme : DEFAULT_THEME;
  if (app.dataset.theme !== t) app.dataset.theme = t;
  const layout = themeLayout(t);
  if (app.dataset.layout !== layout) app.dataset.layout = layout;
  ensureDecor(app);
  return t;
}
