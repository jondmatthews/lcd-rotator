# LCD Rotator — Design

Date: 2026-11-25
Status: approved 2026-11-25

## Intent

Jon has a Corsair iCUE LINK Titan II 360 AIO with a 5" widescreen LCD module. iCUE can show
widgets on it but has no way to switch between pages of widgets, and iCUE itself is unpleasant to
use. The goal is one full-screen widget that **rotates through slides on its own** (clock + weather,
system stats, video) and is **controlled from a web page served by a Docker container on the home
network**, so that after a one-time install, iCUE is out of the loop. Pushing new content —
especially changing which video plays — and pausing rotation should never require opening iCUE.

## Goals

- One widget, installed once, that fills the LCD and rotates through slides on a timer.
- Slides (first set):
  - **Clock + weather** — current time/date, current conditions and temperature.
  - **System stats** — CPU temp + load, GPU temp + load, coolant temp, pump RPM.
  - **Video** — plays from a playlist (details below). Always muted.
- A **control page** (any browser on the LAN) that can:
  - pause / resume rotation, go next / previous, jump to a specific slide;
  - reorder slides, enable/disable them, set each slide's duration;
  - manage the video playlist: add (upload, pick from a mounted library folder, or paste a
    YouTube URL), remove, reorder, set each item's play mode, and "play this now";
  - choose which sensor feeds each stat (from the sensor list the widget reports);
  - set the weather location and temperature units;
  - toggle the optional clock/temp overlay on the video slide (**default off**).
- New slide types, visual changes and bug fixes ship by **updating the server**, never by
  reinstalling the widget.
- **Slides are modular** so other people can contribute new slide types by adding one folder,
  without touching the engine (see "Slide modules").
- A slide type can appear **more than once** in the rotation (e.g. clock → video → stats → video).

## Phasing

- **v1** — everything in Goals, running **natively on Jon's Mac** (Node, Homebrew ffmpeg + yt-dlp).
  All video slides share **one playlist** and advance through it together.
- **After v1, in order of value (to-do list, not designed in detail here):**
  1. **Multiple playlists** — each video slide can use the shared playlist or its own. Supporting
     both is the target. v1's data model must make this additive (playlists are first-class records
     from day one; v1 just has one).
  2. **Alerts** — a generic way for something to interrupt the rotation: the screen flashes, jumps
     to the slide (or an alert card) that raised it, holds, then resumes. Raised by slide server
     parts (a fantasy scoring play, a close NFL game) or pushed from outside via a webhook
     (`POST /api/alerts`, e.g. from Home Assistant or a script). Open questions for later: priority,
     whether alerts override pause, quiet hours, de-duplication. **v1 must leave room for it:** the
     engine's rotation needs an "interrupt: show X for N seconds, then resume where you were"
     operation (also handy for "play now").
  3. **NFL scores** slide (uses alerts).
  4. **Fantasy football** slide (Jon's league scores — platform and credentials TBD; uses alerts).
  5. **Dockerize** — done together with Jon, final image **x86_64**, host TBD (media server or
     Proxmox). Not the builder's job alone; v1 must simply avoid Mac-only assumptions (paths via
     config/env, ffmpeg and yt-dlp found on `PATH`).

## Non-goals

- Embedding or wrapping other people's iCUE widgets. We rebuild what's needed.
- Sound. Video is always muted.
- Access from outside the home network, multiple users, or accounts.
- Supporting other LCD devices or layouts beyond the Titan's 1256×696 widget area (other sizes
  may happen to work; not a goal).

## Anti-goals (would make this a failure even if it technically works)

- Needing to open iCUE for routine changes (new video, pause, reorder, timing).
- The screen going blank, freezing, or showing an error page when the server is down or
  restarting. It should keep running on its last known state.
- Choppy video, or the widget eating noticeable GPU/CPU while showing a static clock.
- H.264/HEVC files silently failing to play (see constraints) — every video must be converted to a
  format the LCD can play before it is offered for playback.

## Constraints (measured on the real device, 2026-11-25)

