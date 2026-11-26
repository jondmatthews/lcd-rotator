# Theme Backgrounds Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each theme can have one uploaded background image, shown dimmed and blurred behind every slide, with live brightness and blur sliders on the control page.

**Architecture:**
- The server accepts an upload, checks its type by magic bytes, normalizes it with ffmpeg into a 1256×696 JPEG named by content hash, and serves it with immutable caching.
- `DisplayConfig.backgrounds` carries the file and slider values for each theme.
- The display keeps two stacked `#bg` layers under the slides and cross-fades between them. Opacity is the brightness and `filter: blur()` is the blur.

**Tech Stack:** Node 26 (type stripping, `node --test`, `node:sqlite`), ffmpeg/ffprobe (`/opt/homebrew/bin`), happy-dom, Preact+htm, puppeteer-core.

**Spec:** `docs/superpowers/specs/2026-11-26-theme-backgrounds-design.md`. Themes come from `docs/superpowers/specs/2026-11-26-slide-themes-design.md`.

## Global Constraints

- Background per theme: `{ file: string; brightness: number; blur: number } | null`. Old configs have none, which means `null` for every theme.
- Brightness: 0.05–0.40, default 0.15, step 0.01. Blur: an integer 0–24 px, default 6. Out-of-range or non-numeric values get a 400; they are never silently clamped.
- Uploads:
  - JPEG, PNG or WebP, detected by magic bytes. Anything else is a 415.
  - Over 15 MB (15 × 1024 × 1024 bytes) is a 413.
  - An unknown theme is a 404.
  - If ffmpeg fails or times out (20 s), the response is a 422, the old image is kept, and no temp files are left behind.
- Output:
  - ffmpeg `-vf scale=1256:696:force_original_aspect_ratio=increase,crop=1256:696 -frames:v 1 -q:v 3`, as a JPEG.
  - File `<theme>-<first 12 hex of sha256(output)>.jpg` in `DATA_DIR/backgrounds/`.
  - Replacing or removing an image deletes the old file.
- Serving:
  - `GET /media/backgrounds/<file>` accepts only `^[a-z]+-[0-9a-f]{12}\.jpg$`.
  - Headers: `Content-Type: image/jpeg`, `Cache-Control: public, max-age=31536000, immutable`.
- Display:
  - The image URL is `boot.serverUrl + '/media/backgrounds/' + file`. Never `data:` or `blob:`.
  - The layer extends `2 × blur` px past each panel edge.
  - Cross-fade 400 ms. No per-frame work.
- No `alert`/`confirm`/`prompt`; Remove uses `ConfirmDialog`.
- CORS allowed methods gain `DELETE`.
- Commits are signed: `SSH_AUTH_SOCK=~/.ssh/agent.sock git commit …`.

## Review Focus

1. **A file with valid magic bytes but corrupt data.** The response is 422 with a readable message; the previous image and config are unchanged; nothing is left in `DATA_DIR/backgrounds/` or the temp directory.
2. **Replacing an image.** The new file gets a new name and the old file is deleted. The LCD shows the new image without a stale cached copy.
3. **Switching themes when only one has an image.** The display fades to black, and back again.
4. **Old cached config with no `backgrounds`.** The display shows no layer and doesn't crash.
5. **Path traversal or odd names on `/media/backgrounds/`**, for example `..%2Frotator.db` or `signal-XYZ.jpg`. Always a 404.

---

### Task 1: Background data in config and store

**Files:**
- Modify: `shared/protocol.ts`, `server/store.ts`
- Test: `shared/protocol.test.ts`, `server/store.test.ts`

**Interfaces:**
- Produces:
  - In `shared/protocol.ts`:
    - `export interface Background { file: string; brightness: number; blur: number }`
    - `export type Backgrounds = Record<Theme, Background | null>`
    - `DisplayConfig.backgrounds: Backgrounds`
    - `export const BG_DEFAULTS = { brightness: 0.15, blur: 6 }`
    - `export const BG_LIMITS = { brightness: [0.05, 0.4], blur: [0, 24] }`
    - `export function normalizeBackgrounds(raw: unknown): Backgrounds`: a `null` entry for each theme; drops malformed entries.
  - On `Store`:
    - `setBackgroundFile(theme: Theme, file: string): { config: DisplayConfig; previous: string | null }`. Keeps the current sliders, or `BG_DEFAULTS` for a theme with no image.
    - `patchBackground(theme: Theme, p: { brightness?: number; blur?: number }): DisplayConfig`. Throws `StoreError` when out of range, and `StoreMissing` (a new subclass of `StoreError`) when the theme has no image.
    - `clearBackground(theme: Theme): { config: DisplayConfig; previous: string | null }`
  - All three bump `version`, but not `slidesVersion`.

