# Slide Themes (Instrument + Signal) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One LCD-wide theme preference, Instrument (default) or Signal, set from the control page, that restyles every slide live.

**Architecture:** `#app[data-theme]` selects a block of CSS variables in `display/main.css`. Each slide's markup carries the elements both looks need, and per-theme rules in its CSS string show and arrange them. The theme lives in `Prefs` next to units and the clock format, so it flows through the existing store → hub → display path.

**Tech Stack:** Node 26 (type stripping, `node --test`), happy-dom, Preact+htm, esbuild, puppeteer-core for screenshots.

**Spec:** `docs/superpowers/specs/2026-11-26-slide-themes-design.md`. The Signal look comes from the canvas artboards `project/C-clock.dc.html` and `project/C-stats.dc.html` at https://claude.ai/artifact/MhyGkzB9GorhtL1ic29Doi.

## Global Constraints

- Theme ids: `'instrument'` (default) and `'signal'`. Display names: "Instrument" and "Signal".
- No web fonts or remote assets. Signal's font stack is `"Bahnschrift SemiCondensed", Bahnschrift, "Segoe UI", system-ui, sans-serif`.
- No animation. Slide `fps` stays 5.
- All text is at least 4.5:1 contrast on its theme's `--bg`.
- No `alert`/`confirm`/`prompt` (`control/no-popups.test.ts` enforces it).
- No hardcoded hardware names. Labels are "CPU" and "GPU".
- Instrument renders exactly as it does at `829f7e5`, apart from the hidden Signal-only elements.
- Commits are signed: `SSH_AUTH_SOCK=~/.ssh/agent.sock git commit …`.

## Review Focus

1. **Configs saved before themes existed.** A config cached or stored without `theme` must come out as `'instrument'`, never `undefined`.
2. **Unknown theme.** `PATCH /api/prefs {theme:'neon'}` returns 400 and stored prefs don't change. A display that receives an unknown theme falls back to Instrument.
3. **Live switch.** Changing the theme while a slide is showing restyles it in place, with values intact and no remount.
4. **Missing data in Signal.**
   - An unmapped load shows all 20 cells off and a dim "—".
   - Weather with `high === low`, or now outside the low–high range, clamps to a valid cell.
5. **No location in Signal.** The weather panel is hidden, the location slot in the header is empty, and the time frame spans the width.

---

### Task 1: Theme preference end to end (shared, store, HTTP)

**Files:**
- Create: `shared/themes.ts`
- Modify: `shared/protocol.ts` (`Prefs`, `normalizePrefs`), `server/store.ts` (`SEED_PREFS`, `validatePrefs`)
- Test: `shared/protocol.test.ts`, `server/store.test.ts`, `server/http.test.ts`. Existing `deepEqual` prefs expectations gain `theme: 'instrument'`.

**Interfaces:**
- Produces:
  - `export const THEMES: readonly { id: Theme; name: string }[]`, `export type Theme = 'instrument' | 'signal'`, `export function isTheme(v: unknown): v is Theme` in `shared/themes.ts`
  - `Prefs.theme: Theme`

- [ ] **Step 1: Write the failing tests**
  - protocol:
    - `normalizePrefs(undefined).theme === 'instrument'`
    - `normalizePrefs({theme:'signal'}).theme === 'signal'`
    - `normalizePrefs({theme:'neon'}).theme === 'instrument'`
  - store:
    - a fresh store's prefs `deepEqual {sensorUnits:'C', weatherUnits:'C', clock24h:false, theme:'instrument'}`
    - `patchPrefs({theme:'signal'}).prefs.theme === 'signal'`, and it survives a reopen
    - `patchPrefs({theme:'neon'})` throws `StoreError`, and prefs are unchanged
    - a legacy prefs row `{units:'F', clock24h:true}` reads back with `theme:'instrument'`
  - http: `PATCH /api/prefs {theme:'neon'}` → 400; `{theme:'signal'}` → 200 with `prefs.theme === 'signal'`.
- [ ] **Step 2: Run `npm test`.** Expected: the new assertions FAIL (theme undefined).
- [ ] **Step 3: Implement.** `shared/themes.ts`; `Prefs.theme`; `normalizePrefs` uses `isTheme(p.theme) ? p.theme : 'instrument'`; `validatePrefs` rejects a non-theme with `StoreError('theme must be one of instrument, signal')` and returns `theme`; the seed gets `theme:'instrument'`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: all pass, tsc clean.
- [ ] **Step 5: Commit** `feat: theme preference (instrument | signal)`.