A throwaway probe widget (`spike/`) was run on the Titan's LCD. Findings:

| Question | Result |
|---|---|
| Runtime | QtWebEngine 6.9.3 / Chromium 130, page loaded from `file:///C:/Users/<user>/AppData/Roaming/Corsair/CUE5/html_widgets/<id path>/index.html` |
| Device type | `pump_dashboard_lcd` (validator requires `min_app_version` ≥ 5.54, `min_framework_version` ≥ 1.10.0) |
| Usable area | **1256×696** CSS px at 1× (screen 1280×720; iCUE insets 12 px each side). Full area visible, no scaling. |
| Inline `<script>` with fetched bundle text | **Works on device** — the loader's live path and cached path both boot this way (2026-11-26). |
| Classic `<script src="http://server/…">` | Works. Runs **in the widget's context**: sees `window.plugins.Sensorsdataprovider` and `iCUE`. |
| Dynamic `import("http://server/….mjs")` | Works, same context, sees plugins. |
| iframe of server page | Works; `postMessage` round-trip works; iframe cannot see plugins (cross-origin). Not needed. |
| `fetch` by LAN IP and by hostname | Both work when declared as `url` permissions with port. |
| WebSocket / EventSource to server | Both work. |
| Open-Meteo (`api.open-meteo.com:443`) | Works. |
| Video: H.264, HEVC | **Do not play** (`canPlayType` = "no", MediaError 4). |
| Video: VP9, VP8, AV1 (WebM and MP4) | Play at 1280×720. |
| Render rate | rAF ran ~34 fps; video looked smooth to Jon. `iCUE.fpsLimit` reported 10. |
| `iCUE.fpsLimit` | **Writable at runtime; accepts at least 60** (read back 5, 30 and 60 on 2026-11-26). Test card at 30 and 60 looked smooth to Jon. |
| Sensors | 65 sensors, ~77 value-change events/sec. Kinds are mostly `default`, so sensors must be matched by device/name, not kind. Key ones: `iCUE LINK TITAN II: Coolant Temp` (°C), `iCUE LINK TITAN II: Pump` (RPM), `AMD Ryzen 9 9900X / Package` (kind `package`), `AMD Ryzen 9 9900X / Load`, `NVIDIA GeForce RTX 4070 Ti SUPER / Load` (kind `gpu-load`) and `Temp #1..#3`. Some sensors appear twice — once with an empty device name and empty value (stale) and once populated. |
| Sensor API | Raw plugin with `asyncResponse(requestId, value)`. **Use numeric request IDs** — with string IDs ("r1") the device returned no sensors (2026-11-26); the probe had silently fallen back to numbers. `sensorValueChanged(id, value)` delivers values as strings. |
| `onICUEInitialized` | **Did not fire** in the probe; the 3 s fallback timer started it. Properties (`serverUrl`) and the sensor plugin were available anyway. |
| Preview instance | iCUE runs a **second copy** in its settings preview (`iCUE.isPreview === true`, 472×262) at the same time, same `deviceId`. Opening/closing the widget's settings **restarts both copies** (device included; back live in ~1 s). After an iCUE restart the preview copy wasn't running until settings were opened. |
| `localStorage` | Works. Docs say `data:` and `blob:` URLs are always blocked. |
| Platform | Widget runs only on Windows; development happens on Jon's Mac (ssh from the PC). |

## Approaches considered

**Where the slide code lives** (the main decision):

- **A. Everything in the widget.** Server only stores config and media. Documented and safe, but every
  new slide or visual tweak means repackaging and reinstalling via iCUE — exactly what Jon wants to
  avoid. Rejected.
- **B. Thin loader widget + display code served by the server.** *Chosen.* The installed widget
  only loads `display.js` from the server; that code runs in the widget's own context with full
  sensor access (verified). Updates ship with the server.
- **B′. Loader that iframes a hosted page.** Also works, but the hosted page can't read sensors, so
  the loader would have to relay readings by `postMessage`. More moving parts for no gain over B.
  Kept only as a fallback.