- [ ] **Step 1: Write the failing tests.**
  - protocol:
    - `normalizeBackgrounds(undefined)` deepEquals `{instrument:null, signal:null}`
    - malformed entries (missing file, brightness a string) become `null`
    - a valid entry passes through
  - store:
    - a fresh store has `getConfig().backgrounds` of `{instrument:null, signal:null}`
    - `setBackgroundFile('signal','signal-aaaaaaaaaaaa.jpg')` → `backgrounds.signal` deepEquals `{file:'signal-aaaaaaaaaaaa.jpg', brightness:0.15, blur:6}`, `previous === null`, `version` bumped, `slidesVersion` unchanged
    - after `patchBackground('signal',{brightness:0.3})`, setting a new file keeps brightness 0.3 and returns the old file as `previous`
    - `patchBackground('signal',{brightness:0.5})`, `{brightness:0.04}`, `{blur:25}`, `{blur:2.5}` and `{brightness:'x'}` all throw `StoreError`, and the stored values are unchanged
    - `patchBackground('instrument',{blur:3})` with no image throws `StoreMissing`
    - `clearBackground('signal')` returns `previous` and sets `null`
    - values survive a reopen
- [ ] **Step 2: Run `npm test`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - Store everything in the meta key `backgrounds` as JSON. A missing key means none.
  - `getConfig` returns `backgrounds: normalizeBackgrounds(json('backgrounds', {}))`.
  - Validate inside the transaction before writing.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass. Fix any test fixtures that build a full `DisplayConfig` by adding `backgrounds: { instrument: null, signal: null }`.
- [ ] **Step 5: Commit** `feat: per-theme background settings in config and store`.

### Task 2: Image intake (type sniffing and ffmpeg normalize)

**Files:**
- Create: `server/backgrounds.ts`, `server/backgrounds.test.ts`
- Modify: `server/config.ts` (`ffmpegPath`, from `FFMPEG_PATH`, default `'ffmpeg'`)

**Interfaces:**
- Produces:
  - `export type ImageKind = 'jpeg' | 'png' | 'webp'`
  - `export function sniffImage(buf: Buffer): ImageKind | null`
    - JPEG: `FF D8 FF`
    - PNG: `89 50 4E 47 0D 0A 1A 0A`
    - WebP: `RIFF` + 4 bytes + `WEBP`
  - `export class ImageError extends Error {}`
  - `export function normalizeImage(input: Buffer, opts?: { ffmpegPath?: string; timeoutMs?: number }): Promise<Buffer>`
    - Writes the input to a fresh `fs.mkdtemp` directory and spawns ffmpeg with the Global Constraints arguments, writing `out.jpg`.
    - Rejects with `ImageError` on a non-zero exit, a timeout (kill the process), or an empty output.
    - Always removes its temp directory.
  - `export function backgroundFileName(theme: Theme, jpeg: Buffer): string`
  - `export const BG_FILE_RE = /^[a-z]+-[0-9a-f]{12}\.jpg$/`

- [ ] **Step 1: Write the failing tests.**
  - `sniffImage` recognizes each signature and returns `null` for `Buffer.from('hello')`, an empty buffer and `'RIFF....AVI '`.
  - `backgroundFileName('signal', buf)` matches `BG_FILE_RE`, is stable for the same bytes and differs for different bytes.
  - With real ffmpeg (skip the test when `spawnSync('ffmpeg',['-version']).status !== 0`):
    - Generate a 3000×1000 PNG with `ffmpeg -f lavfi -i color=c=red:s=3000x1000 -frames:v 1 -f image2pipe -vcodec png -`.
    - `normalizeImage` returns a JPEG (`sniffImage` gives `'jpeg'`).
    - `ffprobe -v error -show_entries stream=width,height -of csv=p=0 -` on the output prints `1256,696`.
  - A PNG signature followed by garbage rejects with `ImageError`.
  - A test using `/bin/sleep` as `ffmpegPath` with `timeoutMs: 200` rejects with `ImageError` in under 2 s.
  - After every case, no new `rotator-bg-*` directories remain under `os.tmpdir()`.
