# LCD Rotator — Plan 2: Control Page, System Stats, Weather

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A real control page (Now / Slides / Sensors / Settings) usable from a phone, a system-stats slide driven by sensor *roles* with smart defaults that hide what Jon doesn't use, and a weather row on the clock slide served by a slide server part.

**Architecture:** Builds on Plan 1 (`main` at `71d09c9`). Sensor-role logic lives in `shared/` so the server can pick defaults and the control page can rank choices. Slides gain optional server parts (`slides/<type>/server.ts`) routed at `/api/slides/<type>/…`. The control page is a Preact app bundled by esbuild and served at `/control/`; it replaces `/dev`. The display resolves roles through `ctx.sensor(role)`.

**Tech Stack:** As Plan 1, plus `preact@^11.2.0` (JSX via esbuild `jsx: 'automatic'`, `jsxImportSource: 'preact'`).

**Spec:** `docs/superpowers/specs/2026-11-25-lcd-rotator-design.md` (Server + control UI, Slide modules, Sensors sections; Constraints table).

## Global Constraints

- Everything in Plan 1's Global Constraints still holds (widget is not reinstalled in this plan; loader is untouched).
- Sensor request IDs are numeric (verified on device). Sensor values arrive as strings; units may be `°C` or `C`.
- **The display never fetches outside domains.** Weather and geocoding go through the server.
- Sensor roles, exactly: `cpuTemp`, `cpuLoad`, `gpuTemp`, `gpuLoad`, `coolant`, `pump`.
- °F = °C × 9/5 + 32, rounded to whole degrees on the LCD. Load shown as whole %, pump as whole RPM.
- Open-Meteo: forecast `https://api.open-meteo.com/v1/forecast` with `current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto` (+ `temperature_unit=fahrenheit` for F); geocoding `https://geocoding-api.open-meteo.com/v1/search?name=<q>&count=5`. No API key. Weather cache TTL **15 min** per (lat, lon, units).
- Control page must work at **390 px** wide (phone) and on desktop.
- `store` schema version key `schema` = `2`.

## Review Focus

1. **A mapped sensor disappears** (iCUE re-enumerates after a reboot) → that role is re-defaulted from the new catalog; if nothing fits, the tile shows `—`. (Task 3 test `missing mapped id is re-recommended`.)
2. **Weather unreachable or no location set** → last good value with its age, or the row hidden; never an error string on the LCD. (Task 5 `stale on upstream failure`; Task 6 `no location hides the weather row`.)
3. **Two control tabs edit slides at once** → the second save gets 409 and the page reloads the latest instead of silently overwriting. (Task 2 `stale version rejected`; Task 4 `PUT /api/slides 409`.)

---

## Files

```
shared/sensor-roles.ts       roles, visibility rules, recommendations, candidate ranking
shared/units.ts              temperature/load/rpm formatting incl. °F
shared/protocol.ts           (modify) DisplayConfig.sensorMap, SensorRole
server/store.ts              (modify) schema v2, sensor map, hidden devices, catalog, slides version check
server/hub.ts                (modify) onCatalog hook; clear `current` when its sender disconnects
server/slide-servers.ts      SlideServerPart type + dispatch
server/http.ts               (modify) /control/*, /api/slide-types, /api/sensors*, /api/geocode, /api/slides/<type>/*; drop /dev
server/main.ts               (modify) catalog → auto-defaults → broadcast
scripts/gen-slides.mjs       (modify) also writes server/slide-servers.generated.ts
scripts/build-control.mjs    esbuild control/main.tsx → dist/control/control.js
slides/clock-weather/display.ts  (modify) location setting + weather row
slides/clock-weather/server.ts   weather provider with cache
slides/clock-weather/wmo.ts      weather code → label + glyph
slides/system-stats/display.ts   six readouts by role
display/slide-api.ts         (modify) ctx.sensor(role)
display/main.ts              (modify) sensor info map, sensorMap from config
control/index.html, control/main.tsx, control/api.ts, control/styles.css
control/pages/Now.tsx, Slides.tsx, Sensors.tsx, Settings.tsx
control/SettingsForm.tsx, control/slide-edit.ts
```

---

### Task 1: Sensor roles and units (shared, pure)

**Files:** Create `shared/sensor-roles.ts`, `shared/units.ts`, tests beside them. Modify `shared/protocol.ts`.