- **C. Widget navigates to a hosted URL.** Dropped: the sensor API would almost certainly be lost
  on navigation.

**YouTube**: embed the YouTube player (ads, branding, embedding can be disabled, needs internet,
segment support is good) vs **download with `yt-dlp` in the container** and treat it as a normal
item. *Chosen: download* — cleaner on an always-on screen, works offline, all play modes behave the
same. Jon acknowledged it's against YouTube's ToS and is fine with it for personal local use.
`yt-dlp` must be kept updatable.

**Where the control plane runs**: on the gaming PC / on a home server in Docker / in the cloud.
*Chosen: Docker on a home server* (Jon's media-server Docker host or his Proxmox box — not yet
decided which; the design must not depend on it). **For v1 it runs natively on Jon's Mac**
(`192.168.1.50`, hostname `my-server.internal`, both verified reachable from the widget);
Docker comes last.

**Long video sources**: convert the whole file up front vs convert only the chosen range. Jon's
items are mostly single-digit minutes, but a scene from a movie is a wanted feature. *Chosen:
whole-file conversion for short sources, range-only conversion for long ones* (see Video intake).

## Architecture

```
 ┌──────────── Windows PC (iCUE) ────────────┐        ┌── Server (v1: Mac · later: Docker) ──┐
 │  Loader widget (installed once)           │  HTTP  │  rotator server (Node)               │
 │   index.html + loader.js                  │◄──────►│   /display/display.js  (slide code)  │
 │     └─ loads display.js ─► runs in-page   │   WS   │   /control/           (control UI)   │
 │          reads sensors via iCUE plugin    │◄──────►│   /ws                 (live channel) │
 │          plays /media/*.webm              │        │   /api/…              (REST)         │
 └───────────────────────────────────────────┘        │   ffmpeg + yt-dlp workers           │
                                                      │   DATA_DIR (db + media)             │
        any browser ──── /control/ ──────────────────►│   LIBRARY_DIR (optional, read-only) │
                                                      └──────────────────────────────────────┘
```

Three deliverables, one repo:

1. **Loader widget** (`widget/`) — packaged `.icuewidget`, installed once.
2. **Display** (`display/`) — the slide engine, built to a single JS bundle, served by the server.
3. **Server + control UI** (`server/`, `control/`) — one Node process (one Docker image later).

### 1. Loader widget

- Manifest: `supported_devices: [{ "type": "pump_dashboard_lcd" }]`, `min_app_version` 5.54,
  `min_framework_version` 1.10.0, `required_plugins: ["widgetbuilder.sensorsdataprovider:Sensors:1.0"]`,
  `url` permissions for the server host+port and `api.open-meteo.com:443`.
- The server host is **baked in at package time** (permissions are static). Packaging takes the host
  and port as inputs (e.g. `SERVER_HOST=… SERVER_PORT=… npm run package:widget`) and writes both
  the manifest permission and the default `serverUrl` property. Declaring both the IP and a hostname
  is fine (both verified).
- One iCUE property: `serverUrl` (textfield), defaulting to the baked-in URL. Nothing else in iCUE.
- Boot sequence:
  1. Start on whichever comes first: `onICUEInitialized`, `iCUE_initialized`, or a 3 s fallback timer
     (the event did not fire on device).
  2. Fetch `serverUrl + /display/manifest.json` → `{ version, url }`, then load `display.js` via a
     classic `<script>` tag.
  3. On success, also store the bundle text and version in `localStorage` as last-known-good.
  4. If the server is unreachable, run the cached bundle from `localStorage` instead (via a `<script>`
     element with inline text or `new Function`; `blob:`/`data:` URLs are blocked). **Must be verified
     on device** — see Open items.
  5. If there's no cache either, show a minimal built-in clock with a small "waiting for server" note,
     and retry every 30 s.
- The display can ask the loader to reload itself (new version deployed). Simplest form:
  `location.reload()`.
- The loader stays tiny and stable; it should almost never change.

### 2. Display (slide engine)

Runs inside the widget page, 1256×696, targets Chromium 130.

