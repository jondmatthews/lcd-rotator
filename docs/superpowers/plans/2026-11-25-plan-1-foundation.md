# LCD Rotator — Plan 1: Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A loader widget on the Titan's LCD that boots a server-hosted display engine, rotates through modular slides (clock, test card), survives the server going away, reports logs back to the Mac, and can be driven from a bare-bones control page.

**Architecture:** One Node process on the Mac serves the display bundle, a WebSocket hub, a REST API and a SQLite store. The installed widget is a tiny loader that fetches the bundle, runs it in the widget's own page (so it keeps sensor access), caches it in `localStorage`, and falls back to a built-in clock. The display engine is a pure rotation state machine plus a DOM stage that mounts slide modules from `slides/<type>/`.

**Tech Stack:** Node 26 (native TypeScript type-stripping, `node:test`, `node:sqlite`), `ws`, `esbuild` (display bundle, target `chrome130`), `happy-dom` (DOM unit tests), `puppeteer-core` + the Mac's installed Google Chrome (smoke test), `icuewidget-cli` (packaging), `typescript` (`tsc --noEmit` type-check only).

**Spec:** `docs/superpowers/specs/2026-11-25-lcd-rotator-design.md`

**Later plans (not in scope here):** Plan 2 — control UI, sensor-role mapping, system-stats slide, weather provider. Plan 3 — video intake pipeline, playlists, video slide.

## Global Constraints

- Widget device type `pump_dashboard_lcd`; `min_app_version` `"5.54"`; `min_framework_version` `"1.10.0"`; `required_plugins` `["widgetbuilder.sensorsdataprovider:Sensors:1.0"]`.
- Usable display area is **1256×696** CSS px at 1×. All layout targets that box.
- Display bundle targets **Chromium 130** (`esbuild --target=chrome130`), single IIFE file.
- Widget `index.html`: uppercase `<!DOCTYPE html>`; everything up to `</head>` is strict XML and **ASCII-only**; void elements self-close; `<title>tr('LCD Rotator')</title>`; no inline `<script>`/`<style>` in the head except `x-icue-groups`; no `<head`/`<header` text anywhere after `</head>`.
- `data:` and `blob:` URLs are blocked in the widget — never use them.
- Widget start triggers: `onICUEInitialized`, `iCUE_initialized`, or a **3 s** fallback timer — whichever first, run once.
- Sensor plugin: string request IDs; values arrive as strings.
- Instance role: `iCUE` undefined → `"browser"`; `iCUE.isPreview === true` → `"preview"`; else `"device"`.
- Server: default port **8787**, bind `0.0.0.0`; every response carries `Access-Control-Allow-Origin: *` and `Access-Control-Allow-Private-Network: true`; `OPTIONS` → 204.
- Server host names baked into the widget (v1): `my-server.internal` and `192.168.1.50`; `serverUrl` default `http://my-server.internal:8787`.
- Config via env with Mac defaults: `PORT=8787`, `DATA_DIR=./data`, `LIBRARY_DIR` (unset = none). No Mac-only paths in code.
- Slide `durationSec` minimum **3**. Self-timed slides are capped at **600 s** before rotation forces advance.
- Static slides request `iCUE.fpsLimit` **5**; `test-card` requests its `fps` setting (default **30**).
- Imports between TS files use explicit `.ts` extensions (Node native type stripping); only erasable TS syntax (no `enum`, no parameter properties, no namespaces).
- Commits are SSH-signed. In ssh sessions run git as `SSH_AUTH_SOCK=~/.ssh/agent.sock git commit …`; never disable signing.

## Review Focus

1. **Server restarts while the LCD is running** → display keeps rotating on its cached config, reconnects with backoff, and picks up the server's config again. (Task 7 connection tests; Task 10 smoke.)
2. **Config update removes or disables the slide currently on screen** → rotation moves to the slide now at that position, no crash, no blank. (Task 6 test `setSlides drops current`.)
3. **No enabled slides / every slide fails to mount** → a built-in "nothing to show" clock appears; no tight loop or recursion. (Task 6 `empty list`; Task 8 `all slides fail`.)
4. **Preview and device instances connected at once** → status and sensor catalog come only from the device; commands reach both. (Task 4 hub test.)
5. **Bad input on the REST API** (invalid JSON, duplicate slide IDs, `durationSec` < 3, unknown command) → 400 with a message, store unchanged. (Task 3 store tests; Task 5 http tests.)

---

## File Structure