**Interfaces — Produces:**
```ts
// protocol.ts
export type SensorRole = 'cpuTemp' | 'cpuLoad' | 'gpuTemp' | 'gpuLoad' | 'coolant' | 'pump';
export const SENSOR_ROLES: SensorRole[];               // in that order
export type SensorMap = Record<SensorRole, string | null>;
// DisplayConfig gains: sensorMap: SensorMap
// sensor-roles.ts
export const ROLE_LABELS: Record<SensorRole, string>;   // 'CPU temp', 'CPU load', 'GPU temp', 'GPU load', 'Coolant', 'Pump'
export function isUsable(s: SensorInfo): boolean;       // device !== '' && value !== ''
export function gpuDevice(catalog: SensorInfo[]): string | null;
export function defaultHiddenDevices(catalog: SensorInfo[]): string[];   // GPUs other than gpuDevice()
export function recommend(catalog: SensorInfo[]): SensorMap;
export interface RoleChoices { recommended: SensorInfo | null; alternatives: SensorInfo[]; others: SensorInfo[] }
export function choicesFor(role: SensorRole, catalog: SensorInfo[], hiddenDevices: string[]): RoleChoices;
export function emptySensorMap(): SensorMap;
// units.ts
export function formatTemp(value: string | null, units: string, pref: 'C' | 'F'): string;   // '52°' / '126°' / '—'
export function formatPercent(value: string | null): string;                                // '24%' / '—'
export function formatRpm(value: string | null): string;                                    // '2,067' / '—'
```

Rules for `recommend` (only `isUsable` sensors): coolant = name contains `coolant temp` (case-insensitive); pump = type `pump`, prefer name containing `pump`; cpuTemp = kind `package`; cpuLoad = type `load` on cpuTemp's device; gpuDevice = among devices with a `gpu-load` sensor, the one with the most sensors; gpuLoad = kind `gpu-load` on it; gpuTemp = its `Temp #1`, else its first temperature. `choicesFor`: alternatives = usable sensors on the recommended sensor's device with the same `type`; others = every other usable sensor not on a hidden device, grouped order by device then name.