- **Instance role.** On start, reads `iCUE.isPreview`. Both device and preview instances connect,
  but the preview registers as `role: "preview"`. The server treats only the `device` instance as
  the source of truth for status ("now showing", playback position). Both instances obey commands so
  the preview stays representative. The preview instance never reports the sensor catalog or
  status, to avoid duplicates.
- **Connection.** One WebSocket to `/ws`, reconnecting with backoff. On connect it sends `hello`
  (role, display version, viewport, `deviceId`), receives the full `config`, then receives
  `command`s and `config` updates as they happen. Sends `status` on every slide/video change and as
  a heartbeat every 10 s. Sends `sensorCatalog` (id, device, name, type, kind, units) once per
  connect and when sensors are added or removed.
- **Offline behavior.** Last received `config` is persisted to `localStorage`. With no server it keeps
  rotating using that config. Video items that fail to load are skipped; if no video can play, the
  video slide is skipped. Weather shows the last value with its age until it can refresh.
- **Rotation.** Ordered list of enabled slides. Non-video slides last their configured duration.
  The video slide's length is decided by the playlist (below). Rotation can be paused. While
  paused, the current slide stays and video keeps looping the current item's range. Commands:
  `pause`, `resume`, `next`, `prev`, `goto(slideId)`, `playVideo(itemId)` (jump to the video slide and
  start that item, then continue the playlist from there).
- **Frame rate.** Sets `iCUE.fpsLimit` per slide: high for video (target 30, clamped to whatever
  max is found on device), low for static slides (5 is enough for a clock with seconds; stats ≈ 5).
- **Transitions.** Short crossfade between slides. Keep it cheap.
- **Sensors.** Uses the raw `Sensorsdataprovider` plugin with numeric request IDs (verified), subscribes
  to `sensorValueChanged`, and reads mapped sensor IDs from config. Values arrive as strings and are
  parsed. Display updates are throttled (≈1 Hz is plenty for numbers).
- **Slides:**
  - *Clock + weather*: large time, date, current temperature and conditions icon/text, today's high/low.
    Weather comes from Open-Meteo via the slide's server-side provider (cached, refreshed every
    15 min), using lat/lon from the slide's settings. No API key needed.
  - *System stats*: CPU temp + load, GPU temp + load, coolant temp, pump RPM. Six readouts laid out for
    1256×696. Missing or unmapped sensor shows "—", never an error. Units follow config (°C/°F).
  - *Video*: full-bleed `<video muted playsinline>` with `object-fit: cover`. Optional small corner
    overlay (time + one temp), default off.

### 3. Server + control UI (v1 on the Mac; Docker later)

- One process, one port (default 8787). Serves `/display/*` (bundle + manifest), `/control/*`
  (control UI), `/media/*` (converted videos, with HTTP range support), `/api/*` (REST), `/ws`.
- **CORS**: the widget runs from `file://`, so responses need `Access-Control-Allow-Origin: *`. The
  probe also sent `Access-Control-Allow-Private-Network: true`; keep it.
- **Storage**: `DATA_DIR` (a volume under Docker later) holds the database (single-user state: slides, playlist, settings,
  sensor mapping, last sensor catalog) and `DATA_DIR/media/` for converted files. Optional `LIBRARY_DIR`
  folder, read-only (e.g. part of the media library; a bind mount under Docker) that the control UI can browse.