### Task 2: The display applies the theme, plus Signal's variables

**Files:**
- Create: `display/theme.ts`, `display/theme.test.ts`
- Modify: `display/main.ts` (`applyConfig`), `display/main.css`

**Interfaces:**
- Consumes: `Theme`, `isTheme` (Task 1).
- Produces: `export function applyTheme(app: HTMLElement, theme: unknown): Theme`. It sets `app.dataset.theme` (unknown values become `'instrument'`) and returns the applied theme.
- CSS variables both themes define, for later tasks to use: `--bg --fg --muted --faint --rule --track --tick --tick-major --load --warm --font --num-weight --glow --cell-off`.

- [ ] **Step 1: Write the failing test.** In `display/theme.test.ts`, on a happy-dom div:
  - `applyTheme(el,'signal')` → `el.dataset.theme === 'signal'`, returns `'signal'`
  - `applyTheme(el,'neon')` → `'instrument'`
  - `applyTheme(el, undefined)` → `'instrument'`
- [ ] **Step 2: Run `node --test display/theme.test.ts`.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `applyTheme`, and call it at the top of `applyConfig` on the `#app` element.
- [ ] **Step 4: Update `display/main.css`.**
  - Move `font-family` into `--font`. Instrument also sets `--num-weight: 300`, `--glow: none` and `--cell-off: var(--track)`.
  - Add an `#app[data-theme="signal"]` block:
    - colors: `--bg:#020608; --fg:#e8f7ff; --muted:#7fa3b3; --rule:#1a2a33; --track:#13212a; --cell-off:#13212a; --load:#4fd8ff; --warm:#ff8a3d`
    - `--faint` and the ticks chosen to pass 4.5:1 where they're text
    - `--num-weight:600`, `--glow:0 0 24px rgba(79,216,255,.35)`, and the Signal font stack
  - Both slides switch their hardcoded `font-weight` on big numbers to `var(--num-weight)` and add `text-shadow: var(--glow)`.
- [ ] **Step 5: Run `npm test && npm run typecheck`.** Expected: all pass.
- [ ] **Step 6: Commit** `feat(display): data-theme on #app; Signal palette`.

### Task 3: System stats, Signal look

**Files:**
- Modify: `slides/system-stats/display.ts` (markup, CSS, `version: '1.2.0'`)
- Test: `slides/slides.test.ts`

**Interfaces:**
- Produces: `export function loadCells(value: string | null, n = 20): number`, the count of lit cells: `round(clamp(v,0,100)/100*n)`, or 0 when the value isn't a number.

- [ ] **Step 1: Write failing tests.**
  - `loadCells('0')===0`, `loadCells('6.06')===1`, `loadCells('50')===10`, `loadCells('100')===20`, `loadCells('150')===20`, `loadCells(null)===0`, `loadCells('n/a')===0`.
  - Mounted with `FULL`:
    - each gauge has 20 `.ss-cell`; for `[data-for="gpuLoad"]` the `data-on` count is `loadCells('5.00')`
    - after a sensor change to `'50'`, the count is 10
  - Each gauge has 4 `.ss-bracket` elements.
- [ ] **Step 2: Run `npm test`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - Each gauge gains 4 bracket divs and a `.ss-loadrow` holding `.ss-bar[data-for=<load role>]` (20 `.ss-cell`) and the existing `.ss-load`. `render()` sets `data-on` on the first `loadCells` cells.
  - Instrument CSS hides `.ss-bracket` and `.ss-bar` and keeps `.ss-load` placed as today; `.ss-loadrow` is static.
  - `[data-theme="signal"]` rules:
    - `.ss` becomes a grid with areas `"cpu gpu" "loop loop"`.
    - Gauges are bracket-framed panels with the label at top-left. `.ss-ring` is hidden and `.ss-center` aligns left.
    - `.ss-loadrow` is a flex row; cells are 14×30 in `--cell-off`, and `[data-on]` cells are `--load`.
    - `.ss-loop` is the bottom strip: `--rule` border, 4px `--warm` top rule, row layout, `--warm` labels.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: all pass, including every existing system-stats test.
- [ ] **Step 5: Commit** `feat(system-stats): Signal look (bracket panels, segmented load bars)`.

### Task 4: Clock & weather, Signal look

