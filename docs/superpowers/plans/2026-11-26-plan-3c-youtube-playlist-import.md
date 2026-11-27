# YouTube Playlist Import Implementation Plan (Plan 3c)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Paste a YouTube playlist link, confirm in a dialog, and get every playable video in it queued as ordinary
YouTube jobs, into the viewed playlist or a new one named after the YouTube playlist.

**Architecture:** One shared module parses YouTube links (control page and server agree on what a playlist link
is). The server lists a playlist with `yt-dlp --flat-playlist -J` (no downloads) behind a preview route; a second
route takes the chosen video ids, builds each watch link itself, and calls the existing `jobs.addYoutube` once per
video. The Videos page opens an import dialog (built on `ConfirmDialog`) instead of adding directly when the link
carries a playlist.

**Tech Stack:** Node ≥ 26 (TypeScript run directly), `node:test`, Preact + htm, happy-dom for page tests. No new
dependencies.

**Spec:** `docs/superpowers/specs/2026-11-26-youtube-playlist-import-design.md`

## Global Constraints

- At most **100** videos per import (`IMPORT_MAX = 100`); a longer playlist offers its first 100 playable entries
  and says so.
- yt-dlp always runs without a shell, with `--ignore-config`, and with `--` before the link. The link is one the
  server built (`https://www.youtube.com/playlist?list=<id>`, `https://www.youtube.com/watch?v=<id>`), never the
  pasted text.
- YouTube video ids match `/^[A-Za-z0-9_-]{11}$/`; playlist ids `/^[A-Za-z0-9_-]{2,64}$/`.
- Playlist names 1–40 characters after trim, unique ignoring case (existing `PLAYLIST_NAME_MAX`). A new playlist
  takes the YouTube title, trimmed to fit, with " (2)", " (3)"… on a clash; an empty title becomes
  "YouTube playlist".