- **Video intake pipeline** (job queue, one job at a time, cancellable, progress reported to the
  control UI over WS):
  - Sources: upload (multipart), file from `LIBRARY_DIR`, or YouTube URL (`yt-dlp`).
  - Output is always **VP9 WebM, no audio track, scaled/cropped to 1280×720 max**, at a bitrate
    tuned for a small screen, plus duration and a poster thumbnail.
  - **Short sources (≤ 5 min): convert the whole file.** All play modes available.
  - **Long sources (> 5 min, e.g. a movie scene):** first make a fast, low-quality **preview proxy**
    (small VP9 the control UI's scrubber can play in any browser) so Jon can choose the segment.
    Then convert **only the chosen range**. Changing the segment re-converts. `duration` + `random`
    is not offered for long sources (it would need the whole file).
  - The original source file is kept (in `DATA_DIR/sources/`) so re-conversion is possible; the control
    UI shows disk usage and lets Jon delete sources.
  - An item only enters the playlist as playable once conversion succeeds; failures are shown with the
    error in the control UI.
  - `yt-dlp` must be upgradable without rebuilding the image (e.g. a control-UI button or start-up
    self-update), since YouTube breaks it periodically.
- **Playlist item play modes:**
  - `full` — play to the end.
  - `segment` — play `start`→`end` (seconds).
  - `duration` — play N seconds starting at `start` (fixed), or at a random point if `random` is set.
- **Video slide length**: each visit to a video slide plays **one playlist item** in its mode, then
  rotation moves on; the next visit (of any video slide, in v1) plays the next item. Each video
  slide can instead be set to play a fixed number of items or a time budget per visit. Default: one
  item per visit.
- **Control UI** (desktop and phone browser):
  - *Now*: what's on screen (device instance status), pause/resume, prev/next, jump to slide.
  - *Slides*: reorder, enable/disable, duration per slide.
  - *Videos*: add (upload / library / YouTube URL), conversion progress, reorder, per-item mode and
    times (with a scrubber preview to choose segment points), delete, "play now".
  - *Sensors*: for each stat (CPU temp, CPU load, GPU temp, GPU load, coolant, pump), pick from the
    catalog the widget reported. Live values shown next to each choice. Defaults by name match:
    coolant = name contains "Coolant Temp"; pump = type `pump` with a value; CPU temp = kind
    `package`; CPU load = type `load` on the same device as CPU temp; GPU load = kind `gpu-load` on
    the device with the most sensors among GPUs (prefers the discrete card over integrated
    "Radeon(TM) Graphics"); GPU temp = that device's `Temp #1`.
    **Show only what's in use.** Jon uses only the RTX; iCUE's habit of listing every sensor is a big
    part of why it's painful. The picker for each stat shows the recommended sensor plus the few
    plausible alternatives from the *same* device. Everything else sits behind a collapsed "show all
    sensors". Hidden by default: stale duplicates (empty device name and value), sensors with no
    value, and the integrated GPU when a discrete GPU exists. Jon can hide whole devices (e.g. RAM
    timings, headset battery) and that choice is remembered.
  - *Settings*: weather location (city search → lat/lon via Open-Meteo geocoding), °C/°F, overlay
    toggle, 12/24 h clock.
- **Deploying display updates**: rebuilding the display bundle bumps its version (content hash).
  The server notices and sends connected displays a `reload` command; they pick up the new bundle.
- **Diagnostics channel**: the display forwards its `ctx.log()` output, uncaught errors, boot
  path taken (live / cached / fallback), fps limit in effect, and memory (`performance.memory` if
  available) to the server, which keeps a rolling log viewable in the control UI. This is built
  first so on-device problems can be debugged from the Mac without Jon relaying screenshots.
- **Auth**: none. LAN-only, single user (builder's call per Jon's goals; revisit if it's ever exposed).

### Slide modules

Slides are plug-ins so contributors can add a type by adding one folder.

- A slide **type** lives in `slides/<type>/` and has up to two parts:
  - **Display part** (required): exports `{ type, name, version, settings, mount(root, ctx) }`.
    `mount` returns `{ show(), hide(), update(settings), destroy() }` plus optional
    `fps` (wanted `iCUE.fpsLimit` while visible) and `durationPolicy` (`"fixed"` uses the slide's
    configured duration; `"self"` means the slide calls `ctx.done()` when finished, as video does).
  - **Server part** (optional): a **data provider** that fetches and caches external data
    (weather, scores) and exposes it at `/api/slides/<type>/…`.
  - `settings`: a declarative schema (field name, label, kind — text, number, boolean, select,
    sensor, location, playlist, duration — and default). The control UI renders each slide's
    settings form from it automatically; no control-UI code per slide.
- `ctx` is the only API a slide gets: current settings, sensor access (`ctx.sensor(role)` by mapped
  role, plus subscription), `ctx.api(path)` to its own server part, units/clock preferences,
  `ctx.done()`, `ctx.log()`. Slides never touch `window.plugins`, the WebSocket or other slides.
- **External data goes through the server, never straight from the widget.** The widget's network
  permissions are fixed at install time, so a slide that fetched a new domain directly would force
  a widget reinstall. Weather therefore also goes through a server-side provider (Open-Meteo stays
  declared in the manifest only as a harmless leftover/fallback).
- Slide **instances**: the rotation is a list of instances (`id`, `type`, `enabled`, `duration`,
  `settings`), so the same type can appear more than once. In v1 every video instance points at the
  one shared playlist; multiple playlists (after v1) only adds a `playlistId` setting.
- Types are registered at build time (a generated index of `slides/*`), bundled into the single
  `display.js`; server parts are loaded by the server at start-up.
- v1 ships three types: `clock-weather`, `system-stats`, `video`. A short `slides/README.md`
  explains how to write one.

### Repo layout and tooling

- `widget/` (loader), `display/` (engine), `slides/` (slide types), `server/`, `control/`,
  `spike/` (throwaway probe — keep until the open items below are verified, then delete).
  Docker files come in the later Dockerize step.
- v1 runs on the Mac: `npm run dev` / `npm start` starts the server on port 8787 bound to the LAN.
  Data directory, library folder, port, and tool paths come from env vars with Mac-friendly
  defaults (e.g. `DATA_DIR=./data`), so the Docker step only changes config.
- The widget is packaged with the server host baked in — for v1, `192.168.1.50` **and**
  `my-server.internal` (both declared; `serverUrl` defaults to the hostname so a DHCP change
  doesn't break it). It will be repackaged once for the Docker host later.
- TypeScript throughout. Display bundled to one file targeting Chrome 130. Server on Node with the
  built-in `node:sqlite` (no native deps). The Docker image (later) will include ffmpeg (with libvpx) and `yt-dlp`.
- Widget packaging uses Corsair's `icuewidget-cli` (`validate` + `package`). The server serves the
  latest `.icuewidget` for download so it can be installed from the PC's browser.
- The display must run in a normal desktop Chrome for development, with a **mock sensor provider**
  when `window.plugins` is absent, so most work doesn't need the PC.

## Open items to verify on the device (early, before building on them)

Only Jon can install a widget (iCUE GUI on the PC), so device checks are **batched into a few
hand-off points**: (a) the loader + diagnostics channel, which also answers items 1, 2 and 4 below;
(b) v1 feature-complete; (c) a soak run over several days for item 3. Each new `.icuewidget` is
downloadable from the server's root page.

1. ~~Highest `iCUE.fpsLimit`~~ — **resolved (a):** accepts at least 60; 30 and 60 look smooth. Video uses 30.
2. ~~Running the cached bundle~~ — **resolved (a):** inline `<script>` text runs; with the server down and
   iCUE restarted the LCD came back on the cached bundle, then reconnected when the server returned.
3. Behavior over days: memory growth of a long-running video page (consider a scheduled self-reload,
   e.g. nightly, if memory grows). Note: `performance.memory` on the device is bucketed to 10 MB steps,
   so the soak run needs another signal (e.g. DOM node count, a heartbeat of decoded-frame counts).
4. ~~Preview open/close~~ — **resolved (a):** it restarts both copies; harmless (live again in ~1 s).
5. Start-up with the server unreachable shows ~8 s of black before the cached bundle runs (3 s start
   delay + 5 s fetch timeout). Consider trying the cache first and upgrading to live in the background.

## Left to the builder

- Visual design of each slide and of the control UI (dark, legible at arm's length on a 5" screen).
- Choice of web frameworks/libraries for control UI and server, within the stack above.
- Exact WebSocket message shapes and DB schema.
- ffmpeg tuning (bitrate, CRF, speed) as long as output is VP9 WebM, no audio, ≤ 1280×720.
- Mock sensor data shape for desktop development.