```
package.json, tsconfig.json, .gitignore (exists)
shared/protocol.ts            message + config types, parse/validate helpers
server/config.ts              env → AppConfig
server/store.ts               SQLite store: slides, prefs, config version
server/hub.ts                 WebSocket hub: clients, roles, status, logs, catalog
server/bundle.ts              watches dist/display/display.js → {version, code}
server/http.ts                HTTP routes + CORS
server/main.ts                wiring; `npm start`
server/dev-control.html       bare-bones control page (replaced in Plan 2)
display/slide-api.ts          SlideModule / SlideContext / MountedSlide / SettingField types
display/rotation.ts           pure rotation state machine
display/connection.ts         WebSocket client with backoff + send queue
display/config-cache.ts       last config in localStorage
display/sensors.ts            iCUE sensor plugin wrapper + mock source
display/log.ts                logger forwarding to server
display/stage.ts              mounts slide modules, crossfade, fps
display/main.ts               boot + wiring
display/slides.generated.ts   generated registry (gitignored)
slides/README.md              how to write a slide
slides/clock-weather/display.ts
slides/test-card/display.ts
widget/index.html, widget/loader.js, widget/loader.css,
widget/manifest.template.json, widget/translation.json, widget/resources/icon.svg
scripts/gen-slides.mjs        writes display/slides.generated.ts
scripts/build-display.mjs     esbuild → dist/display/display.js
scripts/package-widget.mjs    writes dist/widget-src, runs icuewidget → dist/widget/lcd-rotator.icuewidget
scripts/smoke.mjs             end-to-end in headless Chrome
```

Tests live next to code as `*.test.ts` and run with `node --test`.

---

### Task 1: Project scaffold and config

**Files:**
- Create: `package.json`, `tsconfig.json`, `server/config.ts`, `server/config.test.ts`
- Modify: `.gitignore` (add `display/slides.generated.ts`)

**Interfaces:**
- Produces: `loadConfig(env: Record<string, string | undefined>): AppConfig` where
  `AppConfig = { port: number; host: string; dataDir: string; libraryDir: string | null; displayBundlePath: string; widgetPackagePath: string }`.
  `displayBundlePath` = `<repo>/dist/display/display.js`; `widgetPackagePath` = `<repo>/dist/widget/lcd-rotator.icuewidget`; `dataDir` resolved to absolute.

- [ ] **Step 1: Create `package.json`**

`"type": "module"`, `"private": true`, `"engines": { "node": ">=26" }`. Dependencies: `ws@^8.23.0`. Dev: `esbuild@^0.28.2`, `happy-dom@^21.0.4`, `puppeteer-core@^25.19.0`, `typescript@^7.0.2`, `@types/ws`, `icuewidget-cli@^0.5.2`. Scripts:
- `"test": "node --test \"shared/**/*.test.ts\" \"server/**/*.test.ts\" \"display/**/*.test.ts\" \"slides/**/*.test.ts\""` (explicit dirs so `node_modules` is never scanned)
- `"typecheck": "tsc --noEmit"`
- `"gen:slides": "node scripts/gen-slides.mjs"`
- `"build:display": "npm run gen:slides && node scripts/build-display.mjs"`
- `"start": "npm run build:display && node server/main.ts"`
- `"dev": "npm run gen:slides && node scripts/build-display.mjs --watch & node --watch server/main.ts"`
- `"package:widget": "node scripts/package-widget.mjs"`
- `"smoke": "npm run build:display && npm run package:widget && node scripts/smoke.mjs"`

`tsconfig.json`: `strict`, `module`/`moduleResolution` `nodenext`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `noEmit`, `lib: ["ES2023", "DOM"]`, `types: ["node"]`, include `shared server display slides`.

Run: `npm install` — Expected: completes, `node_modules/ws` exists.

- [ ] **Step 2: Write failing tests in `server/config.test.ts`**

```ts
test('defaults', () => {
  const c = loadConfig({});
  assert.equal(c.port, 8787);
  assert.equal(c.host, '0.0.0.0');
  assert.ok(path.isAbsolute(c.dataDir) && c.dataDir.endsWith('/data'));
  assert.equal(c.libraryDir, null);
  assert.ok(c.displayBundlePath.endsWith('dist/display/display.js'));
});
test('env overrides', () => {
  const c = loadConfig({ PORT: '9000', DATA_DIR: '/tmp/x', LIBRARY_DIR: '/lib' });
  assert.deepEqual([c.port, c.dataDir, c.libraryDir], [9000, '/tmp/x', '/lib']);
});
test('rejects bad port', () => assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/));
```

- [ ] **Step 3: Run** `node --test server/config.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 4: Implement `loadConfig` in `server/config.ts`.** Repo root = two levels up from `import.meta.dirname`.
- [ ] **Step 5: Run** `node --test server/config.test.ts && npm run typecheck` — Expected: PASS, no type errors.
- [ ] **Step 6: Commit** `feat: project scaffold and server config`.

---

### Task 2: Shared protocol types and validators

**Files:**
- Create: `shared/protocol.ts`, `shared/protocol.test.ts`

**Interfaces:**
- Produces (exact):

```ts
export type Role = 'device' | 'preview' | 'browser';
export type BootPath = 'live' | 'script-src' | 'cached' | 'dev';
export interface Prefs { units: 'C' | 'F'; clock24h: boolean }
export interface SlideInstance { id: string; type: string; enabled: boolean; durationSec: number; settings: Record<string, unknown> }
export interface DisplayConfig { version: number; slides: SlideInstance[]; prefs: Prefs }
export interface SensorInfo { id: string; device: string; name: string; type: string; kind: string; units: string; value: string }
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type Command =
  | { name: 'pause' } | { name: 'resume' } | { name: 'next' } | { name: 'prev' }
  | { name: 'goto'; slideId: string }
  | { name: 'interrupt'; slideId: string; holdSec: number }
  | { name: 'reload' };