- [ ] **Step 2: Run `node --test server/backgrounds.test.ts`.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement as specified.** The temp prefix is `rotator-bg-`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(server): image sniffing and ffmpeg normalize for backgrounds`.

### Task 3: Background API and media route

**Files:**
- Modify: `server/http.ts`, `server/main.ts`
- Test: `server/http.test.ts`

**Interfaces:**
- Consumes: Task 1's store methods and Task 2's functions.
- Produces:
  - `ServerOpts.normalizeImage?: (b: Buffer) => Promise<Buffer>`. Defaults to the real one with `config.ffmpegPath`; tests inject a fake.
  - Routes:
    - `PUT /api/backgrounds/:theme`: raw body → `{config}`
    - `PATCH /api/backgrounds/:theme`: `{brightness?, blur?}` → `{config}`
    - `DELETE /api/backgrounds/:theme` → `{config}`
    - `GET /media/backgrounds/:file`
  - Each change calls `hub.broadcastConfig()`.

- [ ] **Step 1: Write the failing tests.** Use a fake `normalizeImage` that returns `Buffer.concat([JPEG_MAGIC, input.subarray(0, 8)])`.
  - PUT a PNG-signature body to `/api/backgrounds/signal`:
    - The response is 200, `config.backgrounds.signal.file` matches `BG_FILE_RE`, and the file exists in `<DATA_DIR>/backgrounds/`.
    - GET `/media/backgrounds/<file>` → 200 with `image/jpeg` and `public, max-age=31536000, immutable`, and its body equals the fake's output.
  - PUT a different body: the old file is deleted and the new one exists.
  - Errors:
    - PUT `'hello'` → 415
    - PUT 15 MB + 1 byte → 413
    - PUT to `/api/backgrounds/neon` → 404
    - a fake that throws `ImageError('bad')` → 422 with `error` containing `bad`; the previous image is still configured and its file is still on disk
  - PATCH:
    - `{brightness:0.25}` → 200 with that value
    - `{brightness:0.9}` → 400
    - on `instrument` with no image → 404
  - DELETE → 200 with `backgrounds.signal === null`, and the file is gone.
  - Media route:
    - `/media/backgrounds/..%2Fr.db` → 404
    - `/media/backgrounds/signal-XYZ.jpg` → 404
    - a well-formed name that doesn't exist → 404
  - A WebSocket client receives a config broadcast with the new `backgrounds.signal` after a PUT.
- [ ] **Step 2: Run `npm test`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `readBuffer(req, max)` mirrors `readJson`, including the 413 path.
  - Match `^/api/backgrounds/([a-z]+)$` before the `switch`, and use `isTheme` for the 404.
  - Map `StoreMissing` → 404, `ImageError` → 422, and `StoreError` → 400 (already the case).
  - Write the new file before `setBackgroundFile`. Delete `previous` only after the store commit, and ignore an ENOENT.
  - Add `DELETE` to the CORS methods.
  - `main.ts` needs no change beyond config. The default normalizer lives in `createServer`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(server): background upload, sliders, removal and media route`.

### Task 4: Display background layer

**Files:**
- Create: `display/background.ts`, `display/background.test.ts`
- Modify: `display/main.ts` (create the layer before `new Stage`, and apply it in `applyConfig`), `display/main.css`

**Interfaces:**
- Consumes: `Background` and `normalizeBackgrounds` (Task 1).
- Produces:
  - `export function bgLayerStyle(bg: Background, serverUrl: string): { image: string; opacity: string; filter: string; inset: string }`
    - image: `url("<serverUrl>/media/backgrounds/<file>")`
    - opacity: `String(brightness)`
    - filter: `blur(<blur>px)`
    - inset: `-<2×blur>px`
  - `export function createBackground(root: HTMLElement, opts: { serverUrl: string; preload(url: string): Promise<void>; log: Logger }): { apply(bg: Background | null): void }`
    - Inserts two `.bg-layer` divs as the first children of `root`.
    - `apply` with a new file preloads it. On success it styles the idle layer and swaps `data-on`, so CSS does the 400 ms cross-fade. On failure it logs `warn` and keeps the current layer.
    - `apply` with the same file only updates opacity, filter and inset, with no preload.
    - `apply(null)` turns both layers off.
    - The real `preload` uses `new Image()` with onload and onerror.

- [ ] **Step 1: Write the failing tests** (happy-dom, a fake `preload` that resolves or rejects on demand).
  - `bgLayerStyle({file:'signal-aaaaaaaaaaaa.jpg',brightness:0.15,blur:6},'http://h:8787')` deepEquals the four strings above (inset `-12px`).
  - After `createBackground`, the first two children of root are `.bg-layer`.
  - `apply(bgA)`, then await the preload: exactly one layer has `data-on`, and its `style.opacity` is `'0.15'`.
  - `apply({...bgA, brightness:0.3})` makes no new preload call, and the same layer's opacity becomes `'0.3'`.
  - `apply(bgB)`: `data-on` moves to the other layer.
  - `apply(null)`: no layer has `data-on`.
  - A rejected preload: the logger got a `warn`, and the layer that was on stays on.
  - A slow preload for `bgA` overtaken by `apply(null)` must not switch `bgA` on when it resolves. Use a request counter, the same pattern as clock-weather.