**Files:**
- Modify: `slides/clock-weather/display.ts` (markup, CSS, `version: '1.2.0'`)
- Test: `slides/slides.test.ts`

**Interfaces:**
- Produces: `export function rangeCell(now: number, low: number, high: number, n = 10): number`, the 0-based index of the lit cell. Clamped to `0..n-1`; `high <= low` gives 0.

- [ ] **Step 1: Write failing tests.**
  - `rangeCell`:
    - `rangeCell(33,33,45)===0`, `rangeCell(45,33,45)===9`, `rangeCell(39,33,45)===5`
    - `rangeCell(50,33,45)===9`, `rangeCell(20,33,45)===0`, `rangeCell(40,40,40)===0`
  - Mounted with a location named `Ann Arbor` and weather `{tempNow:39, low:33, high:45}`:
    - `.cw-place` text is `Ann Arbor`
    - exactly one `.cw-cell[data-on]`, at index 5
  - A location name containing `<b>` is escaped.
  - No location: `.cw-place` is empty.
- [ ] **Step 2: Run `npm test`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - Markup additions, hidden in Instrument:
    - `.cw-head`, containing a `.cw-head-label` "Local time" and a `.cw-place` with the escaped location name
    - 4 `.cw-bracket` elements around `.cw-main`
    - `.cw-wlabel` "Outside" at the top of the weather column
    - `.cw-range` with 10 `.cw-cell` between the condition and H/L
    - a `.cw-wnow` wrapper around the icon and temperature
  - H/L label text comes from CSS `::before` ("H " / "L " in Instrument, "HI " / "LO " in Signal, with LO first via `order`).
  - Signal rules:
    - the time frame has brackets; time, date and labels are uppercase in `--muted`
    - the weather column is a bordered panel with a 120px `--warm` top accent, and `.cw-wnow` is a row
    - `.cw-day`: ticks, labels and the now-marker hidden; base and elapsed 4px thick; elapsed in `--load`
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: all pass, including every existing clock-weather test.
- [ ] **Step 5: Commit** `feat(clock-weather): Signal look (header, bracket frame, outside panel, range cells)`.

### Task 5: Theme picker on the control page, plus the docs

**Files:**
- Modify: `control/pages/Settings.ts`. Accept `apiImpl` and `pollMs` props the way `Sensors` does, then add a "Theme" row.
- Create: `control/pages/Settings.test.ts`
- Modify: `slides/README.md` (a "Themes" section)

**Interfaces:** Consumes `THEMES` (Task 1).

- [ ] **Step 1: Write the failing test.** Mount `Settings` with a fake api whose `getState` returns prefs `{…, theme:'instrument'}`:
  - The Theme row shows one button per `THEMES` entry; "Instrument" has `aria-pressed="true"`.
  - Clicking "Signal" calls `patchPrefs({theme:'signal'})`.
  - Unmount in `afterEach`.
- [ ] **Step 2: Run `node --test control/pages/Settings.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Add the row ("Theme" / "How every slide looks") above the unit rows, using the existing `seg` helper over `THEMES`.
  - Add a README section, about 10 lines:
    - Use the variables listed in Task 2.
    - Big numbers use `font-weight: var(--num-weight); text-shadow: var(--glow)`.
    - Add `[data-theme="<id>"] .your-class` rules only when the layout must change.
    - New themes: add to `THEMES` and add a variables block in `display/main.css`.
- [ ] **Step 4: Run `npm test && npm run typecheck && npm run smoke`.** Expected: all pass, smoke 11/11.
- [ ] **Step 5: Commit** `feat(control): theme picker on Settings; slide README themes section`.

### Task 6: Visual check (screenshots; nothing deployed)

- [ ] **Step 1: Start a server from this worktree.** Use `PORT=8797 DATA_DIR=<scratchpad>/themes-data`, with mock sensors and a fake weather server as `smoke.mjs` does.
  - Screenshot `/display/dev.html` at 1256×696 for clock and stats × Instrument and Signal, plus Signal clock with no location.
  - Save to the scratchpad `slide-themes/`.
- [ ] **Step 2: Check the screenshots.**
  - Instrument matches the earlier `final-*.png`.
  - Signal matches the C artboards' structure.
  - Nothing clips at a long °F temperature.
- [ ] **Step 3: Stop the server.** Nothing to commit unless a fix is needed; a fix goes back through the owning task's tests.
