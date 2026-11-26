# Themes Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Themes tab of cards, one per theme, each with a live mini preview of the real display, an Active/Use control, and that theme's background settings. Settings drops both the theme row and the backgrounds card.

**Architecture:**
- The display bundle gains a preview mode, flagged by `window.__rotatorThumb`. It polls config and sensors over GET, forces the card's theme, and never connects, logs to the server or caches.
- The server serves a static `/display/thumb.html`.
- The control page puts one scaled iframe in each card and nudges it with `postMessage` after a save.

**Tech Stack:** Node 26, happy-dom, Preact+htm, esbuild, puppeteer-core.

**Spec:** `docs/superpowers/specs/2026-11-26-themes-page-design.md`.

## Global Constraints

- **Theme list.** `THEMES` entries are `{ id, name, description }`, kept in `shared/themes.ts` only. The control page never names a theme id.
- **Preview mode must not:** open a WebSocket, appear in `/api/state` clients, send logs, write `localStorage`, or call any non-GET endpoint.
- **Preview timing.** Config poll every 4 s, plus on `{t:'refresh'}` from `window.parent`. Sensor poll every 5 s. Each slide shows for 6 s.
- **Preview page.** `/display/thumb.html` is static HTML (theme read client-side), sent with `Cache-Control: no-store`.
- **Iframe.** 1256×696, scaled by `transform: scale(w/1256)`, `pointer-events: none`, with a `title`.
- **No popups.** No `alert`/`confirm`/`prompt`. Remove uses `ConfirmDialog`.
- **Commits** are signed: `SSH_AUTH_SOCK=~/.ssh/agent.sock git commit …`.

## Review Focus

1. **A preview while the LCD is connected.** It doesn't steal "current status", doesn't show up as a client, and doesn't overwrite the device's sensor catalog or live values.
2. **A preview on a fresh install** (no sensor catalog). It shows mock readings, not all dashes, and doesn't throw.
3. **A preview whose theme id is unknown or missing** in the query. It renders the default theme.
4. **Saving a background or switching the active theme.** The affected card's preview updates within about 1 s (via `postMessage`). The other cards are unaffected.
5. **Many themes.** With a third fake theme injected in a control test, cards, tabs and controls render with no layout assumptions about two.

---

### Task 1: Theme metadata, kept in step with the CSS

**Files:** Modify `shared/themes.ts`. Test: `display/theme.test.ts`.

**Interfaces:** Produces `THEMES: readonly { id: Theme; name: string; description: string }[]`.

- [ ] **Step 1: Write failing tests.**
  - Every `THEMES` entry has a non-empty `description`.
  - Reading `display/main.css`:
    - every id except `DEFAULT_THEME` has exactly one `#app[data-theme="<id>"] {` block;
    - every `#app[data-theme="…"] {` block's id is in `THEMES`.
- [ ] **Step 2: Run `node --test display/theme.test.ts`.** Expected: the description test FAILS.
- [ ] **Step 3: Add the descriptions.**
  - Instrument: "Quiet black with ring gauges and a day scale."
  - Signal: "HUD panels, segmented bars and a soft glow."
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat: theme descriptions; test keeps the theme list and CSS in step`.

### Task 2: Display preview mode and `/display/thumb.html`

**Files:**
- Create: `display/thumb.ts`, `display/thumb.test.ts`
- Modify: `display/sensors.ts` (add `serverSensorSource`), `display/sensors.test.ts`, `display/main.ts`, `server/http.ts`, `server/http.test.ts`

**Interfaces:**
- Produces:
  - `export function serverSensorSource(load: () => Promise<SensorInfo[]>, sched: Scheduler, everyMs = 5000): SensorSource`
    - `list()` resolves with the first load.
    - `value(id)` returns the latest polled value.
    - `subscribe(cb)` fires `cb(id, value)` for each value that changed between polls.
    - A failed poll keeps the last values.
  - `export const THUMB_SLIDE_MS = 6000`
  - `export function thumbConfig(config: DisplayConfig, theme: unknown): DisplayConfig`
    - Returns a copy with `prefs.theme = isTheme(theme) ? theme : DEFAULT_THEME`.
    - Every slide's `durationSec` becomes 6.
    - Everything else is unchanged.
  - `export function readThumbFlag(win: { __rotatorThumb?: unknown }): { theme: unknown } | null`
  - `GET /display/thumb.html` →
    - 200 `text/html`, `no-store`;
    - the body contains `__rotatorThumb` and `/display/display.js`;
    - the theme is read from `location.search` in the page script, never from the server.

- [ ] **Step 1: Write failing tests.**
  - `serverSensorSource` with a fake scheduler and a scripted `load`:
    - `list()` returns the first catalog, and `value('a')` is its value.
    - After the scheduler fires with a changed value, `subscribe`'s callback gets `('a', '2')`.
    - A rejected load keeps `'2'`.
  - `thumbConfig`:
    - forces `'signal'`;
    - `'neon'` → `'instrument'`;
    - durations become 6;
    - the input object is not mutated.
  - `readThumbFlag({})` → null; `readThumbFlag({__rotatorThumb:{theme:'signal'}})` → `{theme:'signal'}`.
  - HTTP: `/display/thumb.html` as specified.
- [ ] **Step 2: Run `npm test`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - In `main.ts`, branch on `readThumbFlag(window)` before creating the `Connection`. In preview mode:
    - `send` is a no-op and the logger goes to the console;
    - `applyConfig(thumbConfig(...))` runs from polling `fetch(serverUrl + '/api/state')` (4 s and on `message` events whose `data.t === 'refresh'` and whose `source === window.parent`);
    - there's no `saveCachedConfig`, no `loadCachedConfig` and no status or sensor-value intervals;
    - sensors come from `serverSensorSource(() => fetch('/api/sensors').then(r => r.json()).then(s => s.catalog))`, falling back to `mockSensorSource` when the first catalog is empty.
  - `thumb.html` mirrors `DISPLAY_DEV_HTML`, but:
    - `body` is `margin:0;background:#000;overflow:hidden`;
    - `#app` sits at 0,0;
    - the page script sets `window.__rotatorThumb = { theme: new URLSearchParams(location.search).get('theme') }`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Check by hand.**
  - Start a scratch server on :8797 with puppeteer open on `/display/thumb.html?theme=signal`.
  - `/api/state` `clients` is `[]` and its logs have no new entries.
  - The page's `localStorage` is empty.
  - `#app[data-theme]` is `signal`.