export type ClientMessage =
  | { t: 'hello'; role: Role; displayVersion: string; loaderVersion: string; bootPath: BootPath; viewport: [number, number]; deviceId: string | null }
  | { t: 'status'; slideId: string | null; paused: boolean; fpsLimit: number | null }
  | { t: 'sensorCatalog'; sensors: SensorInfo[] }
  | { t: 'log'; level: LogLevel; msg: string; data?: unknown; at: number };
export type ServerMessage = { t: 'config'; config: DisplayConfig } | { t: 'command'; command: Command };
export function parseClientMessage(raw: string): ClientMessage | null;
export function parseCommand(v: unknown): Command | null;
```

- [ ] **Step 1: Write failing tests** — `parseClientMessage`: valid `hello` round-trips; `hello` with role `'admin'` → `null`; non-JSON → `null`; `log` with `level: 'fatal'` → `null`; `status` with `slideId: null` accepted. `parseCommand`: `{name:'goto',slideId:'a'}` ok; `{name:'goto'}` → `null`; `{name:'interrupt',slideId:'a',holdSec:0}` → `null` (holdSec must be > 0); `{name:'explode'}` → `null`.
- [ ] **Step 2: Run** `node --test shared/protocol.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** hand-written type guards (no schema library).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat: shared protocol types and validators`.

---

### Task 3: SQLite store

**Files:**
- Create: `server/store.ts`, `server/store.test.ts`

**Interfaces:**
- Consumes: `DisplayConfig`, `SlideInstance`, `Prefs` (Task 2).
- Produces:

```ts
export class StoreError extends Error {}
export interface Store {
  getConfig(): DisplayConfig;
  setSlides(slides: SlideInstance[]): DisplayConfig;   // replaces list; order = array order; bumps version
  patchPrefs(p: Partial<Prefs>): DisplayConfig;        // bumps version
  close(): void;
}
export function openStore(dbPath: string): Store;      // creates dirs + schema; seeds on first open
```

Tables: `meta(key TEXT PRIMARY KEY, value TEXT)` (holds `version`, `prefs` JSON), `slides(id TEXT PRIMARY KEY, position INTEGER, type TEXT, enabled INTEGER, duration_sec INTEGER, settings TEXT)`. Plan 3 will add `playlists` — don't create it now.
Seed: `[{ id:'clock-1', type:'clock-weather', enabled:true, durationSec:20, settings:{} }, { id:'test-card-1', type:'test-card', enabled:false, durationSec:15, settings:{ fps:30 } }]`, prefs `{ units:'C', clock24h:false }`, version `1`.

- [ ] **Step 1: Write failing tests** (temp dir per test via `fs.mkdtempSync`):
  - `seeds defaults` → two slides as above, `version === 1`.
  - `setSlides persists order and bumps version` → reopen store from same file, order preserved, version 2.
  - `rejects duplicate ids` → `throws StoreError /duplicate/`, then `getConfig()` unchanged (version still 1).
  - `rejects durationSec < 3` and `empty type` → `StoreError`, unchanged.
  - `patchPrefs merges` → `{units:'F'}` keeps `clock24h:false`; rejects `units:'K'`.
- [ ] **Step 2: Run** `node --test server/store.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** with `DatabaseSync`; `setSlides` validates first, then runs `DELETE` + inserts inside `BEGIN`/`COMMIT`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat: sqlite store for slides and prefs`.

---

### Task 4: WebSocket hub

**Files:**
- Create: `server/hub.ts`, `server/hub.test.ts`

**Interfaces:**
- Consumes: `Store` (Task 3), protocol types and `parseClientMessage` (Task 2), `ws`.
- Produces:

```ts
export interface LogEntry { at: number; role: Role; level: LogLevel; msg: string; data?: unknown }
export interface ClientInfo { id: number; role: Role; displayVersion: string; loaderVersion: string; bootPath: BootPath; viewport: [number, number]; connectedAt: number }
export interface CurrentStatus { role: Role; slideId: string | null; paused: boolean; fpsLimit: number | null; at: number }
export interface Hub {
  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void;
  broadcastConfig(): void;
  sendCommand(c: Command): number;            // number of clients reached
  clients(): ClientInfo[];
  current(): CurrentStatus | null;
  catalog(): SensorInfo[];
  logs(since?: number): LogEntry[];
  close(): void;
}
export function createHub(opts: { store: Store; logLimit?: number /* default 2000 */ }): Hub;
```

Rules: on `hello`, register the client and send `{t:'config'}`. `status` and `sensorCatalog` are accepted from `device`, or from `browser` only when no `device` is connected; always ignored from `preview`. Logs from every role are kept (ring buffer, oldest dropped) and also printed to stdout as `[role] level msg`. Messages before `hello` other than `hello` are ignored. Invalid messages are logged as a hub `warn`, not fatal.

- [ ] **Step 1: Write failing tests** using a real `http.Server` on port 0 and `ws` clients:
  - `hello gets config` → client receives `{t:'config', config.version:1}`.
  - `preview status ignored, device status kept` → preview sends status `a`, device sends status `b` → `current().slideId === 'b'`, `role === 'device'`.
  - `browser status used only without device`.
  - `catalog only from device` → preview catalog ignored.
  - `sendCommand reaches all` → device + preview connected → returns 2, both receive `{t:'command'}`.
  - `log ring buffer` → `logLimit: 3`, send 5 logs → `logs().length === 3`, oldest dropped.
  - `disconnect removes client` → `clients()` empty after close.
- [ ] **Step 2: Run** `node --test server/hub.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** with `new WebSocketServer({ noServer: true })`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat: websocket hub with roles, status, logs`.

---

### Task 5: Bundle watcher, HTTP routes, main, dev control page

**Files:**
- Create: `server/bundle.ts`, `server/http.ts`, `server/http.test.ts`, `server/main.ts`, `server/dev-control.html`

**Interfaces:**
- Consumes: `AppConfig` (Task 1), `Store` (Task 3), `Hub` (Task 4), `parseCommand` (Task 2).
- Produces:

```ts
// bundle.ts
export interface BundleSource { current(): { version: string; code: string } | null; onChange(cb: () => void): void; close(): void }
export function watchBundle(filePath: string): BundleSource;   // version = first 12 hex of sha256(code); re-reads on fs.watch, debounced 200 ms
// http.ts
export function createServer(opts: { config: AppConfig; store: Store; hub: Hub; bundle: BundleSource }): http.Server;
```

Routes (all with CORS headers; JSON bodies ≤ 1 MB; JSON errors as `{error: string}`):
| Method + path | Behavior |
|---|---|
| `GET /` | HTML with links to `/dev`, `/widget/lcd-rotator.icuewidget`, `/api/state` |
| `GET /dev` | `server/dev-control.html` |
| `GET /display/manifest.json` | `{version, url:'/display/display.js?v=<version>'}`; 503 if no bundle |
| `GET /display/display.js` | bundle code, `text/javascript`, `Cache-Control: no-store`; 503 if none |
| `GET /widget/lcd-rotator.icuewidget` | file at `widgetPackagePath` as attachment; 404 if missing |
| `GET /api/state` | `{config, clients, current, displayVersion}` |
| `PUT /api/slides` | body `SlideInstance[]` → `store.setSlides` → `hub.broadcastConfig()` → 200 `config`; `StoreError` → 400 |
| `PATCH /api/prefs` | body `Partial<Prefs>` → same pattern |
| `POST /api/commands` | body → `parseCommand`; invalid → 400; else `{reached}` |
| `GET /api/logs?since=<ms>` | `hub.logs(since)` |
| `GET /api/sensors` | `hub.catalog()` |
| `GET /ws` (upgrade) | `hub.handleUpgrade` |

`main.ts`: `loadConfig(process.env)` → `openStore(dataDir/rotator.db)` → `createHub` → `watchBundle` → on bundle change, `hub.sendCommand({name:'reload'})` → listen; logs `LCD Rotator on http://<host>:<port>`. `dev-control.html`: buttons for pause/resume/prev/next, a table of slides (enable checkbox, duration, `test-card` fps field) saved via `PUT /api/slides`, `current()` status polled every 2 s, and a log tail from `/api/logs`. Plain HTML + inline JS, no build.

