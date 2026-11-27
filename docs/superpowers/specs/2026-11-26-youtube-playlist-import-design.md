# YouTube Playlist Import — Design (short)

Date: 2026-11-26 · Status: approved 2026-11-26 · Builds on `2026-11-26-video-slides-design.md` and
`2026-11-26-multiple-playlists-design.md`.

**Intent.** Jon wants to paste a YouTube playlist link and have all its videos added, instead of pasting
each video's link. It's a **one-time bulk add** (Jon), with a **confirmation dialog first** (Jon), because
every video is converted in full, one at a time, so a big playlist means hours of queue and real disk.

**Approaches.** A. *List first, then queue each video as its own job* (chosen). The server asks yt-dlp for
the playlist's entries without downloading, the dialog shows them, and confirming queues one ordinary
YouTube job per video, so per-video progress, Cancel, Retry and Edit all work unchanged. B. *One yt-dlp run
that downloads the whole playlist*: rejected; one bad entry stalls or muddles the batch, and there's no
per-video progress, cancel or retry. C. *Expand the list in the browser*: rejected; the browser can't read
YouTube's playlist data, so it needs the server anyway.

**Non-goals.** Keeping a rotator playlist in sync with YouTube; channels; auto-generated Mixes; other sites.

**Design.**
- **Links accepted** in the existing "Paste a YouTube link" field: `youtube.com/playlist?list=…` and
  `watch?v=…&list=…` (and `youtu.be/…?list=…`). The list id must match a strict pattern. Mixes (`list=RD…`)
  are refused: "Mixes can't be added; open the playlist itself". Channels stay refused.
- **Listing (server).** `yt-dlp --ignore-config --flat-playlist -J -- <normalised link>` with no shell and a
  timeout. Gives the playlist title and each entry's video id, title and duration. Entries marked private,
  deleted or unavailable are dropped and counted. A video already in the target playlist (same YouTube video
  id) is skipped and counted.
- **Limit (builder's call).** At most **100** videos per import. A longer playlist is offered as its first
  100, and the dialog says so.
- **Dialog** (the existing styled `ConfirmDialog`, never `confirm()`), opened while the listing runs
  ("Reading playlist…") and then showing:
  - the playlist's title, "N videos · about H h M m" (total length when YouTube gives durations), and the
    skipped counts ("2 unavailable, 3 already in Main");
  - **Add to:** the playlist being viewed (default) or **a new playlist named after the YouTube one**
    (name trimmed to 40 characters; a clash adds " (2)", " (3)"…);
  - buttons: **Add N videos** and **Cancel**. For a `watch?v=…&list=…` link there's also **Just this
    video**, which adds the one video as today.
- **Queueing.** The browser sends back the chosen video ids; the server checks each against the YouTube id
  pattern, builds `https://www.youtube.com/watch?v=<id>` itself, and queues them in playlist order as ordinary
  YouTube jobs. Each video starts with its YouTube title (not the link) so the list is readable while queued.
- **Errors.** Listing fails or finds nothing playable: the dialog says why, nothing is added.

**Left to the builder.** REST shapes (e.g. a preview call and an add call), dialog layout, listing timeout,
how durations are summed when some are missing.
