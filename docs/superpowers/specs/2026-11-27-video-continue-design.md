# Long Videos Continue Across Visits — Design

Date: 2026-11-27
Status: approved 2026-11-27
Parent: `2026-11-26-video-slides-design.md` (video slide, play modes, shared cursor, Duration cap).

## Intent

With a long video, Jon wants the video slide to play part of it, let the rotation move on, and pick up
where it stopped the next time a video slide comes around, until the video is done. Today the slide's
Duration caps every video from its start point, so a long video only ever shows its first N seconds.

## Goals

- A per-video switch in Edit, **"Continue across visits"**, off by default. Jon: "has to be a conscious
  choice". Videos with it off behave exactly as today.
- With it on, each visit plays up to the slide's Duration from where the last visit stopped. The
  playlist stays on that video until it reaches its end point, then moves to the next video.

## Non-goals

- Showing the bookmark ("at 4:30") on the control page, or a Start over button. The display reports it
  later if wanted (approach B below).
- Turning it on automatically for long videos.

## Approaches

- **A. The display keeps the bookmark (Jon's pick).** It sits next to the playlist cursor in
  `localStorage` (`display/media.ts`), so it survives reloads like the cursor does. Small change; the
  control page can't see it.
- **B. The server keeps it.** The display reports positions, the Videos page shows progress and Start
  over. Rejected for now: a new message and column, and races with edits. A doesn't rule it out later.
- **Rejected earlier:** applying it to every video longer than the Duration (it would split today's
  30 s-capped clips), and a per-slide setting.

## How it works

- **Server**: `videos` gains `continue` (boolean, default false), exposed on `PlayItem` and set by
  `PATCH /api/videos/:id`. Allowed with `full` and `segment` modes only; refused with `duration` mode
  (a fixed amount of video doesn't need chunking, and a random start doesn't resume).
- **Edit (Videos page)**: a "Continue across visits" checkbox, hidden or disabled in `duration` mode.
  The playlist row's summary says "continues across visits".
- **Display bookmark**: per playlist, the cursor gains a resume point `{ videoId, atSec }`. When a
  continuing video is cut off by the Duration cap, or the slide is hidden early (rotation skipped,
  Play now somewhere else), the cursor is put back on that video and `atSec` records where it stopped.
  The next visit of any video slide on that playlist starts there.
- **Resume point**: playback restarts **2 s before** where it stopped (builder's call), so you don't
  lose your place mid-sentence. It is dropped, and the video starts from its start point, when
  - the video reaches its end point (the playlist moves on as normal);
  - Play now picks this video (Play now means from the top);
  - the bookmark is no longer valid: the video is gone, its file changed (re-conversion), it's out of
    the start-to-end range, or the switch was turned off.
- **A visit**: when a continuing video stops part-way, **that visit ends** (builder's call), even if
  "Videos per visit" is more than 1. Otherwise the cursor would have to come back past the videos
  played after it. When a continuing video finishes inside a visit, the visit carries on with the next
  video as today.
- **Paused rotation**: a continuing video keeps playing past the cap to its end point, then loops its
  range as other videos do today.

## Left to the builder

- Exact cursor/storage shape, and how the player tells `media` to hold the cursor.
- The column/migration name.