- [ ] **Step 1: Write failing tests in `server/http.test.ts`** (server on port 0, temp data dir, fake `BundleSource`):
  - `CORS on every response` incl. 404 and `OPTIONS /api/commands` → 204.
  - `manifest 503 without bundle`, then with bundle → `version` matches and `url` contains it.
  - `PUT /api/slides invalid JSON → 400` and `duplicate ids → 400` with store unchanged.
  - `PUT /api/slides valid → 200` and a connected ws client receives the new config.
  - `POST /api/commands {name:'explode'} → 400`; `{name:'next'}` → `{reached:0}`.
  - `body over 1 MB → 413`.
- [ ] **Step 2: Run** `node --test server/http.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `bundle.ts`, `http.ts`, `main.ts`, `dev-control.html`.
- [ ] **Step 4: Run** `npm test && npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Manual check** — `mkdir -p dist/display && echo 'window.x=1' > dist/display/display.js && node server/main.ts`, then `curl -s localhost:8787/display/manifest.json` → JSON with version; edit the file → server logs a version change. Stop server.
- [ ] **Step 6: Commit** `feat: http routes, bundle watcher, dev control page`.

---

### Task 6: Rotation state machine

**Files:**
- Create: `display/rotation.ts`, `display/rotation.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Scheduler { now(): number; setTimeout(fn: () => void, ms: number): unknown; clearTimeout(h: unknown): void }
export interface RotationSlide { id: string; durationMs: number; selfTimed: boolean }
export const SELF_TIMED_CAP_MS = 600_000;
export class Rotation {
  constructor(sched: Scheduler, onShow: (id: string | null) => void);
  setSlides(slides: RotationSlide[]): void;
  start(): void; pause(): void; resume(): void; next(): void; prev(): void;
  goto(id: string): void;
  interrupt(id: string, holdMs: number): void;
  done(id: string): void;
  readonly current: string | null;
  readonly paused: boolean;
}
```

