# 5-day forecast and weather radar slides — Design

Date: 2026-11-28
Status: approved 2026-11-28 (Jon: "5 day forecast slide, how about a weather radar slide?" → radar "Close up" → "Go")

## Intent

Two more weather slides using the one weather location in Settings: the week ahead at a glance, and a close-up
radar loop that answers "is rain about to hit the house, and which way is it moving?"

## 5-day forecast (`weather-forecast`, "5-day forecast")

- Five columns (today first): weekday, weather icon, high / low, chance of rain.
- A bar per day showing its low–high range against the whole five days' span.
- Settings location and weather units; Open-Meteo daily forecast through the slide's server part, cached 30 min
  per place and units. No location → "Set a weather location in Settings".
- No settings of its own.

## Weather radar (`weather-radar`, "Weather radar")

- Base map: CARTO basemaps (OpenStreetMap data), `dark_all` for dark themes and `light_all` for the light ones
  (daylight, watch). Radar: NWS NEXRAD base reflectivity (N0Q) mosaic tiles from the Iowa Environmental Mesonet,
  timestamped layers every 5 minutes, US only.
- Centred on the Settings location with a dot; a small time stamp for the frame shown; attribution in a corner
  ("Radar NWS · IEM", "© OpenStreetMap © CARTO").
- Settings: zoom (about 50 / 100 / 300 miles across, default 50), loop on/off (default on). The loop plays the
  last hour (12 frames), holds the newest, repeats; off shows the newest only.
- The display assembles tiles (it only talks to our server); the server part proxies and caches them: base map
  tiles on disk (long-lived), radar tiles in memory/disk per timestamp; the frame list refreshed every 5 minutes.
- Radar unreachable: the last frames dimmed with "Radar offline". No location → the Settings hint.

## Constraints

- The display never fetches other sites; all through `/api/slides/<type>/`.
- Polite to the free services: identifying User-Agent (no personal details), caching, a few requests per
  5 minutes at most while the slide is in the rotation; nothing when it isn't.
- Both themes (dark/light) readable; desktop control page unchanged apart from the two new types.

## Approaches (radar)

1. Server proxies tiles, display assembles the grid (chosen): little server work, tiles cache well.
2. Server stitches a full image per frame (ffmpeg): fewer display requests, but CPU every 5 minutes and
   re-renders for every zoom/theme.
3. RainViewer: free tier cut in Jan 2026 (past only, low zoom); NWS via IEM is better for the US.

## Left to the builder

Tile maths, exact zooms per setting, colours/opacity of the radar layer, frame timing, cache sizes.

## Changes while building (2026-11-28)

- **Base map is OpenStreetMap, not CARTO.** CARTO's tiles now come back watermarked "API KEY REQUIRED". OSM's
  standard tiles need no key; the server keeps each on disk and fetches it again after a week (OSM's tile policy),
  serving the old copy if that fails. OSM only comes light, so the display darkens it with a CSS filter on dark
  themes (and calms it a little on light ones). Credit: "Radar: NWS via IEM · Map © OpenStreetMap contributors".
- **Zooms are about 50 / 100 / 200 miles** (map zoom 11 / 10 / 9); 300 miles falls between two zoom levels.
