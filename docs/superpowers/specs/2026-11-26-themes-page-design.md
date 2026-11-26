# Themes page with live previews

**Status:** approved by Jon on 2026-11-26:
- "themes should get its own section instead of being under settings, and then background image should just be setting under each theme. We're designing around 'there will only ever be two themes' far too much"
- On previews: "1 for sure" (a live mini preview)

## Intent

Themes are becoming a growing set, not a two-way switch. The control page should present them that way:
- a page of theme cards, each showing what that theme actually looks like;
- each card owns its settings (the background image and its sliders).

Adding a third theme should need no control-page work.

## Goals

- **A "Themes" tab** (after Slides). It shows a responsive grid of cards: one column on a phone, more as the width
  allows. The layout works for any number of themes.
- **Each card has:**
  - a **live preview**: the real display, scaled into the card, in that theme with that theme's background. It
    cycles the enabled slides about every 6 s, with live sensor readings;
  - the theme's name and a one-line description;
  - an **Active** badge, or a **Use this theme** button;
  - the theme's **background** controls, moved from Settings: thumbnail, Upload/Replace, Remove with a styled
    confirm, and the brightness and blur sliders.
  - A save on a card refreshes that card's preview immediately.
- **Settings** keeps only the units, the clock format and the widget download.
- **Theme metadata** lives in one list, `shared/themes.ts`, as `{ id, name, description }`. A test keeps that list
  and the CSS in `display/main.css` in step. Every non-default theme has an `#app[data-theme="…"]` block, and no block
  exists without an entry.

## Non-goals

- Themes defined from the control page (colors, fonts). Themes stay code, CSS plus one list entry.
- Server API changes. The per-theme background API already handles any number of themes.

## Anti-goals

- A preview that registers as a display. It must not:
  - appear in the hub's clients;
  - send status, logs or sensor catalogs;
  - write the display's cached config to localStorage.
- Hardcoding two themes anywhere in the control page.
- A preview that drifts from the real display. It runs the same bundle, the same slides and the same CSS.

## Approaches (for the preview)

1. **Live mini preview (chosen).**
   - The display bundle gets a preview mode, served at `/display/thumb.html?theme=<id>`.
   - Each card shows it in a scaled iframe.
   - Always accurate, and a new theme gets a preview for free.
2. **Color swatches and the background thumbnail.** Cheap, but they don't show the layout differences (rings vs
   segmented bars).
3. **Screenshots saved in the repo.** These go stale whenever a slide changes, and contributors must regenerate them.

## Design

### Preview mode

The display runs in preview mode when the page sets `window.__rotatorThumb = { theme }`:
- **Config.** No WebSocket. It polls `GET /api/state` every 4 s and on a `postMessage({ t: 'refresh' })` from the
  parent page. It shows `config` with `prefs.theme` forced to the card's theme. Slides keep their order and
  settings, but each is shown for about 6 s. The config is never cached.
- **Sensors.** It polls `GET /api/sensors` (which overlays the LCD's latest values) every 5 s and serves values by
  id. If that catalog is empty, as on a fresh install, it uses the mock source so the preview isn't all dashes.
- **Logging.** The logger writes to the console only; nothing is sent to the server.
- **Server page.** `/display/thumb.html` is static. It sets the boot info and the preview flag, with the theme
  read from the query string, and loads `display.js`. The display validates the theme with `isTheme` and falls
  back to the default.

### Control page

- **Card preview.** An iframe at 1256×696, scaled with a CSS transform to the card's width.
  - `pointer-events: none`, and a `title` for accessibility.
  - Preview iframes are not lazy-loaded; there are only a few themes.
- **Tabs.** The tab bar takes any number of tabs: a grid with `grid-auto-flow: column`.

## Left to the builder

- Card visual details within the existing control page design language.
- Whether the active card sorts first. Default: no. The order follows `THEMES`.