Behavior (each is a test):
- `start` shows the first slide; after its `durationMs` shows the next; wraps to the first.
- Every advance calls `onShow`, even when the id is unchanged (single-slide list).
- `selfTimed` slide: no duration timer; `done(id)` advances; `done` for a non-current id is ignored; forced advance after `SELF_TIMED_CAP_MS`.
- `pause` stops advancing; `resume` restarts the current slide's full duration. `next`/`prev`/`goto` while paused change slide and stay paused.
- `goto` / `interrupt` with an unknown id do nothing.
- `interrupt(id, holdMs)` shows `id`; after `holdMs` re-shows the slide that was current before (full duration), keeping the paused state. A second interrupt during the hold replaces the hold but keeps the original return target.
- `setSlides drops current` → shows the slide now at the same index, clamped to the end.
- `setSlides keeps current` → no `onShow`, timer not reset.
- `empty list` → `onShow(null)` once; `next()` on an empty list doesn't call `onShow` again and schedules nothing.

- [ ] **Step 1: Write failing tests** with a fake `Scheduler` (manual clock: `advance(ms)` runs due timers in order).
- [ ] **Step 2: Run** `node --test display/rotation.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement `Rotation`.** No DOM, no globals.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat: display rotation state machine`.

---

### Task 7: Display connection, config cache, sensors, logger

**Files:**
- Create: `display/connection.ts`, `display/config-cache.ts`, `display/sensors.ts`, `display/log.ts`, and a `*.test.ts` for each.

**Interfaces:**
- Consumes: `Scheduler` (Task 6), protocol types (Task 2).
- Produces:

```ts
// connection.ts
export function backoffMs(attempt: number): number;   // 1000 * 2^attempt, capped at 30000
export class Connection {
  constructor(opts: { url: string; sched: Scheduler; WebSocketImpl?: typeof WebSocket;
                      onOpen(): void; onMessage(m: ServerMessage): void; onClose?(): void });
  start(): void;
  send(m: ClientMessage): void;   // queues while closed (max 200, drop oldest); flushes on open
  close(): void;                  // no further reconnects
  readonly connected: boolean;
}
// config-cache.ts
export const CONFIG_KEY = 'rotator.config';
export function loadCachedConfig(storage: Storage): DisplayConfig | null;   // null on missing/corrupt
export function saveCachedConfig(storage: Storage, c: DisplayConfig): void; // swallows quota errors
// sensors.ts
export interface SensorPlugin {
  asyncResponse: { connect(cb: (id: string, value: unknown) => void): void };
  sensorValueChanged: { connect(cb: (id: string, value: string) => void): void };
  getAllSensorIds(req: string): void; getSensorName(req: string, id: string): void;
  getSensorDeviceName(req: string, id: string): void; getSensorType(req: string, id: string): void;
  getSensorKind(req: string, id: string): void; getSensorUnits(req: string, id: string): void;
  getSensorValue(req: string, id: string): void;
}
export interface SensorSource {
  list(): Promise<SensorInfo[]>;
  value(id: string): string | null;                         // latest known
  subscribe(cb: (id: string, value: string) => void): () => void;
}
export function pluginSensorSource(plugin: SensorPlugin, sched: Scheduler, timeoutMs?: number /* 4000 */): SensorSource;
export function mockSensorSource(sched: Scheduler): SensorSource;   // fixed catalog incl. 'iCUE LINK TITAN II: Coolant Temp', 'iCUE LINK TITAN II: Pump', 'Package', 'Load'; values drift every 1 s
export function waitForSensorPlugin(win: any, sched: Scheduler, timeoutMs: number): Promise<SensorPlugin | null>;
// log.ts
export interface Logger { debug(msg: string, data?: unknown): void; info(...): void; warn(...): void; error(...): void }
export function createLogger(send: (m: ClientMessage) => void, now: () => number): Logger;  // also console.*
export function captureGlobalErrors(win: Window, log: Logger): void;  // error + unhandledrejection → log.error
```

`getAllSensorIds` may answer with an array, a JSON string, or a comma-separated string; normalize all three.
`waitForSensorPlugin` resolves on `pluginSensorsdataproviderEvents.onInitialized`, or right away if `pluginSensorsdataprovider_initialized` is true, else `null` after the timeout.

