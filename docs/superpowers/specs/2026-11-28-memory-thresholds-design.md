# Display memory thresholds — Design (small change)

Date: 2026-11-28
Status: approved 2026-11-28 (Jon: "Let's decide on some sane thresholds"; "Yep include the reload")

## Intent

The display logged `memory {"used":10000000,"total":10000000}` every minute. iCUE's browser rounds
`performance.memory` (everything up to ~10 MB reads as 10,000,000), so the line said nothing. Replace it with
thresholds that catch a real leak in the display's JavaScript and recover from one without a person.

## Decisions

- Measure: `performance.memory.usedJSHeapSize` checked once a minute (JS heap only: not video decoding or GPU).
  No `performance.memory` → no checks.
- Under 150 MB: nothing logged (the Now page already shows the LCD is alive).
- 150 MB or more: one warning ("memory high", with MB); again only after another 50 MB of growth.
- 300 MB or more: the display reloads itself at the next slide change (never mid-slide or mid-video), logging
  why; at most once an hour (remembered in localStorage across the reload), so it can't loop.
- Not in preview mode (control-page thumbnails).

## Approaches

1. Thresholds + self-reload at a slide change (chosen).
2. Warnings only, Jon reloads by hand: a leak would go unnoticed until the screen froze.
3. Reload immediately at 300 MB: would cut off a slide or a video mid-play.

## Left to the builder

Names, where the check lives; while paused there is no slide change, so a due reload waits for one.