- Video titles at most `TITLE_MAX` (120); a missing title falls back to the watch link (the job then replaces
  it with yt-dlp's title, as today).
- Mixes: `playlist?list=RD…` is refused with "Mixes can't be added; open the playlist itself".
  **Builder's call:** `watch?v=…&list=RD…` (what you get clicking a video inside a Mix) adds just that video, as
  today, with no dialog.
- Never `alert`/`confirm`/`prompt` (`control/no-popups.test.ts` enforces it). The dialog is the styled in-page one.
- Work in a git worktree; signed commits (`SSH_AUTH_SOCK=~/.ssh/agent.sock` when over ssh); nothing reaches `main`
  or the LCD without showing Jon first.

## Review Focus

1. A playlist with private, deleted or upcoming/live entries: those are counted as unavailable and never
   queued (they'd only fail). Test in Task 2.
2. Importing the same playlist into the same rotator playlist twice: the second preview shows every video as
   already there, "Add 0 videos" is disabled; the import route skips them anyway if called. Tests in Tasks 4 and 5.
3. The same video twice in one YouTube playlist: queued once. Test in Task 4.
4. A Mix link of a single video (`watch?v=…&list=RD…`): behaves exactly as before (one video, no dialog).
   Tests in Tasks 1 and 6.
5. yt-dlp missing, failing or hanging: the dialog shows the reason, nothing is added, and the page stays usable.
   Tests in Tasks 2 and 5.

---

### Task 1: Shared YouTube link parsing

**Files:**
- Create: `shared/youtube.ts`, `shared/youtube.test.ts`
- Modify: `server/ytdlp.ts` (import `YT_HOSTS` from the shared module instead of defining it)

**Interfaces:**
- Produces (`shared/youtube.ts`):
  - `export const YT_HOSTS: ReadonlySet<string>` (the five hosts now in `ytdlp.ts`)
  - `export const IMPORT_MAX = 100`
  - `export const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/`, `export const YT_LIST_ID_RE = /^[A-Za-z0-9_-]{2,64}$/`
  - `export type PlaylistLink = { kind: 'playlist'; listId: string; videoId: string | null } | { kind: 'mix' } | null`
  - `export function parsePlaylistLink(s: string): PlaylistLink`
  - `export function youtubeVideoId(s: string): string | null`: the video id from `watch?v=`, `youtu.be/<id>` or
    `/shorts/<id>`, else null
  - `export interface YtPlaylistEntry { id: string; title: string; durationSec: number | null; here: boolean }`
  - `export interface YtPlaylistPreview { listId: string; title: string; videoId: string | null; entries: YtPlaylistEntry[]; unavailable: number; truncated: boolean }`
  - `export interface YtImportResult { playlist: { id: string; name: string }; added: number; skipped: number }`

- [ ] **Step 1: Write the failing tests** in `shared/youtube.test.ts`:

```ts
test('parsePlaylistLink: playlist pages and videos inside a playlist', () => {
  assert.deepEqual(parsePlaylistLink('https://www.youtube.com/playlist?list=PLabc123_-'), { kind: 'playlist', listId: 'PLabc123_-', videoId: null });
  assert.deepEqual(parsePlaylistLink('https://youtube.com/watch?v=dQw4w9WgXcQ&list=PLx1'), { kind: 'playlist', listId: 'PLx1', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(parsePlaylistLink('https://youtu.be/dQw4w9WgXcQ?list=OLAK5uy_k'), { kind: 'playlist', listId: 'OLAK5uy_k', videoId: 'dQw4w9WgXcQ' });
  assert.deepEqual(parsePlaylistLink('https://m.youtube.com/playlist?list=PLx1'), { kind: 'playlist', listId: 'PLx1', videoId: null });
});
test('parsePlaylistLink: a Mix page is refused; a video inside a Mix is just a video', () => {
  assert.deepEqual(parsePlaylistLink('https://www.youtube.com/playlist?list=RDdQw4w9WgXcQ'), { kind: 'mix' });
  assert.equal(parsePlaylistLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ&start_radio=1'), null);
});
test('parsePlaylistLink: not a playlist link', () => {
  for (const s of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'http://www.youtube.com/playlist?list=PLx1',
    'https://evil.test/playlist?list=PLx1', 'https://www.youtube.com/playlist?list=PL%20x', 'https://www.youtube.com/playlist?list=',
    'https://www.youtube.com/@chan', 'https://www.youtube.com\\@evil.test/playlist?list=PLx1', 'not a url', '']) assert.equal(parsePlaylistLink(s), null, s);
});
test('youtubeVideoId from watch, youtu.be and shorts links', () => {
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(youtubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=3'), 'dQw4w9WgXcQ');
  assert.equal(youtubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(youtubeVideoId('https://www.youtube.com/watch?v=short'), null);
  assert.equal(youtubeVideoId('https://evil.test/watch?v=dQw4w9WgXcQ'), null);
});
```

- [ ] **Step 2: Run them and see them fail**: `node --test shared/youtube.test.ts` fails with "Cannot find module".
- [ ] **Step 3: Implement `shared/youtube.ts`.** Use the same URL checks as `isYoutubeUrl`: https only, a host
  in `YT_HOSTS`, no port or credentials, and refuse any backslash. A Mix is a list id starting with `RD`. A
  playlist link is either the `/playlist` path or a single-video path that has `list`. Point `server/ytdlp.ts`
  at the shared `YT_HOSTS`.
- [ ] **Step 4: Run the tests**: `node --test shared/youtube.test.ts server/ytdlp.test.ts` passes. The existing
  `isYoutubeUrl` tests must not change.
- [ ] **Step 5: Commit**: `feat(youtube): shared playlist/video link parsing`.

### Task 2: List a playlist with yt-dlp

**Files:**
- Modify: `server/ytdlp.ts`, `server/ytdlp.test.ts`

**Interfaces:**
- Consumes: `YT_LIST_ID_RE`, `YT_VIDEO_ID_RE` (Task 1); `runTool`, `VideoError` (`server/video-tools.ts`).
- Produces: `export interface PlaylistListing { title: string; entries: { id: string; title: string; durationSec: number | null }[]; unavailable: number }`
  and `export async function listPlaylist(listId: string, o: { bin: string; timeoutMs?: number }): Promise<PlaylistListing>`.
  The default timeout is 60 s.

- [ ] **Step 1: Write the failing tests** using the existing `fake(dir, body)` helper. Have the fake print one
  JSON line (as `-J` does). Tests:
  - `listPlaylist returns the title and playable entries in order, with safe arguments`: the argv includes
    `--ignore-config`, `--flat-playlist`, `-J`, `--playlist-items` `1:500`; `argv.at(-2) === '--'`;
    `argv.at(-1) === 'https://www.youtube.com/playlist?list=PLx1'`; the entries are `[{ id: 'aaaaaaaaaaa', title: 'One', durationSec: 61 }, …]`.
  - `listPlaylist counts private, deleted, live and upcoming entries as unavailable`: entries titled
    `[Private video]` and `[Deleted video]`, one with `live_status: 'is_live'`, one with `live_status: 'is_upcoming'`,
    one with `availability: 'needs_auth'`, and one whose `id` fails `YT_VIDEO_ID_RE`. Expect
    `unavailable === 6`, and only the good entries returned.
  - `listPlaylist: a missing duration is null; a missing title becomes ""`.
  - `listPlaylist refuses a bad list id without running anything`: `listPlaylist('bad id', …)` rejects with a
    VideoError, and no `argv.json` is written.
  - `listPlaylist: a yt-dlp error is a VideoError with its message`: the fake writes
    `ERROR: The playlist does not exist` to stderr and exits 1, and the message matches `/does not exist/`.
  - `listPlaylist: output that isn't JSON is a VideoError`.
  - `listPlaylist: a hang past the timeout is "reading the playlist took too long"`: the fake sleeps and
    `timeoutMs` is 200.
- [ ] **Step 2: Run them and see them fail**: `node --test server/ytdlp.test.ts`.
- [ ] **Step 3: Implement `listPlaylist`.** Arguments:
  `--ignore-config --flat-playlist -J --playlist-items 1:500 --use-extractors default,-generic -- <built link>`.
  Collect stdout lines and parse them as JSON. Use `title`, and from `entries[]` use `id`, `title`, `duration`,
  `live_status` and `availability`. An entry is unavailable when any of these hold: its id fails the pattern,
  its title is `[Private video]` or `[Deleted video]`, `live_status` is `is_live` or `is_upcoming`, or
  `availability` is anything but null, `public` or `unlisted`. A timeout aborts the run: catch runTool's
  "cancelled" and rethrow it as `VideoError('reading the playlist took too long')`.
- [ ] **Step 4: Run the tests**: `node --test server/ytdlp.test.ts` passes.
- [ ] **Step 5: Commit**: `feat(ytdlp): list a playlist's videos without downloading`.

### Task 3: Store and job hooks for an import

**Files:**
- Modify: `server/store-videos.ts`, `server/store-videos.test.ts`, `server/video-jobs.ts`, `server/video-jobs.test.ts`

**Interfaces:**
- Produces:
  - `VideoStore.freePlaylistName(base: string): string` returns a name that `createPlaylist` will accept:
    `base` trimmed (empty → `"YouTube playlist"`), cut to fit 40 together with any suffix, and given
    " (2)", " (3)"… until no playlist has it (ignoring case).
  - `VideoJobs.addYoutube(url: string, playlistId?: string, title?: string): VideoInfo`. With no title (or a
    blank one) the title is the url, as today. A given title is trimmed and cut to `TITLE_MAX`.

- [ ] **Step 1: Write the failing tests.**
  - store: `freePlaylistName: free names pass through; clashes get (2), (3); long names are cut to fit 40`. Create
    `Hits`, then expect `freePlaylistName('hits') === 'Hits (2)'`. Create that too, then expect `'Hits (3)'`.
    With a 40-character `x…x` that already exists, expect 36 x's plus `' (2)'`. Expect
    `freePlaylistName('  ') === 'YouTube playlist'`.
  - jobs: `addYoutube with a title keeps it after download`. The fake download returns title `YT`; the video
    stays `One` (the existing rule at `video-jobs.ts:134` only replaces a title equal to the URL). Also add
    `addYoutube without a title still takes the downloaded title` (the existing behaviour, if no test already
    covers it).
- [ ] **Step 2: Run them and see them fail**: `node --test server/store-videos.test.ts server/video-jobs.test.ts`.
- [ ] **Step 3: Implement both changes.**
- [ ] **Step 4: Run the tests**: both files pass.
- [ ] **Step 5: Commit**: `feat(videos): free playlist names; YouTube jobs can start with a title`.

### Task 4: Preview and import routes

**Files:**
- Create: `server/http-youtube-playlists.ts`
- Modify: `server/http.ts` (wiring, plus a `ServerOpts.listYoutubePlaylist` for tests), `server/http-videos.test.ts`
  (extend `setup` with `listYoutubePlaylist`, then add the tests)

**Interfaces:**
- Consumes: `parsePlaylistLink`, `youtubeVideoId`, `IMPORT_MAX`, `YT_VIDEO_ID_RE`, the `Yt*` types (Task 1);
  `listPlaylist`, `PlaylistListing` (Task 2); `freePlaylistName`, `addYoutube(url, playlistId, title)` (Task 3).
- Produces:
  - `handleYoutubePlaylists(req, res, url, d: { store: Store; jobs: VideoJobs; hub: Hub; listYoutubePlaylist(listId: string): Promise<PlaylistListing> }): Promise<boolean>`.
    `http.ts` calls it before `handleVideos`, behind the same same-origin write check. By default it uses
    `listPlaylist(listId, { bin: ytdlpBin() })`.
  - `POST /api/youtube-playlists/preview` with `{ url: string, playlist: string }` → 200 `YtPlaylistPreview`:
    - `entries` holds the first `IMPORT_MAX` playable entries, with the YouTube playlist's duplicates removed
      (first one kept).
    - `here` is true when a video in `playlist` already has that YouTube id (`youtubeVideoId(sourceUrl)`).
    - `truncated` is true when there were more entries than `IMPORT_MAX`.
    - `videoId` comes from the link.
    - Errors: a link that isn't a playlist → 400 `"that isn't a YouTube playlist link"`. A Mix → 400
      `"Mixes can't be added; open the playlist itself"`. An unknown `playlist` → 404. A VideoError from
      listing → 422 (the existing mapping). No playable entries → 422 `"that playlist has no videos that can be added"`.
  - `POST /api/youtube-playlists/import` with `{ videos: { id: string; title: string }[], playlist?: string, newPlaylist?: string }`
    (exactly one of `playlist` and `newPlaylist`) → 201 `YtImportResult`:
    - It refuses a body that isn't an array of 1–`IMPORT_MAX` items, or has an id failing `YT_VIDEO_ID_RE` (400).
    - For `newPlaylist` it creates `freePlaylistName(newPlaylist)`.
    - It skips videos already in the target playlist and duplicates within the body.
    - In the given order, it calls `jobs.addYoutube('https://www.youtube.com/watch?v=' + id, target, title)` for
      each remaining video.
    - `hub.broadcastConfig()` runs once at the end.

- [ ] **Step 1: Write the failing tests** in `server/http-videos.test.ts`. `setup({ listYoutubePlaylist })`
  takes a fake that records the list ids it was asked for.
  - `playlist preview lists entries, marks ones already here, and builds nothing from the pasted text`: put
    `https://youtu.be/aaaaaaaaaaa` in Main, then preview `https://www.youtube.com/watch?v=bbbbbbbbbbb&list=PLx1`.
    The fake was asked for `PLx1`; the response has `videoId: 'bbbbbbbbbbb'`, `here` true only for `aaaaaaaaaaa`,
    and `truncated: false`.
  - `preview keeps the first 100 and says truncated; duplicate entries appear once`: the fake returns 150
    entries with the first repeated at the end.
  - `preview: Mix 400, a non-playlist link 400, unknown playlist 404, listing failure 422 with its message, no playable entries 422`.
  - `import into the viewed playlist queues watch links in order with their titles, skipping ones already there`:
    after `jobs.idle()`, `store.listVideos('main')` titles are in order, every `sourceUrl` is
    `https://www.youtube.com/watch?v=<id>`, and the result is `{ added: 2, skipped: 1 }`.
  - `import into a new playlist names it after the YouTube playlist, with (2) on a clash`.
  - `import refuses bad ids, an empty list, more than 100, and both or neither of playlist/newPlaylist (400)`, and
    leaves no videos behind.
  - `import from another site is refused` (the same-origin check, like the existing test).
- [ ] **Step 2: Run them and see them fail**: `node --test server/http-videos.test.ts`.
- [ ] **Step 3: Implement the route file and the wiring.**
- [ ] **Step 4: Run the tests**: `node --test server/**/*.test.ts` passes, and so does `npm run typecheck`.
- [ ] **Step 5: Commit**: `feat(server): preview and import a YouTube playlist`.

### Task 5: The import dialog (control)

**Files:**
- Create: `control/YoutubeImport.ts`, `control/YoutubeImport.test.ts`
- Modify: `control/api.ts`, `control/api.test.ts`, `control/ui.ts`, `control/ui.test.ts`, `control/styles.css`

**Interfaces:**
- Consumes: the `Yt*` types and `IMPORT_MAX` (Task 1); the routes (Task 4).
- Produces:
  - `api.previewYoutubePlaylist(url: string, playlist: string): Promise<YtPlaylistPreview>` and
    `api.importYoutubePlaylist(body: { videos: { id: string; title: string }[]; playlist?: string; newPlaylist?: string }): Promise<YtImportResult>`.
  - `ConfirmDialog` gains two optional props: `confirmDisabled?: boolean` and `extra?: { label: string; onClick(): void }`.
    `extra` renders a third button, marked `data-extra`, between Cancel and the confirm button. Existing callers
    don't change.
  - `export function totalLength(entries: { durationSec: number | null }[]): string` returns `"about 2 h 10 m"`
    (`"about 12 m"` under an hour, `"under a minute"` below 60 s), with `"at least "` in place of `"about "` when
    any duration is missing, and `""` when none is known.
  - `export function YoutubeImportDialog(p: { api: Api; link: string; playlist: { id: string; name: string }; onDone(r: YtImportResult): void; onJustThisVideo(): void; onCancel(): void })`.
    - On open it calls preview and shows "Reading playlist…" with Add disabled.
    - Once the preview is back it shows:
      - the playlist title and `"N videos · <totalLength>"`
      - the skipped line: `"2 unavailable, 3 already in Main"` (omit zero parts)
      - "Only the first 100 are offered." when `truncated`
      - the "Add to" radios: `<playlist.name>` (default) or `New playlist "<title>"`
    - Confirm reads `Add N videos` (`Add 1 video` for one). N counts entries with `here` false for the viewed
      playlist, and all entries for a new one. It's disabled at N = 0.
    - "Just this video" appears when the link has a video id (from `parsePlaylistLink`) and calls
      `onJustThisVideo`.
    - A preview or import error shows in the dialog body via `explain()`, Add stays disabled, and Cancel still
      works.

- [ ] **Step 1: Write the failing tests.**
  - `ui.test.ts`: `ConfirmDialog with extra shows three buttons and confirmDisabled disables confirm`.
  - `api.test.ts`: the two calls hit the right paths with the right bodies (follow the existing api tests).
  - `YoutubeImport.test.ts` (happy-dom, same mount style as `Videos.test.ts`):
    - `totalLength`: `[{durationSec: 7800}]` → `"about 2 h 10 m"`; `[{durationSec: 720}]` → `"about 12 m"`;
      `[{durationSec: 30}]` → `"under a minute"`; `[{durationSec: 600}, {durationSec: null}]` → `"at least 10 m"`;
      `[{durationSec: null}]` → `""`.
    - `shows Reading playlist… then the title, count and skipped line`.
    - `Add counts only new videos for the viewed playlist, all of them for a new playlist`: 3 entries, 1 `here`.
      The button reads "Add 2 videos"; after choosing New playlist it reads "Add 3 videos". Confirm sends
      `{ videos: [3 items], newPlaylist: '<title>' }`.
    - `everything already here: "Add 0 videos" is disabled`.
    - `Just this video appears only for a link with a video id`.
    - `a preview error shows in the dialog and Add stays disabled`.
- [ ] **Step 2: Run them and see them fail**: `node --test control/ui.test.ts control/api.test.ts control/YoutubeImport.test.ts`.
- [ ] **Step 3: Implement.** Style the radio group and the skipped line with the existing tokens in `styles.css`.
- [ ] **Step 4: Run the tests**: all three pass, and so do `control/no-popups.test.ts` and `npm run typecheck`.
- [ ] **Step 5: Commit**: `feat(control): YouTube playlist import dialog`.

### Task 6: Videos page wiring

**Files:**
- Modify: `control/pages/Videos.ts`, `control/pages/Videos.test.ts`

**Interfaces:**
- Consumes: `parsePlaylistLink` (Task 1); `YoutubeImportDialog`, the api methods (Task 5).

- [ ] **Step 1: Write the failing tests** in `Videos.test.ts`, adding fakes for `previewYoutubePlaylist` and
  `importYoutubePlaylist` to `mount`:
  - `a playlist link opens the import dialog instead of adding`: no `yt` call; the preview was called with
    `(link, viewed playlist id)`.
  - `confirming an import into a new playlist switches to it and says what was added`: the list reloads for the
    new id, and the notice reads `Added 3 videos to <name>` (with `, skipped 1 already there` when skipped > 0).
  - `Just this video adds the single link as before`: `['yt', link, playlist]`, and the dialog closes.
  - `a video link inside a Mix adds just the video, with no dialog`.
  - `a Mix playlist page shows "Mixes can't be added; open the playlist itself" without calling the server`.
  - `the link field clears after an import or a single add; Cancel keeps the link`.
- [ ] **Step 2: Run them and see them fail**: `node --test control/pages/Videos.test.ts`.
- [ ] **Step 3: Implement.** In `addLink`, call `parsePlaylistLink(link)`:
  - `playlist` → open the dialog (state `importing: string | null`);
  - `mix` → show the notice;
  - `null` → `addYoutube` as now.
- [ ] **Step 4: Run the tests**: `npm test` and `npm run typecheck` both pass.
- [ ] **Step 5: Commit**: `feat(videos): paste a YouTube playlist to import it`.

### Task 7: Check against real YouTube and show Jon

- [ ] **Step 1:** Run `listPlaylist` on a small public playlist with the real yt-dlp
  (`node -e` from the worktree, using `resolveYtdlp`). Check that the title, ids, durations and the unavailable
  rule match the real `-J` output. If YouTube shapes private entries differently than Task 2 assumed, fix the
  rule and its test.
- [ ] **Step 2:** `npm run smoke` passes.
- [ ] **Step 3:** Start a dev server from the worktree on a spare port, against a copy of the data dir. Import a
  3–5 video public playlist into a new playlist. Confirm it works end to end: the dialog, the queue, conversion
  and playback on a Video slide. Then show Jon. Merge and `npm run deploy` only after he says so.