- [ ] **Step 2: Run `node --test display/background.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - CSS in `main.css`:
    - `.bg-layer` is `position:absolute; background-size:cover; background-position:center; opacity:0; transition: opacity 400ms ease; pointer-events:none`.
    - `.bg-layer[data-on]` takes its opacity from the inline style through `--bg-opacity`. Set the inline `--bg-opacity` and use `opacity: var(--bg-opacity)` under `[data-on]`.
  - In `applyConfig`: `background.apply(normalizeBackgrounds(raw.backgrounds)[config.prefs.theme])`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(display): per-theme background layer with brightness, blur and cross-fade`.

### Task 5: Backgrounds on the control page

**Files:**
- Modify: `control/api.ts`, `control/pages/Settings.ts`, `control/styles.css`
- Test: `control/pages/Settings.test.ts`, `control/api.test.ts`

**Interfaces:**
- Consumes: `THEMES`, `BG_LIMITS` and `BG_DEFAULTS`.
- Produces, in `api.ts`:
  - `putBackground(theme: Theme, file: Blob): Promise<{config: DisplayConfig}>`: raw body with `Content-Type: file.type || 'application/octet-stream'`.
  - `patchBackground(theme, p)` and `deleteBackground(theme)`.

- [ ] **Step 1: Write the failing tests.**
  - api: `putBackground('signal', blob)` sends PUT `/api/backgrounds/signal` with the blob as body. A 415 response throws an `ApiError` whose message comes from the server's `error`.
  - Settings, with state where `backgrounds.signal = {file:'signal-aaaaaaaaaaaa.jpg', brightness:0.15, blur:6}` and `instrument` is null:
    - A "Backgrounds" section has one row per theme.
    - The Signal row has an `<img>` whose src ends `/media/backgrounds/signal-aaaaaaaaaaaa.jpg`.
    - It has a brightness range input (min 5, max 40, value 15) and a blur range input (min 0, max 24, value 6).
    - The Instrument row has an upload control and no sliders.
    - Firing `change` on the brightness input with value 25 calls `patchBackground('signal',{brightness:0.25})`.
    - Firing `change` on the Instrument file input with a File calls `putBackground('instrument', thatFile)`.
    - Clicking "Remove" opens the `role="dialog"` ConfirmDialog. Cancel makes no call; Confirm calls `deleteBackground('signal')`.
- [ ] **Step 2: Run `node --test control/pages/Settings.test.ts control/api.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Section: an eyebrow "Backgrounds" with one row per theme: thumbnail at 16:9, about 120 px wide, `object-fit: cover`, `loading=lazy`.
  - Upload is a styled `<label class="btn">` wrapping a visually hidden `<input type=file accept="image/jpeg,image/png,image/webp">`. Its label reads "Replace" when an image exists.
  - Sliders:
    - `input` updates a local value shown as "15%" / "6 px"; `change` sends the PATCH.
    - Each slider is paired with a `<label>`.
  - Show an upload-in-progress state on the button, and show errors through the existing `Notice` with `explain()`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass, including `control/no-popups.test.ts`.
- [ ] **Step 5: Commit** `feat(control): per-theme background upload, brightness and blur sliders`.

### Task 6: End-to-end check (screenshots; nothing deployed)

- [ ] **Step 1: Start a throwaway server** from the branch on port 8797 with a scratch `DATA_DIR`.
  - Generate a test photo: `ffmpeg -f lavfi -i testsrc2=s=4000x2250 -frames:v 1 photo.jpg`.
  - PUT it to `signal` and confirm the response.
  - With puppeteer on `/display/dev.html` set to the Signal theme, screenshot at brightness 0.15/blur 6, then at 0.40/0, then at 0.05/24.
  - Switch to Instrument (no image) and confirm both layers are off.
  - Screenshot the control page's Settings at 390 px wide.
- [ ] **Step 2: Check the results.**
  - Text stays readable at 0.40.
  - At blur 24 there's no dark rim at the edges.
  - The thumbnail and sliders lay out cleanly on a phone.
  - Stop the server.
- [ ] **Step 3: Run `npm run smoke`.** Expected: SMOKE PASS.
