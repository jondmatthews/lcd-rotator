# Multiple Playlists — Design (short)

Date: 2026-11-26 · Status: approved 2026-11-26 · Builds on `2026-11-26-video-slides-design.md`.

**Intent.** Jon wants more than one playlist (parent design: "each video slide can use the shared playlist or
its own"), so different Video slides can play different sets of clips.

**Approaches.** A. *Folders*: each video lives in exactly one playlist (Jon's pick). B. *Tags*: one library,
playlists are ordered picks from it, a clip can be in several. Rejected: more to build and use for no need
Jon has.

**Design (as approved).**
- Videos page: playlist picker at the top (Main + any created) with New playlist, Rename, Delete. The list
  shows the chosen playlist's videos in order; uploads and YouTube links go into the playlist being viewed;
  each video has **Move to…**.
- **Main** always exists: it can be renamed, never deleted.
- Deleting a playlist asks first (in-page dialog) and deletes its videos; an empty one is just removed.
- Video slides: the playlist setting lists every playlist; a slide whose playlist was deleted plays Main.
- Play now goes to the first enabled Video slide using that video's playlist; with none:
  "Add a Video slide for <playlist> first".
- Names: 1–40 characters after trim, unique (case-insensitive).

**Non-goals.** A video in several playlists; per-playlist settings; reordering playlists.

**Left to the builder.** Playlist ids (Main stays `main`), REST shapes, page layout.
