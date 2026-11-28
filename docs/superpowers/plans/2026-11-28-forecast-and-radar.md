# 5-day forecast and weather radar — Implementation Plan

> For agentic workers: executed inline (superpowers:executing-plans), TDD per task, one fresh review at the end.

**Goal:** two slide types, `weather-forecast` and `weather-radar`, using the Settings weather location.
**Architecture:** each is a slide folder (`slides/<type>/display.ts` + `server.ts`), registered by `npm run gen:slides`.
Servers fetch upstream with `ctx.fetch`/injected fetch and cache; displays only call `ctx.api` / `ctx.apiUrl`.
**Spec:** docs/superpowers/specs/2026-11-28-forecast-and-radar-design.md

## Global constraints
- Display never fetches other sites. Upstream User-Agent `lcd-rotator/1.0 (home display)`; no personal data.
- Location from `prefs.location` (shared `toLocation`), units from `prefs.weatherUnits`; no location →
  "Set a weather location in Settings".
- Radar zooms: close 11 (~50 mi), wider 10 (~100 mi), region 9 (~200 mi). (Spec said 300; one zoom level gives
  ~200 or ~400, so 200.) Viewport 1256×696.
- Light map style for themes marked light in `shared/themes.ts` (`tone: 'light'`: daylight, watch); dark otherwise.

## Review focus
1. The radar server must not be an open proxy: only IEM N0Q/CARTO URLs it builds from validated ts/z/x/y/style.
2. Upstream politeness: tiles fetched only on request, cached (radar in memory by timestamp, base map on disk);
   frames list cached 2 min; concurrent identical requests share one fetch.
3. Tile maths at the location: the location's pixel lands at the centre of the 1256×696 view for every zoom.
4. Timers stop on hide/destroy; preview (ctx.thumb) draws the newest frame once, no loop.
5. Radar offline: keep last frames dimmed with "Radar offline"; never a blank map.

### Task 1: theme tone
- `shared/themes.ts`: THEMES entries gain optional `tone?: 'light'` on daylight and watch; `themeTone(id): 'dark'|'light'`.
- Test (display/theme.test.ts): themeTone('daylight') === 'light', ('watch') === 'light', ('signal') === 'dark', ('neon') === 'dark'.

### Task 2: forecast server (`slides/weather-forecast/server.ts`)
- `createForecastServer({ fetchImpl, now, baseUrl? })`, GET `/daily?lat&lon&units` → `{ days: {date, code, high, low, rain}[5], stale? }`.
  Open-Meteo `/v1/forecast` daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,
  forecast_days=5, timezone=auto, fahrenheit when F. Cache 30 min per (lat2,lon2,units); stale copy on failure; 502 without.
- Tests: maps 5 days and rounds; F adds temperature_unit; second call within 30 min no fetch; failure after a hit → stale;
  failure cold → 502; bad lat → 400; unknown path → 404.

### Task 3: forecast display (`slides/weather-forecast/display.ts`)
- 5 columns `.wf-day`: label "Today" then weekday short names from the date (UTC noon), icon (`weatherIcon`), high,
  low, rain (shown when ≥ 10 %), a range bar positioned by `rangeBar(low, high, min, max) → {left%, width%}` (exported).
- Refresh every 30 min while shown. update(): reload on location/units change.
- Tests: asks `/daily?lat=..&lon=..&units=F`; renders 5 days with Today + "Sat"/"Sun"…; rangeBar maths; no location → hint, no request.

### Task 4: radar server (`slides/weather-radar/server.ts`)
- `createRadarServer({ fetchImpl, now, dir? })` with `init(ctx)` using ctx.dataDir for the base-map disk cache.
- GET `/frames` → `{ frames: string[] (≤ 12, 'YYYYMMDDHHMM', oldest first), stale? }` from IEM
  `json/radar.py?operation=list&product=N0Q&radar=USCOMP&start&end` (last 65 min); cache 2 min; stale on failure; 502 cold.
- GET `/radar/<ts>/<z>/<x>/<y>.png` → IEM `/c/tile.py/1.0.0/ridge::USCOMP-N0Q-<ts>/<z>/<x>/<y>.png`; ts `^\d{12}$`,
  z ∈ {9,10,11}, 0 ≤ x,y < 2^z; memory cache (cap 600 tiles), in-flight dedupe, cacheSeconds 86400.
- GET `/base/<dark|light>/<z>/<x>/<y>.png` → CARTO `https://{a-d}.basemaps.cartocdn.com/{dark_all|light_all}/z/x/y.png`;
  disk cache `<dataDir>/slides/weather-radar/base/<style>/<z>/<x>/<y>.png`; cacheSeconds 30 days.
- Upstream non-image or error → 502 JSON. Anything else → 404.
- Tests for each rule above (fake fetch counting calls, temp dir).

### Task 5: radar display (`slides/weather-radar/display.ts`)
- Exported `tileGrid(lat, lon, z, w, h) → { tiles: {x, y, left, top}[] }` (Web Mercator; location pixel at w/2,h/2).
- Settings: `zoom` select (close/wider/region, default close), `loop` boolean (default true).
- Layers: base imgs; one radar layer per frame (opacity 0.8); location dot; time label (frame's local time, 12/24 h
  from prefs); attribution. Loop: 600 ms per frame, newest held 2.4 s; loop off or thumb → newest only, no timer.
  Frames refreshed every 5 min while shown; failure → `.wr-offline` badge and radar dimmed, last frames kept.
- Tests: tileGrid centring (and tile count covers the view) for each zoom; base URLs use light style on daylight;
  frames → one layer each, newest visible with loop off; thumb → no interval; offline badge; no location hint.

### Task 6: finish
- `npm test`, `npx tsc`, screenshots of both slides in a few themes via the thumb page, spec "changes" note, review, merge, deploy.
