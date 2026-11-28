# Video Slides — Design (Plan 3)

Date: 2026-11-26
Status: approved 2026-11-26
Parent: `2026-11-25-lcd-rotator-design.md` (Goals, Video intake, Playlist item play modes, Control UI → Videos).
Where this doc and the parent differ, this doc wins for Plan 3.

## Intent

The video slide is the main reason the rotator exists: Jon wants to change what plays on the LCD
from a browser, never from iCUE. Plan 3 delivers it for **short clips**: add a clip (upload or YouTube
link), it gets converted to something the LCD can play, it joins the playlist, and the video slide plays
it in the rotation. Movie-scene cutting (the parent's long-source proxy + range conversion) is a later
plan.

Jon's words: "Short clips first, let's not worry too much about the transcoding time for now."

## Goals

- **Add a video** from the Videos page:
  - **upload** a file from the browser (desktop or phone);
  - **paste a YouTube link**; the server downloads it with `yt-dlp`.
- **Convert every video in full** to what the LCD plays (parent constraint: H.264/HEVC never play;
  VP9 WebM does). A video joins the playlist as playable only once conversion succeeded.
- **One job at a time**, queued, with **live progress** (downloading %, converting %) and **cancel**.
  Failures show the reason, and the video can be retried or deleted.
- **Playlist**: one shared playlist (playlists are real records so more can be added later). Reorder,
  delete, rename, **Play now**.
- **Play modes** per video (parent): `full`; `segment` (start→end); `duration` (N seconds from a fixed
  start, or from a random point). The Videos page plays the converted file so Jon can pick points
  with **Set start here / Set end here** buttons, or type times.
- **Video slide** (`slides/video/`): full-bleed, always muted, plays one playlist item per visit (each
  video slide instance can change that to N items), then rotation moves on. The next visit of any
  video slide plays the next item. Optional corner overlay with time + one temperature, default off.
- **yt-dlp stays updatable** from the control page (YouTube breaks it periodically).
- **Show disk use** of videos and kept originals.

## Non-goals (this plan)

- Long-source tools: preview proxy, scrubbing a long file, range-only conversion. Every source is
  converted whole, however long; Jon accepts the time.
- Picking from a mounted library folder (`LIBRARY_DIR`): no library is mounted on the Mac mini yet.
- Multiple playlists, per-slide playlists (the `playlist` setting kind stays a placeholder that shows
  the one playlist).
- Running the server as a launchd service (Jon: "soon enough", separately). Docker.
- Sound. Sites other than YouTube.
- Converting faster (hardware encoders, tuning for speed).

## Anti-goals

- A video that shows up as playable and then fails on the LCD (black screen, frozen frame). Only
  files this server produced, verified by probing the output, are ever offered.
- The LCD going black or stalling on the video slide: a video that fails to load or stalls is skipped
  within a few seconds; if no video can play, the slide is skipped.
- Conversion making the LCD stutter or the control page unresponsive (the encoder runs as a separate
  process, at lower priority).
- The page memory on the LCD growing visit after visit (each visit releases the decoder).
- A pasted link or uploaded file being able to run commands, read files on the Mac, or make the
  server fetch arbitrary LAN addresses.

## Approaches

The parent design already chose the big things (download YouTube instead of embedding it; convert
everything to VP9 WebM; the slide plays from `/media/`). Calls made for this plan:

- **Scope — short clips first (Jon's pick)** vs the parent's whole video plan including movie scenes.
  Short clips first ships the slide end to end sooner; long-source tools are additive later.
- **Picking segment points — play the converted file on the Videos page (builder's call).** Since every
  file is converted in full, a desktop browser can play the result directly, so the parent's separate
  low-quality proxy isn't needed for short clips. Rejected: a second, phone-playable H.264 copy per
  video (Jon isn't concerned about phone control).
- **Portrait and odd-shaped videos — show the whole video over a blurred fill, with a per-video "Fill
  screen" switch (Jon's pick, option C).** Rejected: always crop to fill (cuts most of a vertical Short);
  blurred fill with no switch (no way out for the clip where cropping looks better).
- **yt-dlp — server-managed copy (builder's call)** vs only the Homebrew copy. Homebrew's yt-dlp
  refuses `yt-dlp -U`, so an "Update" button would have to shell out to `brew`, which won't exist in
  Docker. The server uses the copy in `DATA_DIR/bin/` when present, otherwise `yt-dlp` on `PATH`
  (Homebrew today). "Update yt-dlp" downloads the official standalone release for this platform from
  GitHub into `DATA_DIR/bin/` (and later runs its own `-U`). Works the same under Docker.
- **Progress to the control page — polling (builder's call)**, like the rest of the control page
  (`usePoll`), every 1 s while a job is active and every 10 s otherwise. Rejected: a new WebSocket
  channel for the control page (no other page uses one).

## How it works

### Data model (server, `node:sqlite`)

- `videos` table, one row per video: `id`, `title`, `source` (`upload` | `youtube`), `sourceUrl`
  (YouTube only), `status` (`queued` | `downloading` | `converting` | `ready` | `failed`),
  `progress` (0–1), `error`, `durationSec`, `width`, `height`, `file` (converted WebM name), `poster`
  (JPEG name), `bytes` (converted + original), `fit` (`whole` | `fill`), play settings (`mode`, `startSec`, `endSec`,
  `playSec`, `random`), `createdAt`.
- `playlists` (`id`, `name`) seeded with one playlist `main`, and `playlist_items` (`playlistId`,
  `videoId`, `position`). A new video is appended to `main` when added (it waits there, not playable,
  until ready).
- A schema migration adds these tables; existing data is untouched.
- `DisplayConfig` gains `playlists: { id, name, items: PlayItem[] }[]`, where `PlayItem` holds only
  **ready** videos: `id`, `title`, `file`, `poster`, `durationSec`, and the play settings. Changing
  which videos are ready, their order or play settings bumps the config version (display gets a new
  config); progress updates do not.

### Files

- `DATA_DIR/media/videos/<id>-<hash>.webm` and `<id>-<hash>.jpg` (poster), served at
  `/media/videos/<name>` with **HTTP Range** support (the LCD seeks to start points) and long-lived
  caching (a re-conversion gets a new name). Names are validated against a strict pattern before
  touching disk.
- `DATA_DIR/sources/<id>.<ext>`: the original download or upload, kept for re-conversion. Deleting a
  video deletes its converted file, poster and original.
- Temporary work in `DATA_DIR/tmp/`, cleared on start-up.

### Intake (server)

- **Upload**: `POST /api/videos` with the raw file body (like backgrounds) and the file name in a
  header, **streamed to disk** (no buffering in memory), limit **4 GB**. The first bytes are sniffed
  for a known video container (MP4/MOV, WebM/MKV, AVI, MPEG-TS); anything else is refused with a clear
  message.
- **YouTube**: `POST /api/videos` with `{ url }`. Only `https://` links on `youtube.com`,
  `www.youtube.com`, `m.youtube.com`, `music.youtube.com` and `youtu.be` are accepted (Shorts included);
  playlists are refused (`--no-playlist`). yt-dlp runs with `--ignore-config`, no shell, the URL after
  `--`, video only, best stream up to 1080p, written into `DATA_DIR/tmp/`. The title comes from yt-dlp
  (editable later).
- **Queue**: one job at a time, in order. A job downloads (YouTube only), then converts, then probes the
  output with `ffprobe` (must be VP9, have a frame, a duration > 0) before marking the video ready.
- **Conversion**: `ffmpeg` with `-protocol_whitelist file,pipe`, output **1280×720** framed by the
  video's `fit` setting (below), cap at **30 fps** (keep lower rates), **VP9** (`libvpx-vp9`, constant quality,
  `-row-mt 1`), **no audio** (`-an`), WebM with seek cues; plus a poster JPEG from ~10% in. Encoder
  settings are the builder's to tune (parent: "ffmpeg tuning … as long as output is VP9 WebM, no audio,
  ≤ 1280×720"). The child process runs at reduced priority (`nice`).
- **Framing (`fit`, per video; Jon chose this, 2026-11-26)**:
  - `whole` (**default**): the whole video is shown. A source close to 16:9 (aspect within about ±10%)
    is simply cover-cropped to fill the screen, since the loss is negligible. Any other shape (portrait
    Shorts, phone clips, 4:3) is fitted inside 1280×720, centred over a blurred, darkened, zoomed copy of
    itself that fills the rest of the frame (the usual TV look for vertical video).
  - `fill`: always cover-crop to fill the screen.
  - Changing `fit` in Edit **re-converts that one video** from its kept original (the video stays playable
    with its old file until the new one is ready, then switches). A video without a kept original
    re-downloads from its YouTube link.
- **Progress**: download % from yt-dlp's progress lines; conversion % from ffmpeg `-progress` time
  over the probed source duration.
- **Cancel** kills the running process (and its children), removes partial files and marks the video
  `failed` with "cancelled"; cancelling a queued job just removes it from the queue. **Retry** re-runs
  a failed video from its kept original when there is one, otherwise from its YouTube link.
- **Server restart mid-job**: videos left `downloading`/`converting` become `failed` ("interrupted by a
  server restart") and can be retried; `queued` ones are re-queued.
- **Tools**: ffmpeg and ffprobe from `FFMPEG_PATH` / `FFPROBE_PATH` or `PATH`; yt-dlp as described in
  Approaches. If a tool is missing, the affected action fails with a message naming it.

### REST (all writes under the existing same-origin check)

- `GET /api/videos` → videos (all statuses), playlist order, the active job, disk use, yt-dlp version.
- `POST /api/videos` (upload or `{url}`), `PATCH /api/videos/:id` (title, play settings),
  `DELETE /api/videos/:id`, `POST /api/videos/:id/cancel`, `POST /api/videos/:id/retry`.
- `PUT /api/playlists/main/order` (`{ videoIds, expectedVersion }`).
- `POST /api/yt-dlp/update`.
- Play settings are validated, not clamped: `mode` one of the three; times ≥ 0 and within the video's
  duration; `endSec > startSec`; `playSec` an integer 3–600; `random` only with `duration` mode.
- "Play now" is a new command `playVideo { videoId }` sent like the others via `POST /api/commands`.

### Video slide (display)

- `slides/video/`, self-timed. Settings: `itemsPerVisit` (number, default 1, 1–20), `overlay`
  (boolean, default off), `overlayRole` (sensor role, default `gpuTemp`), `playlist` (placeholder,
  `main`).
- **Duration caps each video (Jon's call, 2026-11-27)**: the slide's Duration ("Each video plays up
  to" on the Slides page) is the longest one video plays, counted from its start point. A video whose
  own end comes sooner stops there. The visit still ends after `itemsPerVisit` videos. Before this,
  the Duration of a video slide did nothing.
- **Continue across visits (Plan 3d, 2026-11-27)**: a video with this switch on plays up to the Duration
  per visit and picks up where it stopped on the next visit. See `2026-11-27-video-continue-design.md`.
- **Shared cursor**: one "next item" position per playlist, shared by every video slide instance in
  the display, kept in memory and in `localStorage` so it survives reloads. Items added or removed
  keep the cursor on the same video where possible.
- **A visit**: for each item, set `src`, seek to the start point (`segment`/`duration`: `startSec`;
  `duration`+`random`: a random start within `[0, durationSec − playSec]`), play, stop at the end point
  (`full`: the end; `segment`: `endSec`; `duration`: start + `playSec`), then the next item; after
  `itemsPerVisit` items call `ctx.done()`.
- **Failure**: an error, or no progress for 8 s (load or stall), skips the item and logs it through
  the diagnostics channel. After a whole pass of the playlist fails, or with an empty playlist, the
  visit ends at once (the slide is skipped).
- **Paused**: the current item loops its range until resumed.
- **Hidden/destroyed**: pause, remove `src` and call `load()` to free the decoder (memory over days).
- **fps**: 30 while visible (parent: video uses 30).
- **Play now**: `playVideo` makes the display go to the first video slide (by rotation order) and
  start at that video; the playlist then continues from there. With no enabled video slide, the
  command is ignored and the control page says why.
- **Status**: the `status` message gains `videoId` (null when not on a video), so the Now page can say
  what's playing.
- **Themes page previews** (`/display/thumb.html`): the video slide shows the next item's poster for its
  preview time, without playing video.
- **Overlay**: small corner time + one temperature in the active theme's style, legible over video
  (scrim or shadow).
- Looks: black behind the video, `object-fit: cover`; a theme's background image is not shown under
  video.

### Videos page (control)

- A new **Videos** tab (six tabs; they must fit on a 360 px phone without scrolling the page).
- **Add**: file picker (with upload progress) and a "Paste a YouTube link" field.
- **Playlist list**, in play order: poster, title, duration, status (queued / downloading 42% /
  converting 61% / failed: reason / ready), play-mode summary. Reorder (drag on desktop, up/down
  buttons everywhere), and per video: Play now, Edit, Cancel (while queued or working), Retry (failed),
  Delete (with the styled in-page confirm dialog; never `alert`/`confirm`/`prompt`).
- **Edit**: title, framing ("Show whole video" / "Fill screen"), play mode and its times, with the
  converted video playing in a player, Set start here / Set end here buttons, and a "Preview" that
  plays the chosen range.
- **Phones are secondary** (Jon: "not super concerned about phone control"). The player is built for
  desktop browsers. On a phone browser that can't play VP9 WebM, the player is replaced by a short note
  and times are typed; everything else on the page works. No phone-compatible copy is made.
- **Footer**: disk used by videos and originals; yt-dlp version with an "Update yt-dlp" button.
- **Now page**: shows the playing video's title when the video slide is on.

## Constraints

- Everything from the parent design still holds (Chromium 130 on the LCD; `data:`/`blob:` blocked;
  display code served by the server; slides only touch `ctx`).
- Paths come from config/env (`DATA_DIR`, `FFMPEG_PATH`, `FFPROBE_PATH`, `YTDLP_PATH`); nothing
  Mac-only, so Docker later only changes config.
- Development happens in a git worktree; nothing reaches `main` or the LCD without showing Jon first.
- The server keeps running from the main checkout as it does now.

## Left to the builder

- VP9 encoder settings and poster timing; exact stall timeout (around 8 s).
- Exact REST and message shapes beyond what's named above; table columns.
- Videos page layout and styling (match the existing control page; dark; usable on a phone).
- How upload progress is shown (XHR upload progress).
