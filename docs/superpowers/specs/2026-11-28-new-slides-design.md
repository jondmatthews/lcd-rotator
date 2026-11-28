# Eight New Slide Types — Design (Plan 5)

Date: 2026-11-28
Status: approved 2026-11-28 (Jon: "let's do everything else and NASA picture of the day"; UniFi: "it's the
default gateway for this mac. I'll make the keys. There are a bunch of cameras. Build options accordingly")
On hold (Jon): Coming soon posters, Calendar, Countdown.

## Intent

More good things on the LCD: space pictures, Jon's photos, ambient visuals, richer weather, sensor graphs,
a cooling view, his security cameras and his network. Desktop control page as before.

## The slides

| Type (folder) | Name | What it shows | Data |
|---|---|---|---|
| `nasa-apod` | NASA picture of the day | Today's picture full screen, title + date, optional caption | server: api.nasa.gov |
| `weather-detail` | Weather detail | Now, next 12 hours, air quality, UV, sunrise/sunset | server: Open-Meteo forecast + air-quality |
| `sensor-history` | Sensor history | Line graphs of the role sensors over 15/30/60 min | server records readings |
| `cooling` | Cooling | Every fan and pump (RPM) with coolant and ambient temps | display: all sensors |
| `ambient` | Ambient | Animated visuals (starfield, gradient flow, aurora) + optional clock | display only |
| `photo-frame` | Photo frame | Jon's photos with a slow pan/zoom | server: uploaded photos |
| `unifi-camera` | Camera | One camera, a cycle through cameras, or a 2×2 grid | server: UniFi Protect |
| `unifi-network` | Network | WAN down/up now + 10 min graph, clients, devices online, gateway | server: UniFi Network |

## Shared plumbing (built first)

1. **Server parts get context and can send bytes.** `SlideServerPart` gains `init?(ctx)` called once at
   start with `{ dataDir, now, fetch, secret(name), sensorValues(), sensorMap(), log }`, and a response may be
   `{ status, bytes: Buffer, contentType, cacheSeconds? }` (images). Requests with an image body reach the
   part as a Buffer (photo uploads).
2. **Integration secrets** live server-side in the store (`meta`), never in the display config: UniFi host
   (default `192.168.0.1`), UniFi Network key, UniFi Protect key, NASA key (optional; DEMO_KEY otherwise).
   Settings gets an **Integrations** card: the fields (keys write-only, shown as "…abcd"), and **Test
   connection** for UniFi ("Network: 23 clients · Protect: 8 cameras" or the error).
3. **UniFi client** (`server/unifi.ts`): HTTPS to the console with its self-signed certificate accepted
   for that host only, `X-API-KEY`, 8 s timeouts; errors in words ("UniFi refused the Protect key").
4. **Display context**: `ctx.sensorList()` (every sensor iCUE reports, with units) for Cooling.
5. **Setting kinds**: `multi` (a list of checkboxes; options static, or loaded from the slide's server part
   via `source`), `select` may also take `source`, and `photos` (the Photo frame's album: thumbnails,
   upload, delete — the album belongs to that slide).

## Per-slide decisions

- **NASA** — fetched once a day (and at start), cached on disk with the image. A video day falls back to
  the latest picture (looking back up to 10 days). Settings: caption on/off. Fit: cover, with the picture
  never cropped by more than ~15% (else contain on a blurred copy, like portrait videos). Credit line
  ("NASA APOD · <copyright if any>").
- **Weather detail** — location (like the clock), weather units from prefs. Cached 15 min per place.
- **Sensor history** — the server samples the six role sensors every 5 s and keeps 60 min in memory.
  Settings: window (15/30/60 min), show (Temperatures / Loads / Both). Graphs redraw every 5 s.
- **Cooling** — fans and pumps are sensors in rpm; temps for coolant (role) and ambient/case if present.
  Setting `hide` (multi, from the sensors list) to drop ones Jon doesn't want. Bars scale per device.
- **Ambient** — style select, speed (slow/normal), clock on/off. 30 fps while visible, nothing when hidden.
- **Photo frame** — each Photo frame slide has its own album (upload JPEG/PNG/HEIC→JPEG via ffmpeg, like
  backgrounds; ≤ 25 MB each; stored under `DATA_DIR/photos/<slideId>/`). Settings: seconds per photo,
  order (shuffle / in order), pan & zoom on/off. Self-timed? No: the slide's Duration is the whole visit;
  photos change every N seconds within it and carry on next visit (cursor kept on the server).
- **Camera** — settings: mode (one camera / cycle / grid of 4), cameras (multi from Protect, used by cycle
  and grid; one select for "one camera"), seconds per camera (cycle), refresh rate. Snapshots go through
  the server, at most one fetch per camera per second whatever is watching; camera names shown small.
  If Protect is unreachable: the last snapshot dimmed with "Camera offline" (or a calm card).
- **Network** — gateway WAN rates (sampled every 5 s, 10 min kept), clients connected, devices online /
  total, gateway uptime. Units: Mbps/Gbps.

## Constraints

- The display never fetches other sites (widget permissions); everything comes through the server.
- Secrets never reach the display config, logs or GET responses.
- 6 control tabs stay (no new tab): albums live in the Photo frame slide's settings.
- Desktop-first control UI; slides drawn for the 1256×696 LCD, both themes.
- Tests: each server part with fakes (fetch/UniFi), display parts rendered in happy-dom where logic lives.

## Left to the builder

Visual design of each slide (within the theme system), exact UniFi response mapping (verified against
Jon's console once keys exist), cache timings.

## Changes while building and after review (2026-11-28)

- **NASA's APOD service is broken** (Nov 2026: every date, even the archive, comes back as the NASA website's
  logo titled "NASA Science"). The slide recognises that placeholder and, when APOD has nothing usable (looking
  back 3 days, or at once on a rate limit / server error), shows a **NASA Image Library** picture instead: one
  per day from a rotating list of space topics, credited as "NASA Image Library". An older APOD (today's not
  posted yet) is shown and looked for again every 30 minutes.
- **Photos**: JPEG, PNG and WebP only (no HEIC; iPhone "Most Compatible" exports JPEG). An album whose slide is
  deleted is removed after 24 hours (so Undo keeps it).
- **Private data isn't readable by other websites**: camera, photo, network and integration routes answer CORS
  only for the widget (Origin "null") and the control page. Changing the UniFi console address clears both
  keys, so they're never sent to a new host. (A full Host-header allowlist against DNS rebinding was left out:
  it could lock out however the LCD reaches the server.)
- **Network**: rates missing from UniFi's answer show "—"; no gateway found says so (tiles still shown); after
  30 s of failures the old numbers are dropped rather than shown as current.
- **Camera**: a camera's next picture replaces the current one only once loaded (cycle mode included); a tile
  still waiting isn't asked again.
- **Ambient** paints at most 30 times a second; previews on the control page draw one still frame (Camera
  previews load one picture, no polling).
- Cooling has no ambient/case temperature tile (not in this pass).