- [ ] **Step 1: Write failing tests**
  - connection (fake WebSocket class + fake scheduler): reconnect delays follow `backoffMs` (1000, 2000, 4000 … 30000); attempt counter resets after a successful open; queued messages are flushed in order on open; queue keeps the newest 200; `close()` stops reconnects; malformed server JSON is ignored.
  - config-cache (happy-dom `localStorage`): round-trip; corrupt JSON → `null`; a `setItem` that throws doesn't propagate.
  - sensors: a fake plugin that answers via `asyncResponse` on a later tick → `list()` returns `SensorInfo[]`; all three id-list formats; a method that never answers → that field is `''` after the timeout and `list()` still resolves; `subscribe` gets `sensorValueChanged` and `value()` returns the latest.
  - log: `warn('x', {a:1})` sends `{t:'log', level:'warn', msg:'x', data:{a:1}, at}`; `captureGlobalErrors` turns a dispatched `ErrorEvent` into `level:'error'`.
- [ ] **Step 2: Run** `node --test display/` — Expected: FAIL.
- [ ] **Step 3: Implement** the four modules.
- [ ] **Step 4: Run** `node --test display/ && npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: display connection, config cache, sensors, logger`.

---

### Task 8: Slide API, stage, slides registry, two slides

**Files:**
- Create: `display/slide-api.ts`, `display/stage.ts`, `display/stage.test.ts`, `scripts/gen-slides.mjs`, `slides/README.md`, `slides/clock-weather/display.ts`, `slides/test-card/display.ts`, `slides/slides.test.ts`

**Interfaces:**
- Consumes: `Logger`, `SensorSource` (Task 7), `Prefs`, `SlideInstance` (Task 2).
- Produces:

```ts
// slide-api.ts
export type SettingKind = 'text' | 'number' | 'boolean' | 'select' | 'sensor' | 'location' | 'playlist' | 'duration';
export interface SettingField { key: string; label: string; kind: SettingKind; default: unknown;
                                options?: { value: string; label: string }[]; min?: number; max?: number }
export interface SlideContext {
  settings: Record<string, unknown>; prefs: Prefs;
  sensors: { value(id: string): string | null; onChange(cb: () => void): () => void };
  api(path: string, init?: RequestInit): Promise<Response>;   // fetch(`${server}/api/slides/${type}${path}`)
  done(): void; log: Logger; now(): number;
}
export interface MountedSlide { show(): void; hide(): void; update(settings: Record<string, unknown>, prefs: Prefs): void;
                                destroy(): void; fps?: number; selfTimed?: boolean }
export interface SlideModule { type: string; name: string; version: string; settings: SettingField[];
                               mount(root: HTMLElement, ctx: SlideContext): MountedSlide }
// stage.ts
export const DEFAULT_FPS = 5;
export class Stage {
  constructor(opts: { root: HTMLElement; registry: Map<string, SlideModule>;
                      makeContext(inst: SlideInstance, prefs: Prefs): SlideContext;
                      setFps(fps: number): void; log: Logger });
  sync(instances: SlideInstance[], prefs: Prefs): void;  // mount new, update changed settings/prefs, destroy removed
  show(id: string | null): boolean;                       // false if not mounted or show() threw
  selfTimed(id: string): boolean;
  readonly mountedIds: string[];
}
// display/slides.generated.ts (generated)
export const registry: Map<string, SlideModule>;
```

Stage rules: each instance gets its own `<section class="slide" data-slide-id>` absolutely positioned at 1256×696. `show` crossfades (CSS `opacity` transition, 400 ms) and sets `setFps(mounted.fps ?? DEFAULT_FPS)`. Unknown type or a throwing `mount`/`show` → `log.error` with the slide id, return `false`. `show(null)` shows a built-in `#nothing` card (time + "No slides enabled").
`gen-slides.mjs` scans `slides/*/display.ts` and writes imports of each default export into `registry`, keyed by `module.type`. It fails if the folder name differs from `type`.
`clock-weather`: big time (honors `prefs.clock24h`), weekday and date, and a weather row showing `—` (filled in by Plan 2). No settings yet. `fps: 5`.
`test-card`: a bar sweeping across the full 1256 px, a large readout of the measured rAF fps, and the requested fps. Settings `[{key:'fps', label:'Frame rate', kind:'number', default:30, min:5, max:60}]`, `fps` = setting.
`slides/README.md`: the folder contract, the `SlideModule` interface, "external data goes through your server part, never fetch other domains from the display", and the `npm run gen:slides` step.

- [ ] **Step 1: Write failing tests**
  - `stage.test.ts` (happy-dom): `sync` mounts one section per instance; re-sync with changed settings calls `update`, not a remount; removed instance → `destroy` + section gone; `show` sets fps from the module and falls back to 5; unknown type → `show` returns `false` and logs; `mount` throwing → `false` + logged, other slides unaffected; **all slides fail** → every `show` returns `false`, no exception escapes; `show(null)` shows `#nothing`.
  - `slides/slides.test.ts`: each module in `registry` has a `type` equal to its folder name, a non-empty `name`, and settings with unique keys; `clock-weather` mounted in happy-dom renders a time matching `/\d{1,2}:\d{2}/`; with `clock24h:true` at 15:05 it shows `15:05`.
