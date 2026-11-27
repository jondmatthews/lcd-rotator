# Multiple Playlists Implementation Plan (Plan 3b)

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Folders-style playlists: create/rename/delete, move videos, per-slide playlist choice.
**Architecture:** The tables already support it (`playlists`, `playlist_items`); the display already keys its cursor
by playlist. Work is store methods, a few routes, slide/Play-now fallback to Main, and the Videos page picker.
**Tech Stack:** as Plan 3. **Spec:** `docs/superpowers/specs/2026-11-26-multiple-playlists-design.md`.

## Global Constraints
- Main's id is `main`; it can't be deleted. New ids: `p` + 8 hex. Names 1–40 chars after trim, unique ignoring case.
- A video is in exactly one playlist. Deleting a playlist removes its videos through `jobs.remove` (files too).
- A slide's playlist that no longer exists plays `main`.
- No `alert`/`confirm`/`prompt`; signed commits; work in this worktree only.

## Review Focus
1. Deleting the playlist a Video slide is showing: the slide moves to Main's videos, no black hold.
2. Deleting a playlist while one of its videos is converting: job cancelled, files gone.
3. Moving the video that's playing: the old playlist's slide moves on; the new playlist gets it.
4. Two playlists' cursors stay independent.
5. Play now for a video whose playlist has no enabled Video slide: the 409 message names the playlist.

---

### Task 1: Store — playlists
**Files:** `server/store-videos.ts`, `server/store-videos.test.ts`.
**Produces:** `listPlaylists(): { id; name; count }[]` (Main first, then by creation); `createPlaylist(name): {id,name}`;
`renamePlaylist(id, name)`; `deletePlaylist(id): string[]` (video ids it held; `StoreError` for main, `StoreMissing`
unknown) — removes the playlist row only after the caller removed its videos is NOT required: it deletes its
playlist_items/videos rows itself and returns the ids so the caller can delete files; `moveVideo(videoId, playlistId)`
(appends at the end; bumps); `addVideo({..., playlistId?})` (default main; `StoreMissing` unknown); `listVideos(playlistId?)`
(omitted: every video, playlist by playlist); `playlistOf(videoId): string | null`. Name rules → `StoreError`.
All changes bump `playlistVersion` and the config version.
- [ ] Tests: create/rename/duplicate (case-insensitive)/blank/41 chars; delete main refused; delete returns ids and
  removes rows; move appends and changes `getConfig().playlists`; addVideo into a playlist; listVideos() spans all.
- [ ] RED, implement, `npm test && npm run typecheck`, commit `feat(store): create, rename, delete playlists; move videos`.

### Task 2: Server — routes, jobs, Play now
**Files:** `server/http-videos.ts`, `server/video-jobs.ts`, `server/http.ts`, tests `server/http-videos.test.ts`, `server/video-jobs.test.ts`.
- `GET /api/videos?playlist=<id>` (default main; 404 unknown) adds `playlists: {id,name,count}[]` and `playlist` (the id).
- `POST /api/playlists {name}` → 201 `{playlist}`; `PATCH /api/playlists/:id {name}`; `DELETE /api/playlists/:id`
  (jobs.remove each video, then the rows) → 200; `POST /api/videos/:id/move {playlistId}`.
- Uploads take `X-Playlist`, links take `{url, playlist}`; `jobs.addUpload(tmp, name, container, playlistId)`,
  `jobs.addYoutube(url, playlistId)`.
- Play now: the video's playlist; needs an enabled `video` slide whose effective playlist (setting, or main when
  missing/unknown) is that one, else 409 `Add a Video slide for <name> first`.
- [ ] Tests for each route incl. delete-while-converting (focus 2) and the 409 wording (focus 5). RED → GREEN, commit.

### Task 3: Display — effective playlist and Play now
**Files:** `display/media.ts`, `display/main.ts`, `slides/video/display.ts`, tests `display/media.test.ts`, `slides/video/display.test.ts`.
- `MediaApi.resolve(id: string): string` → `id` if that playlist exists, else `'main'`. Slide uses
  `ctx.media.resolve(setting)`; `findVideoSlide(slides, playlistId, resolve)` picks the first enabled video slide whose
  resolved playlist matches; `main.ts` uses it with the video's playlist (looked up from the config's playlists).
- When its resolved playlist changes (deleted), a visible slide restarts its visit (focus 1).
- [ ] Tests: resolve fallback; findVideoSlide by playlist; independent cursors (focus 4); slide restarts when its
  playlist disappears. RED → GREEN, commit.

### Task 4: Control — picker, manage, Move to, slide setting
**Files:** `control/pages/Videos.ts`, `control/api.ts`, `control/SettingsForm.ts`, `control/pages/Slides.ts`,
`control/styles.css`, tests `control/pages/Videos.test.ts`, `control/SettingsForm.test.ts`.
- Picker (a `select` + count) at the top; New playlist / Rename use an inline name field with Save/Cancel (no
  `prompt`); Delete uses `ConfirmDialog` ("Delete <name> and its N videos?" / plain when empty); hidden for Main.
- Uploads/links pass the viewed playlist; each row gets a **Move to…** select listing the other playlists.
- `SettingsForm` gets `playlistOptions` (from `state.config.playlists`), Slides passes them.
- [ ] Tests: switching playlist reloads with its id; create sends the name; delete confirms; Move to calls move;
  the slide setting lists playlists. RED → GREEN; `npm run smoke` in the worktree; commit.
