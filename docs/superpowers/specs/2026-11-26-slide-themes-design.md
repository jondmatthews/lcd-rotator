# Slide themes: Instrument and Signal

**Status:** approved by Jon on 2026-11-26 ("I'd want themes to apply to all slides for a consistent look, not per slide at least not yet")

## Intent

Jon wants both slide looks from the overnight design canvas (https://claude.ai/artifact/MhyGkzB9GorhtL1ic29Doi):
**A · Instrument** (already built on this branch) and **C · Signal**. He wants to switch between them from the control
page. A theme applies to **every slide at once**, so the LCD looks consistent.

## Goals

- A `theme` preference (`'instrument' | 'signal'`, default `'instrument'`), stored with the other prefs and changed
  from a "Theme" row on the control page's Settings. The LCD switches live, with no reload or remount.
- **Signal** follows the canvas's C artboards:
  - near-black blue background, cyan for machine values, orange for the outside world
  - condensed type (Bahnschrift, which ships with Windows), uppercase labels
  - corner brackets, segmented bars, a soft glow on the big numbers
- **Instrument** looks exactly as it does now on this branch.

## Non-goals

- A different theme per slide (maybe later; the same switch could then be set per slide).
- Theming the loader's fallback clock or the control page.
- Web fonts or remote images. Fonts are local only; on the Mac, screenshots fall back to the system font.

## Anti-goals

- Hardcoded hardware names. The Signal mockup's "RYZEN 9 9900X" / "RTX 4070 TI SUPER" becomes plain CPU/GPU.
- Animation. Both themes stay at 5 fps and nothing moves except values.
- A theme that makes contributing slides harder. A slide that uses the palette variables gets every theme for free.

## Approaches

1. **Variables plus per-theme CSS over one shared markup (chosen).**
   - The `#app` element carries `data-theme`; `display/main.css` defines each theme's variables.
   - Each slide's markup holds the pieces both looks need; its CSS shows and arranges them per theme.
   - A new theme is mostly CSS, and switching is instant.
2. **A separate render function per theme in each slide.** Each theme gets full freedom, but slide authors would
   have to write every theme, and switching means a remount.
3. **Variables only.** The simplest option, but Signal wouldn't really be Signal: no segmented bars and no bracket
   frames.

## Design

- **Protocol and prefs.** `shared/themes.ts` exports `THEMES` (id and display name) and `Theme`.
  - `Prefs.theme`; `normalizePrefs` maps a missing or unknown value to `'instrument'`.
  - The store validates it (an unknown theme is a 400), and the seed is `'instrument'`.
- **Display.** `applyConfig` sets `#app[data-theme]`. `main.css` holds the variables for each theme:
  - colors
  - `--font`
  - `--num-weight` (weight of the big numbers)
  - `--glow` (text-shadow on the big numbers)
- **System stats, Signal look.**
  - CPU and GPU become two bracket-framed panels, each with a label, the big temperature, a 20-cell load bar and
    the load %.
  - Coolant and pump move to a strip along the bottom with an orange top rule.
  - The rings are hidden. Cells are lit by `loadCells(value)`.
- **Clock & weather, Signal look.**
  - A header line: "Local time" on the left, and the weather location's name on the right when one is set.
  - The time sits in a bracket frame.
  - Weather is a bordered panel: an orange "Outside" label, icon and temperature in a row, the condition, a
    10-cell bar showing where now sits between today's low and high (`rangeCell`), then LO/HI.
  - The 24-hour scale becomes a plain progress bar.
- **Control page.** A "Theme" row on Settings with a segmented Instrument | Signal control, like the units rows.
- **Docs.** `slides/README.md` gains a "Themes" section: use the variables, and add `[data-theme="…"]` rules only
  for layout changes.

## Left to the builder

- Exact Signal values for spacing and sizes, within the canvas's C artboards.
- Text contrast is at least 4.5:1 on `--bg`.