- [ ] **Step 2: Run** `npm run gen:slides && node --test display/stage.test.ts slides/` — Expected: FAIL.
- [ ] **Step 3: Implement** the API types, stage, generator and both slides.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat: slide module API, stage, clock and test-card slides`.

---

### Task 9: Display boot and bundle build

**Files:**
- Create: `display/main.ts`, `display/main.css` (imported by `main.ts` and inlined by esbuild as a `<style>` element created at runtime), `scripts/build-display.mjs`

**Interfaces:**
- Consumes: everything in Tasks 6–8.
- Produces: `dist/display/display.js` (IIFE). Globals it reads and writes:
  - Reads `window.__rotatorBoot: { path: BootPath; serverUrl: string; loaderVersion: string } | undefined` (set by the loader; absent → `{ path:'dev', serverUrl: location.origin, loaderVersion:'none' }`).
  - Sets `window.__rotatorBooted = true` **synchronously as its first statement** (the loader checks this).
  - Exposes `window.__rotator = { rotation, stage, connection }` for the smoke test.

Boot order: set `__rotatorBooted` → work out the role → logger + `captureGlobalErrors` → `Connection` to `serverUrl` with `/ws` (`http`→`ws`); on every open send `hello` (role, display version = bundle version from `__rotatorBoot` or `"dev"`, `loaderVersion`, `bootPath`, `[innerWidth, innerHeight]`, `device.deviceId` or `null`) → render from `loadCachedConfig` right away if present → on `config`: `saveCachedConfig`, `stage.sync`, `rotation.setSlides` (enabled only, `durationMs = durationSec*1000`, `selfTimed = stage.selfTimed(id)`), start the rotation once → on `command`: map to rotation calls; `reload` → `location.reload()` → `rotation` `onShow` → `stage.show(id)`; on `false` → `log.warn` and `setTimeout(() => rotation.next(), 1000)` → send `status` on every show, pause or resume, and every 10 s. `setFps(n)`: when `iCUE` exists, `iCUE.fpsLimit = n`, then read it back and include it in `status.fpsLimit` → sensors: `waitForSensorPlugin(window, sched, 10000)`; plugin → `pluginSensorSource`, else `mockSensorSource` when role is `browser`; role `device` sends `sensorCatalog` once per connection. Every 60 s log `info('memory', performance.memory)` when it's available.
`build-display.mjs`: esbuild `bundle`, `format:'iife'`, `target:'chrome130'`, `loader: {'.css':'text'}`, outfile `dist/display/display.js`; `--watch` flag supported.

- [ ] **Step 1: Implement** `main.ts`, `main.css` and `build-display.mjs` (wiring only; the logic is already tested).
- [ ] **Step 2: Run** `npm run build:display && ls -la dist/display/display.js` — Expected: the file exists and is under 200 KB.
- [ ] **Step 3: Manual check** — `npm start`, open `http://localhost:8787/dev` in a desktop browser plus a second tab with a tiny local HTML page that loads `/display/display.js`. Simplest: also serve `GET /display/dev.html`, a 1256×696 page that loads the bundle. Add that route in `server/http.ts` along with a test in `http.test.ts`. Expected: the clock shows; enabling `test-card` in `/dev` and pressing Next shows the sweep; the `/dev` status shows `role browser`.
- [ ] **Step 4: Commit** `feat: display boot wiring and bundle build`.

---

### Task 10: Loader widget, packaging, end-to-end smoke

**Files:**
- Create: `widget/index.html`, `widget/loader.js`, `widget/loader.css`, `widget/manifest.template.json`, `widget/translation.json`, `widget/resources/icon.svg`, `scripts/package-widget.mjs`, `scripts/smoke.mjs`

**Interfaces:**
- Consumes: `/display/manifest.json` and `/display/display.js` (Task 5), the `__rotatorBooted` / `__rotatorBoot` contract (Task 9).
- Produces: `dist/widget/lcd-rotator.icuewidget`; `window.__rotatorBoot` set before the display runs.

