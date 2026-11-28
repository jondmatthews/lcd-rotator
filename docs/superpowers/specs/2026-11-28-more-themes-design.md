# Eleven more LCD themes — Design

Date: 2026-11-28
Status: approved 2026-11-28. Jon was shown mockups of eleven directions (`.superpowers/brainstorm/`), said he liked
Blueprint, Glass, Synthwave and Phosphor, then: "ship them all it's easy to delete later". So all eleven ship.

## Intent

More looks for the LCD in the spirit Jon asked for ("I like clean modern lines", "I'm ok with some
experimentation", "what about a retro 80s theme?"). Cheap to add and to remove later.

## The themes (id · name · what makes it)

| id | Name | Palette / type | Backdrop | Gauges (Clock, System stats) |
|---|---|---|---|---|
| graphite | Graphite | charcoal, mint + amber, very light numerals | hairline frame | panels: hairline borders, thin line bars |
| mono | Mono | black/white/grey, one red-orange accent | none | rings: thin white strokes |
| slate | Slate | blue-grey, periwinkle + coral, bold numerals | none | panels: rounded cards, pill bars |
| daylight | Daylight | light grey + ink, one blue accent | none | rings (light) |
| blueprint | Blueprint | navy, cyan lines, monospace labels | faint drawing grid | panels: thin ruler-tick bars |
| swiss | Swiss | black, heavy white type, signal red | none | panels: thick top rule, solid bars |
| glass | Glass | white on the background photo | a soft gradient when there is no photo | panels: frosted (blurred) |
| editorial | Editorial | warm black, cream serif numerals (Sitka), gold | none | rings: hairline |
| synthwave | Synthwave | purple night, magenta + cyan neon, italic numerals | striped sun and grid floor (dimmed) | rings: neon |
| phosphor | Phosphor | green CRT text, monospace | scanlines + vignette over everything | panels: block bars |
| watch | Digital watch | grey-green LCD, 7-segment numerals (DSEG7, OFL) | printed bezel | rings (dark on light) |

## How it's built

- **Theme metadata** (`shared/themes.ts`): each theme gains `layout: 'rings' | 'panels'`. The display sets
  `#app[data-layout]` next to `data-theme`. Instrument is `rings`, Signal is `panels`.
- **Slides key layouts, not theme names**: Clock and System stats change `[data-theme="signal"]` to
  `[data-layout="panels"]`. Signal's flourishes become variables any theme can set (brackets, panel
  background/border/radius/blur, bar cell size/gap/radius, ring width, label font/case/spacing, number font/style).
  Defaults reproduce Instrument and Signal exactly.
- **Backdrop**: a `.decor` layer under the background photo (a photo replaces a theme's backdrop) and a
  `.decor-over` layer above the slides (Phosphor's scanlines), both pointer-events none and static (no animation).
- **Digital watch font**: DSEG7 Classic (SIL OFL 1.1), inlined into the display bundle as a data URL so the
  widget (a `file://` page) never loads a file from elsewhere. Only that theme uses it.
- **Themes page**: 13 live previews would run 13 copies of the display. A preview runs only while its card is
  on screen (IntersectionObserver; without one, it loads as today).

## Constraints

- Text colours (fg, muted, faint) at least 4.5:1 on each theme's `--bg` (tested from main.css).
- Instrument and Signal look exactly as before.
- No external requests; fonts are Windows fonts or inlined.
- Full-screen media slides (video, photo, camera, NASA, ambient) keep their own black.

## Approaches

1. Theme kit: variables + layout family + backdrop layers (chosen): every slide gets the look, two slides get
   gauge styles, each new theme is mostly a CSS block.
2. Palette only: cheapest, but loses what made each mockup distinctive (grid, sun, scanlines, frosted panels).
3. Bespoke per-slide variants for every theme: 11 × 12 variants; far too much for "easy to delete later".

## Left to the builder

Exact colours and sizes (within the mockups), which slide elements count as panels, decor dimming.