- [ ] **Write failing tests** using a fixture copied from the device catalog (the 65 sensors in the spec's Constraints: include the empty-device duplicates, both GPUs, RAM, headset). Assertions: `recommend` maps coolant→`iCUE LINK TITAN II: Coolant Temp`, pump→`iCUE LINK TITAN II: Pump`, cpuTemp→`Package` (Ryzen), cpuLoad→Ryzen `Load`, gpuLoad and gpuTemp on `NVIDIA GeForce RTX 4070 Ti SUPER`; `defaultHiddenDevices` = `['AMD Radeon(TM) Graphics']`; empty-device duplicates never appear in any choice list; `choicesFor('gpuTemp', …)` alternatives are the RTX's `Temp #2/#3` only; empty catalog → all roles `null`. Units: `formatTemp('52.50','°C','C')`=`'52°'`, `('52.50','C','F')`=`'127°'`, `(null,…)`=`'—'`, non-numeric `'Charging'` → `'Charging'`; `formatPercent('23.6')`=`'24%'`; `formatRpm('2066.00')`=`'2,066'`.
- [ ] **Run** `node --test shared/` — Expected: FAIL.
- [ ] **Implement.**
- [ ] **Run** `node --test shared/ && npm run typecheck` — Expected: PASS (typecheck will fail where `DisplayConfig` is built without `sensorMap` — fix those call sites with `emptySensorMap()` exported from `sensor-roles.ts`).
- [ ] **Commit** `feat: sensor roles, defaults and unit formatting`.

---

### Task 2: Store v2

**Files:** Modify `server/store.ts`, `server/store.test.ts`.

**Interfaces — Produces (added to `Store`):**
```ts
setSlides(slides: SlideInstance[], expectedVersion?: number): DisplayConfig;   // throws StoreConflict if expectedVersion !== current
getSensorState(): { map: SensorMap; hiddenDevices: string[]; catalog: SensorInfo[] };
setSensorMap(patch: Partial<SensorMap>): DisplayConfig;           // bumps version
setHiddenDevices(devices: string[]): void;                        // no version bump (control-page only)
saveCatalog(catalog: SensorInfo[]): void;
export class StoreConflict extends StoreError {}
```
`getConfig()` now includes `sensorMap`. Migration: on open, if `meta.schema` is absent, write `schema=2`, `sensorMap` all-null, `hiddenDevices=[]`, `catalog=[]` (existing slides and prefs untouched). Unknown role keys in `setSensorMap` → `StoreError`.

- [ ] **Write failing tests:** `migrates a v1 database` (create with Plan 1 store code path: open, then delete `schema` key → reopen keeps slides, adds null map); `stale version rejected` (setSlides with `expectedVersion: 1` after a bump → `StoreConflict`, unchanged); `setSensorMap merges and bumps`; `unknown role rejected`; `hidden devices and catalog round-trip`.
- [ ] **Run** `node --test server/store.test.ts` — FAIL. **Implement.** **Run** — PASS.
- [ ] **Commit** `feat: store schema v2 with sensor roles and edit conflicts`.

---

### Task 3: Hub catalog hook, stale status, auto-defaults

**Files:** Modify `server/hub.ts`, `server/hub.test.ts`, `server/main.ts`. Create `server/sensor-defaults.ts` + test.

**Interfaces:**
```ts
// hub: createHub opts gain onCatalog?: (sensors: SensorInfo[]) => void   (called for accepted catalogs only)
// sensor-defaults.ts
export function applyDefaults(current: SensorMap, catalog: SensorInfo[]): Partial<SensorMap>;  // roles to change
```
`applyDefaults` returns a patch for every role that is `null` **or** whose id is not in the catalog, using `recommend(catalog)`; roles whose mapped id is present are never touched. `main`: on catalog → `store.saveCatalog`; if the store has no hidden devices yet, `setHiddenDevices(defaultHiddenDevices(catalog))`; patch = `applyDefaults(...)`; if non-empty → `store.setSensorMap(patch)` → `hub.broadcastConfig()`.
Hub: when the client whose status set `current` disconnects, `current` becomes `null`.

- [ ] **Write failing tests:** hub `onCatalog called for device catalogs only`; hub `current cleared when its device disconnects`; sensor-defaults `fills null roles`, `keeps a user choice that still exists`, `missing mapped id is re-recommended`.
- [ ] **Run** — FAIL. **Implement.** **Run** `npm test` — PASS.
- [ ] **Commit** `feat: auto sensor defaults and stale status cleanup`.

---

### Task 4: Slide server parts and new API routes

**Files:** Create `server/slide-servers.ts`. Modify `scripts/gen-slides.mjs`, `server/http.ts`, `server/http.test.ts`, `.gitignore` (+`server/slide-servers.generated.ts`).

**Interfaces:**
```ts
export interface SlideRequest { method: string; path: string; query: URLSearchParams; body: unknown }
export interface SlideServerPart { type: string; handle(req: SlideRequest): Promise<{ status: number; body: unknown }> }
// generated: export const slideServers: Map<string, SlideServerPart>
// createServer opts gain: slideServers: Map<string, SlideServerPart>; fetchImpl?: typeof fetch (for /api/geocode)
```
Routes:
| Route | Behavior |
|---|---|
| `GET /api/slide-types` | `[{type, name, version, settings}]` from the display registry (`display/slides.generated.ts`) |
| `GET /api/sensors` | `{catalog, map, hiddenDevices, choices: Record<SensorRole, RoleChoices>}` (choices from `choicesFor`) |
| `PUT /api/sensors/map` | body `Partial<SensorMap>` → config; 400 on unknown role |
| `PUT /api/sensors/hidden-devices` | body `string[]` → `{hiddenDevices}` |
| `GET /api/geocode?q=` | Open-Meteo geocoding → `[{name, admin1, country, lat, lon}]`; `q` < 2 chars → `[]`; upstream failure → 502 `{error}` |
| `PUT /api/slides` | body is now `{version, slides}`; conflict → **409** `{error, config}` |
| `ANY /api/slides/<type>/<rest>` | dispatch to that type's server part with `path='/<rest>'`; unknown type → 404 |
| `GET /` | 302 → `/control/` |
| `GET /control/` and `/control/<file>` | `control/index.html`, files from `dist/control/`; 404 otherwise |
`GET /dev` and `server/dev-control.html` are removed.

- [ ] **Write failing tests** (fake `fetchImpl`, fake slide server map): each row above, plus `PUT /api/slides 409` returns the current config, and `/api/slides/nope/x` → 404.
- [ ] **Run** — FAIL. **Implement** (generator writes `server/slide-servers.generated.ts` from `slides/*/server.ts`, checking `type` = folder). **Run** `npm test && npm run typecheck` — PASS.
- [ ] **Commit** `feat: slide server parts, sensors and geocode API, control routes`.

---

### Task 5: Weather provider (clock-weather server part)

**Files:** Create `slides/clock-weather/server.ts`, `slides/clock-weather/wmo.ts`, `slides/clock-weather/server.test.ts`.

**Interfaces:**
```ts
export function createWeatherServer(opts: { fetchImpl: typeof fetch; now: () => number; baseUrl?: string }): SlideServerPart;
// default export: global fetch, Date.now, baseUrl = env OPEN_METEO_URL ?? 'https://api.open-meteo.com' (geocode route likewise uses env OPEN_METEO_GEOCODE_URL)
// GET /weather?lat=&lon=&units=C|F → { tempNow: number, code: number, label: string, glyph: string, high: number, low: number, fetchedAt: number, stale: boolean }
export function describeWmo(code: number): { label: string; glyph: string };   // e.g. 0 → 'Clear', '☀'; 3 → 'Overcast', '☁'; 61 → 'Rain', '🌧'; unknown → 'Unknown', '·'
```
- [ ] **Write failing tests:** `fetches and shapes current + daily`; `serves from cache within 15 min` (one upstream call for two requests); `refetches after 15 min`; `stale on upstream failure` (returns last value with `stale: true`); `502 with no cache and upstream failure`; `400 on missing lat/lon`; `units F adds temperature_unit=fahrenheit`.
- [ ] **Run** — FAIL. **Implement.** **Run** — PASS.
- [ ] **Commit** `feat: weather provider with cache`.

---

### Task 6: Display roles + clock-weather weather row

**Files:** Modify `display/slide-api.ts`, `display/main.ts`, `slides/clock-weather/display.ts`, `slides/slides.test.ts`.

**Interfaces:**
```ts
// SlideContext gains:
sensor(role: SensorRole): { value: string | null; units: string; name: string } | null;  // null when unmapped or unknown
// clock-weather settings: [{ key: 'location', label: 'Weather location', kind: 'location', default: null }]
// location value shape: { name: string; lat: number; lon: number } | null
```
`main.ts` keeps `Map<id, SensorInfo>` from `sensors.list()` and the latest `config.sensorMap` (missing in an old cached config → all null). Clock-weather: on `show()` and every 15 min while shown, `ctx.api('/weather?lat&lon&units=<prefs.units>')`; render `72° Partly cloudy · H 75 L 60` (glyph before); on failure keep the last value; `stale` or age > 1 h → append `· 2h ago` in muted text.

- [ ] **Write failing tests** (fake ctx): `no location hides the weather row`; `renders weather from ctx.api`; `api failure keeps the last value`; `stale value shows its age`.
- [ ] **Run** — FAIL. **Implement.** **Run** `npm test && npm run typecheck` — PASS.
- [ ] **Commit** `feat: sensor roles in display context; weather on the clock slide`.

---

### Task 7: System-stats slide

**Files:** Create `slides/system-stats/display.ts`; extend `slides/slides.test.ts`.

Layout (1256×696): two big columns **CPU** and **GPU** (temp large ~150 px, load beneath ~56 px), bottom row **Coolant** and **Pump** (~72 px). Labels muted. Settings: none. `fps: 5`. Updates on `ctx.sensors.onChange` (already ≤1 Hz) and on `show()`; uses `formatTemp/formatPercent/formatRpm` with `ctx.prefs.units`.

- [ ] **Write failing tests:** `renders all six roles` (fake `ctx.sensor`), `unmapped role shows —`, `°F preference converts`, `updates on sensor change`, `hide() stops listening` (unsubscribe called).
- [ ] **Run** — FAIL. **Implement.** **Run** `npm run gen:slides && npm test` — PASS.
- [ ] **Commit** `feat: system-stats slide`.

---

### Task 8: Control page shell, Now and Settings

**Files:** Create `control/index.html`, `control/main.tsx`, `control/api.ts`, `control/styles.css`, `control/pages/Now.tsx`, `control/pages/Settings.tsx`, `scripts/build-control.mjs`. Modify `package.json` (`build:control`; `start`/`smoke` build it), `tsconfig.json` (`jsx: react-jsx`, `jsxImportSource: preact`, include `control`).

**Interfaces:**
```ts
// api.ts — thin typed fetch wrappers; throws ApiError {status, message, body}
export interface SlideTypeInfo { type: string; name: string; version: string; settings: SettingField[] }   // SettingField from display/slide-api.ts
getState(), command(c: Command), getSlideTypes(), putSlides(version, slides), getSensors(),
putSensorMap(patch), putHiddenDevices(list), patchPrefs(p), geocode(q), getLogs(since)
```
Shell: header with the four tabs (hash routes `#/now`, `#/slides`, `#/sensors`, `#/settings`), dark theme, single column under 600 px. **Now**: current slide name, rotating/paused, device connected or "LCD not connected", Prev/Pause|Resume/Next, last 20 logs (errors red), polling every 2 s. **Settings**: °C/°F and 12/24 h toggles (`PATCH /api/prefs`), link to download the widget.

- [ ] **Write failing test** `control/api.test.ts`: `ApiError carries status and server message` and `putSlides sends {version, slides}` (fake fetch).
- [ ] **Run** — FAIL. **Implement** all files. **Run** `npm test && npm run typecheck && npm run build:control` — PASS, `dist/control/control.js` exists.
- [ ] **Commit** `feat: control page shell with Now and Settings`.

---

### Task 9: Slides page with schema-driven settings forms

**Files:** Create `control/pages/Slides.tsx`, `control/SettingsForm.tsx`, `control/slide-edit.ts`, tests for both non-page files.

**Interfaces:**
```ts
// slide-edit.ts (pure)
export function newInstance(type: SlideTypeInfo, existing: SlideInstance[]): SlideInstance; // id `${type}-${n}` unique; defaults from settings; durationSec 20; enabled true
export function move(list: SlideInstance[], id: string, dir: -1 | 1): SlideInstance[];
export function validateDraft(list: SlideInstance[]): string | null;   // mirrors store rules (3..86400, unique ids) for inline errors
// SettingsForm.tsx
export function SettingsForm(p: { fields: SettingField[]; value: Record<string, unknown>; onChange(v: Record<string, unknown>): void }): JSX.Element;
```
Field kinds: `text`, `number` (min/max), `boolean`, `select`, `duration` (seconds), `location` (search box → `geocode` results → stores `{name, lat, lon}`), `sensor` (select from `/api/sensors` choices), `playlist` (renders "Playlists arrive in Plan 3", disabled).
Slides page: list in order with enable toggle, duration, up/down, delete (confirm), expand to edit settings; "Add slide" picks a type. **Save** sends `{version, slides}`; on 409 show "Changed elsewhere — reloaded" and load the server copy.

- [ ] **Write failing tests:** `newInstance makes unique ids and default settings`; `move up/down and bounds`; `validateDraft catches duration and duplicates`; `SettingsForm renders each kind and reports changes` (happy-dom + preact `render`).
- [ ] **Run** — FAIL. **Implement.** **Run** `npm test && npm run typecheck` — PASS.
- [ ] **Commit** `feat: slides page with generated settings forms`.

---

### Task 10: Sensors page

**Files:** Create `control/pages/Sensors.tsx`.

One card per role: recommended sensor (badge "recommended") with live value, alternatives as radio options, and a collapsed **Show all sensors** (grouped by device). Hidden devices section: list of devices with a toggle (`PUT /api/sensors/hidden-devices`). Choosing a sensor → `PUT /api/sensors/map`. Poll `/api/sensors` every 2 s. Empty catalog → "Waiting for the LCD to report its sensors".

- [ ] **Write failing test:** `control/pages/Sensors.test.tsx` — renders recommended + alternatives only by default; "Show all" reveals others; hidden device's sensors absent (happy-dom, fake api module).
- [ ] **Run** — FAIL. **Implement.** **Run** `npm test && npm run typecheck` — PASS.
- [ ] **Commit** `feat: sensors page`.

---

### Task 11: Smoke additions and device look

**Files:** Modify `scripts/smoke.mjs`; spec Constraints if anything new is learned.

- [ ] **Add smoke steps** (before step 4): **9** `/control/` loads; clicking Pause makes `current.paused` true; **10** enabling `system-stats` from the Slides page and saving shows a `.slide[data-slide-type="system-stats"]` with a mock coolant value matching `/\d+°/`; **11** weather: smoke starts a tiny fake Open-Meteo HTTP server and launches the rotator with `OPEN_METEO_URL` pointing at it; set the clock slide's location through `PUT /api/slides` → weather row text contains `°`.
- [ ] **Run** `npm run smoke` — Expected: `SMOKE PASS`.
- [ ] **Device look with Jon** (no reinstall; `npm start` ships the new bundle): open `http://my-server.internal:8787/control/` on the phone; confirm Sensors shows only RTX/Ryzen/Titan choices by default; enable System stats; set weather location; confirm both slides on the LCD look right at arm's length. Note anything off as Plan 3 polish.
- [ ] **Commit** `test: smoke covers control page, stats and weather`.
