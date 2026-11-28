# Control Page UX Pass — Design (Plan 4)

Date: 2026-11-27
Status: approved 2026-11-27 (Jon: "1 - 5, and 7 - Do them in whatever order you want.")
Source: the UX review of 2026-11-27 (desktop flows; accessibility and phones out of scope: "It's fine this
works well on desktop. I really want you to think about the UX").

## Intent

The control page works, but the pieces don't show how they connect, and the Videos page doesn't scale to
a self-filling trailer playlist. Make the connections visible, make the long lists calm, show the LCD on
the Now page, and make saving behave the same everywhere.

## In scope (review items)

1. **Slide ↔ playlist links.** The Slides summary names the playlist a Video slide plays. Each playlist on
   the Videos page says which slide plays it, or "Not on the LCD" with a one-click fix.
2. **Compact video rows** and one **Downloading** strip for everything not yet playable.
3. **Playlists as a list** (left column on desktop) instead of a dropdown.
4. **Now page shows the LCD**: a live preview, and on a video its poster, title, progress, the next video
   and **Skip video**.
5. **Slides saves as you go** like every other page (no Save bar); Remove has Undo.
7. **Slides odds and ends**: an Add-slide picker with descriptions; overlay sensor hidden from the summary
   (and the form) when the overlay is off; "Click", not "Tap".

Not in scope: #6 (moving Sensors into Settings): Jon: "really an non issue". Phones (must not break;
stacked layout is enough), accessibility audits.

## Approaches (builder's calls, Jon delegated the how)

- **Live preview** — reuse the display's preview mode (`/display/thumb.html`) with a new **follow** mode
  that shows the slide the LCD is on, in the LCD's theme. Rejected: screenshots from the LCD (iCUE gives no
  capture), a second WebSocket display (would count as a client and log).
- **Video progress** — the LCD reports the playing range and position with its status; the Now page
  advances it locally from the server's timestamp. Rejected: frequent position messages.
- **"Play this playlist on a slide"** — a server endpoint that changes (or adds) the Video slide in one
  step. Rejected: the page editing the slide list itself (version races with the Slides page).
- **Slides saving** — debounced autosave (about 0.6 s after the last change, one save in flight at a time,
  the latest edit wins), the existing version check kept. Remove happens at once with an Undo notice.
  Rejected: keeping the draft model (Jon chose consistency).

## How it works

### Slides page

- Autosave as above. A small status by the page lead: "Saving…", "Saved", or the problem (invalid
  duration etc., nothing is sent until it's fixed). A 409 reloads the list and says so.
- "Show now" saves first if needed, then shows.
- Remove slide: gone at once, a notice "Removed Video · Undo" (about 8 s) puts it back where it was.
- Add slide: an "Add slide" button opens a small menu of slide types with a one-line description each
  (`description` on each slide module, served by `/api/slide-types`). The new slide opens for editing.
- Summary: a Video slide reads e.g. "Up to 1 min each · Plays Main · Videos per visit 2 · Show time and a
  temperature · CPU temp". A setting field can say `when: '<boolean key>'`: it's hidden in the form and the
  summary while that switch is off (used by the overlay's temperature).

### Videos page

- **Left: Playlists.** Each: name, count, a trailers badge if it has a feed, and "On Video slide" /
  "Not on the LCD". "+ New playlist" at the bottom. Selecting one shows it on the right.
- **Right: the playlist.**
  - Header: name, a line "Played by Video slide · 2 per visit · up to 1 min each", or a warning "Not on
    the LCD" with **Play on <slide>** (one video slide), a choice (several) or **Add a video slide**
    (none); a "⋯" menu with Rename and Delete playlist.
  - Add: Upload a file, a YouTube link field; dropping a file on the playlist uploads it.
  - The trailer feed panel (unchanged behaviour).
  - **Downloading strip** for videos not yet playable (queued / downloading / converting with no file):
    "Converting Avengers: Doomsday 25% · 15 waiting", expandable to the list, each with Cancel. Failed
    ones stay as rows (with Retry).
  - **Compact rows** for the rest: drag handle, poster, title, "2:31 · Whole video", a status only when
    not plain Ready. Actions on hover: Play now (icon), Edit, "⋯" (Move to <playlist>, Move up, Move
    down, Delete). Edit opens inline as today.
- Server: `GET /api/videos` gains `videoSlides: { id, enabled, playlist, itemsPerVisit, durationSec }[]`
  (playlist resolved: a missing one counts as Main). `POST /api/playlists/:id/play-on { slideId | null }`
  points that Video slide at the playlist, or (null) adds an enabled Video slide for it, through the
  store's slide versioning; it broadcasts the config.

### Now page

- The hero card gets a 16:9 **live preview** (iframe of `/display/thumb.html?follow=1`) beside the text.
  Follow mode: the LCD's theme, rotation paused, and every poll it shows `current.slideId`.
- On a video slide the preview is the playing video's **poster**, with the title, a progress bar and
  "1:12 / 2:31", "Next: <title>", and a **Skip video** button next to the transport.
- Protocol: `status` gains `video: { id, posSec, startSec, endSec, nextId } | null` (older displays: null).
  The display sends it whenever a video starts or the status is sent for another reason. The Now page
  shows `posSec + (now − status.at)`, clamped to the range. (Pause stops the rotation, not the video, so the
  time keeps running; the LCD reports again each time a paused video loops. Changed after review.)
- Command `nextVideo`: the video slide on screen moves to its next video (it counts as played; a visit that
  has played its N videos ends as usual; while paused it plays the next video and loops it instead). Ignored on
  other slides.
- Copy: "Click a slide to show it now."

## Constraints

- Existing tests keep passing or are updated to the new structure; smoke updated for the Slides flow.
- Desktop first; narrow windows stack the two Videos columns (no phone-specific work).
- No browser popups (`alert/confirm/prompt`); dialogs and menus are in-page.

## Left to the builder

Exact styling, menu component, debounce timing, how the preview frame is sized.