`manifest.template.json`: id `com.jonmatthews.lcdrotator`, name `LCD Rotator`, version `1.0.0`, plus the device, version and plugin values from Global Constraints. `permissions` are filled in by the packager: one `url` entry per host with `port`.
`index.html`: one `x-icue-property` named `serverUrl` (textfield; default filled in by the packager), a group containing it, `<div id="app"></div>`, `<div id="fallback" hidden>`, `loader.js` at the end of `<body>`. ASCII-only head.
`loader.js` (plain ES2020, no imports, `LOADER_VERSION = '1'`):
1. Run once on the first of the three start triggers.
2. `serverUrl` = `window.serverUrl` (iCUE property) → `?server=` query param → baked-in default.
3. Live: fetch `/display/manifest.json` (5 s timeout) → fetch the code → `runInline(code)` (a new `<script>` element with `textContent = code`) → if `window.__rotatorBooted` is set, cache `{version, code}` under `localStorage['rotator.bundle']`, path `live`. If inline didn't boot, inject `<script src=manifest.url>` and wait up to 5 s → path `script-src`.
4. If live fails and there's a cache → `runInline(cached.code)` → path `cached`.
5. Otherwise show `#fallback` (time + date + "Waiting for server…") and retry every `?retry=` ms (default 30000). On success, hide the fallback.
6. Always set `window.__rotatorBoot = {path, serverUrl, loaderVersion}` before running the display code.

`package-widget.mjs`: env `SERVER_HOSTS` (default `my-server.internal,192.168.1.50`), `SERVER_PORT` (default `8787`). Copy `widget/` to `dist/widget-src/`, write the manifest permissions and the `serverUrl` default (`http://<first host>:<port>`), then run `icuewidget validate dist/widget-src` and `icuewidget package dist/widget-src` → move the output to `dist/widget/lcd-rotator.icuewidget`. Exit non-zero on validation failure.
`smoke.mjs`: puppeteer-core with `executablePath` `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` (override with `CHROME_PATH`), viewport 1256×696. It starts `server/main.ts` as a child process on a free port with a temp `DATA_DIR`, opens `file://…/dist/widget-src/index.html?server=http://127.0.0.1:<port>&retry=2000`, and asserts each scenario below with a 15 s timeout. It prints `SMOKE PASS` or the failing step, and exits non-zero on failure.

- [ ] **Step 1: Write `scripts/smoke.mjs`** with these scenarios, in order:
  1. **live boot** — `__rotatorBoot.path === 'live'`; `GET /api/state` lists a `browser` client with `bootPath:'live'`; `.slide[data-slide-id="clock-1"]` is visible.
  2. **command** — `PUT /api/slides` enables `test-card-1` and sets both slides to `durationSec:3`, then `POST /api/commands {name:'next'}` → `current().slideId === 'test-card-1'`.
  3. **logs** — `page.evaluate(() => { throw new Error('smoke-boom') })` from a `setTimeout` → `/api/logs` contains `smoke-boom`.
  4. **server down keeps rotating** — kill the server → within 10 s the visible slide id changes at least once (3 s durations).
  5. **cached boot** — reload with the server still down → `__rotatorBoot.path === 'cached'`, a slide is visible.
  6. **fallback** — clear `localStorage`, reload → `#fallback` is visible.
  7. **recovery** — restart the server on the same port → within 10 s `#fallback` is hidden and `path === 'live'`.
  8. **reload on new bundle** — touch `dist/display/display.js` (append a comment) → the page reloads (detect with a `window` marker set before) and reconnects.
- [ ] **Step 2: Run** `npm run smoke` — Expected: FAIL (the loader doesn't exist yet).
- [ ] **Step 3: Implement** the `widget/` files and `package-widget.mjs`.
- [ ] **Step 4: Run** `npm run smoke` — Expected: `SMOKE PASS`. Also `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat: loader widget, packaging, end-to-end smoke test`.

---

### Task 11: Device hand-off (a) — install on the Titan and verify the open items

This is a manual task with Jon. Nothing is installed without him.

**Files:**
- Modify: `docs/superpowers/specs/2026-11-25-lcd-rotator-design.md` (Constraints table + Open items)

- [ ] **Step 1:** `npm run package:widget && npm start`. Tell Jon to remove the **Rotator Probe** widget, then download `http://my-server.internal:8787/widget/lcd-rotator.icuewidget` on the PC and install it on the Titan.
- [ ] **Step 2: Live boot** — `/api/state` shows a `device` client and a `preview` client, the device with `bootPath` `live` or `script-src`, and viewport `[1256, 696]`. Record which path worked (this settles whether inline `<script>` text runs in the widget).
- [ ] **Step 3: fpsLimit ceiling** — in `/dev`, enable `test-card` at fps 30, then 60. Read `status.fpsLimit` and the on-screen measured fps, and ask Jon whether the sweep looks smooth at each. Record the highest value the device honors.
- [ ] **Step 4: Cached boot** — stop the server. Ask Jon to restart iCUE (or toggle the widget off and on). Confirm on the photo or screen that slides still rotate. Start the server again → `bootPath` in `/api/state` from the next connect shows what ran (`cached` expected).
- [ ] **Step 5: Preview behavior** — ask Jon to open and close the widget's settings in iCUE. Read `/api/logs` and the `clients()` connect times to see whether the device instance restarted.
- [ ] **Step 6:** Update the spec's Constraints table and strike or annotate Open items 1, 2 and 4 with the measured results. If inline scripts didn't run, note that the cached path needs a different mechanism and flag it for Plan 2.
- [ ] **Step 7: Commit** `docs: record device hand-off (a) results`.