- [ ] **Step 6: Commit** `feat(display): preview mode for theme cards (/display/thumb.html)`.

### Task 3: Themes page; Settings slims down

**Files:**
- Create: `control/pages/Themes.ts`, `control/pages/Themes.test.ts`, `control/BackgroundControls.ts` (moved out of `Settings.ts`)
- Modify: `control/pages/Settings.ts`, `control/pages/Settings.test.ts`, `control/main.ts`, `control/styles.css`

**Interfaces:**
- Consumes `THEMES` (Task 1), `/display/thumb.html` (Task 2), and the background API calls.
- Produces:
  - `Themes(props: { apiImpl?: Api; pollMs?: number; themes?: typeof THEMES })`. `themes` is injectable for the many-themes test.
  - `BackgroundControls(props: { theme: Theme; name: string; bg: Background | null; api: Api; onSaved(): void; onError(e: unknown): void })`

- [ ] **Step 1: Write failing tests.** Move the four background tests from `Settings.test.ts` to `Themes.test.ts` and retarget them at the cards.
  - Cards:
    - one `[data-theme-card="<id>"]` per entry, each with name and description;
    - the active card has an "Active" badge and no Use button;
    - the others have a "Use this theme" button, and clicking it calls `patchPrefs({theme:id})`.
  - Preview:
    - each card has an `iframe` whose `src` ends `/display/thumb.html?theme=<id>`;
    - it has a non-empty `title`.
  - After a successful background save or theme switch, that card's iframe `contentWindow.postMessage` was called with `{t:'refresh'}`. Stub `contentWindow` in happy-dom.
  - Many themes: with `themes` given 3 entries, there are 3 cards and 3 iframes.
  - Settings: no `[aria-label="Theme"]` group and no "Backgrounds" section. The units and clock rows are still present.
- [ ] **Step 2: Run `node --test control/pages/*.test.ts`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - Add the tab `themes: { label: 'Themes', view: Themes }` after `slides`.
  - `.tabs` becomes `display: grid; grid-auto-flow: column; grid-auto-columns: 1fr`.
  - Card:
    - the preview wrapper is `aspect-ratio: 1256/696; overflow: hidden; border-radius`;
    - the iframe is scaled by a CSS variable set from a `ResizeObserver` on the wrapper (fallback scale 0.25);
    - head row: name + Active badge or Use button;
    - then the description;
    - then `BackgroundControls`.
  - The grid is `repeat(auto-fill, minmax(320px, 1fr))`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass, including `no-popups`.
- [ ] **Step 5: Commit** `feat(control): Themes page with live previews; backgrounds move under each theme`.

### Task 4: End-to-end check (screenshots; nothing deployed)

- [ ] **Step 1: Run the Themes page against a scratch server.**
  - Use `:8797` with a scratch `DATA_DIR`, a Signal background uploaded, and a fake LCD client connected over WebSocket as `device`. The fake client sends a hello and a sensor catalog.
  - Open `/control/#/themes` at 390 px and 1280 px wide and screenshot both.
  - `/api/state` still lists only the fake device, and `current` still comes from it.
  - Change Signal's brightness from the page and confirm the Signal preview's layer opacity changes within 1.5 s.
- [ ] **Step 2: Run `npm run smoke`.** Expected: SMOKE PASS. Stop the scratch server.
