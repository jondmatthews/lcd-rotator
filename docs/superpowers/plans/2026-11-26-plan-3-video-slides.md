# Video Slides Implementation Plan (Plan 3)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Jon adds short clips (upload or YouTube link) on a new Videos page; the server converts each to VP9 WebM; a new `video` slide plays the shared playlist on the LCD.

**Architecture:**
- **Server.** A job queue (one job at a time) downloads with yt-dlp and converts with ffmpeg into `DATA_DIR/media/videos/`. New sqlite tables hold videos and playlists. Playable videos ride in `DisplayConfig.playlists`. Files are served with HTTP Range support.
- **Display.** A media module keeps a shared "next video" cursor per playlist and exposes it to slides as `ctx.media`. The `video` slide runs a small, testable player state machine over a `<video>` element.
- **Control page.** A Videos tab, polling `GET /api/videos`.

**Tech Stack:** Node 26 (`node:test`, `node:sqlite`), TypeScript, ffmpeg/ffprobe 9 (`libvpx-vp9`), yt-dlp, happy-dom, Preact+htm, esbuild, puppeteer-core.

**Spec:** `docs/superpowers/specs/2026-11-26-video-slides-design.md` (parent: `docs/superpowers/specs/2026-11-25-lcd-rotator-design.md`).

## Global Constraints

**Output files**
- **Video:** exactly **1280×720**, VP9 (`libvpx-vp9`), WebM, **no audio**, at most **30 fps** (a source above 30 gets `fps=30`; lower rates are kept). Settings: `-crf 32 -b:v 0 -row-mt 1 -deadline good -cpu-used 4 -g 60 -pix_fmt yuv420p`.
- **Poster:** a JPEG taken from the converted file at 10% of its duration.

**Framing (`fit`)**
- `whole` (default):
  - the display aspect ratio (DAR) is computed after rotation metadata and SAR are applied;
  - if `|DAR/(16/9) − 1| ≤ 0.10`, cover-crop;
  - otherwise fit the video inside 1280×720, centred over a blurred, darkened, zoomed copy of itself.
- `fill`: always cover-crop.
- A cover-crop crops to 16:9 *before* scaling, the same trick as `server/backgrounds.ts`.

**Intake**
- **Uploads:**
  - the raw body is streamed to disk, at most **4 GB**;
  - the container is sniffed from the first bytes: MP4/MOV → `mov`, WebM/MKV → `matroska`, AVI → `avi`, MPEG-TS → `mpegts`;
  - ffmpeg and ffprobe are run with `-f <container> -protocol_whitelist file` before `-i`.
- **YouTube links:**
  - `https:` only, host exactly one of `youtube.com`, `www.youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be`;
  - yt-dlp is run with `--ignore-config --no-playlist`, the URL after `--`, and `-f "bv*[height<=1080]/b[height<=1080]"`.

**Processes**
- Every child process is spawned without a shell, with `detached: true`.
- Each child gets `os.setPriority(pid, 10)` right after spawn.
- Cancel kills the whole group with `process.kill(-pid, 'SIGKILL')`.

**Names and paths**
- Video id: `/^[0-9a-f]{10}$/`.
- Media files: `/^[0-9a-f]{10}-[0-9a-f]{12}\.(webm|jpg)$/` (`<id>-<first 12 hex of the WebM's sha256>`).
- Locations under `DATA_DIR`: `media/videos/`, `sources/<id>.<ext>`, `tmp/` (emptied on server start), `bin/yt-dlp`.
- Tool paths come from env: `FFMPEG_PATH`, `FFPROBE_PATH`, `YTDLP_PATH` (default: `DATA_DIR/bin/yt-dlp` if it exists, else `yt-dlp`).
- **yt-dlp update:** fetch `https://github.com/yt-dlp/yt-dlp/releases/latest/download/<asset>`:
  - darwin → `yt-dlp_macos`;
  - linux x64 → `yt-dlp_linux`;
  - linux arm64 → `yt-dlp_linux_aarch64`.

**Playlists and config**
- **Playable** means `file !== null`. A failed re-convert keeps the old file playable.
- `DisplayConfig.playlists` holds playable items only.
- The config `version` bumps when anything in `playlists` would change (file, poster, title, duration, play settings, order, delete).
- Job status and progress changes never bump the config version.
- One playlist, id `main`, name `Main`.

**Play settings**
- **Defaults:** `mode 'full'`, `startSec 0`, `endSec null`, `playSec 30`, `random false`, `fit 'whole'`.
- **Validation** (`StoreError`, never clamped):
  - `mode` ∈ `full | segment | duration`;
  - `0 ≤ startSec < durationSec`;
  - `segment` needs `startSec < endSec ≤ durationSec`;
  - `playSec` is an integer from 3 to 600;
  - `random` only with `duration`;
  - `title` is 1–120 characters after trim.

**Video slide behaviour**
- **Stall:** an item is skipped after **8 s** without `currentTime` advancing, including the initial load.
- **Failures:** a visit ends after **3 consecutive failures**, or once every item has failed in this visit, whichever comes first.
- **Frame rate:** `fps: 30`.
- **Length cap:** the rotation's existing 10-minute cap on self-timed slides stays, so a `full` item longer than 10 minutes is cut at 10 minutes.
- **Cursor:** stored in `localStorage` key `rotator.videoCursor` as `{ [playlistId]: { nextId, nextIndex } }`. Not stored in preview mode.

**Control page**
- **Polling:** `GET /api/videos` every **1 s** while any video is `queued`, `downloading` or `converting`, otherwise every **10 s**.
- **Layout:** six tabs fit a 360 px-wide page with no horizontal scroll.

**Project rules**
- **No popups:** no `alert`, `confirm` or `prompt`. Deletes use `ConfirmDialog`.
- **Isolation:** work in a git worktree under `.claude/worktrees/`. Never run `npm start`, `npm run smoke` or `npm run build:*` in the main checkout (the live server runs there).
- **Commits** are signed (`SSH_AUTH_SOCK=~/.ssh/agent.sock git commit …`) and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A phone video recorded portrait with rotation metadata** (stored 1920×1080, rotate 90). It's treated as portrait: whole-video-over-blur, not sideways and not cover-cropped. Test in Task 3.
2. **An upload aborted halfway** (browser tab closed). The partial file is removed, no video row is left behind, and nothing is logged as a 500. Test in Task 6.
3. **The server restarting mid-conversion.** The video shows failed "interrupted by a server restart", Retry converts it, and `tmp/` is emptied. Test in Task 5.
4. **A video deleted while its job runs, or while the LCD plays it.** The job is cancelled and its files removed. The LCD's next config drops it, and the slide moves on without a black hold longer than the stall timeout. Tests in Tasks 5 and 8.
5. **Every video failing on the LCD** (server down, or files gone). The visit ends after 3 failures, rotation continues, and nothing loops tightly. Test in Task 8.

---

### Task 1: Protocol — playlists in the config, `playVideo`, status `videoId`

**Files:**
- Modify: `shared/protocol.ts`, `server/hub.ts`, `control/api.ts` (the `CurrentStatus` type).
- Create: `shared/videos.ts`.
- Test: `shared/protocol.test.ts`, `shared/videos.test.ts`, `server/hub.test.ts`.

**Interfaces:**
- **Produces in `shared/protocol.ts`:**
  - `type PlayMode = 'full' | 'segment' | 'duration'`.
  - `interface PlaySettings { mode: PlayMode; startSec: number; endSec: number | null; playSec: number; random: boolean }`.
  - `interface PlayItem extends PlaySettings { id: string; title: string; file: string; poster: string; durationSec: number }`.
  - `interface Playlist { id: string; name: string; items: PlayItem[] }`.
  - `DisplayConfig.playlists: Playlist[]`.
  - `normalizePlaylists(raw: unknown): Playlist[]`. Drops malformed entries; returns `[]` for a missing value.
  - `Command` gains `{ name: 'playVideo'; videoId: string }`.
  - The `status` ClientMessage gains `videoId: string | null`. A missing value parses to `null`, so an older display bundle still parses.
- **Produces in `shared/videos.ts`:**
  - `type VideoStatus = 'queued' | 'downloading' | 'converting' | 'ready' | 'failed'`.
  - `type VideoFit = 'whole' | 'fill'`.
  - `interface VideoInfo extends PlaySettings { id: string; title: string; source: 'upload' | 'youtube'; sourceUrl: string | null; status: VideoStatus; progress: number; error: string | null; durationSec: number | null; width: number | null; height: number | null; file: string | null; poster: string | null; bytes: number; fit: VideoFit; createdAt: number }`.
  - `PLAY_DEFAULTS: PlaySettings`.
  - `validateVideoPatch(patch: unknown, durationSec: number | null, current: PlaySettings & { title: string; fit: VideoFit }): Partial<PlaySettings & { title: string; fit: VideoFit }>`. Throws `Error` with a user-readable message. The server wraps it as `StoreError`.
  - `VIDEO_ID_RE`, `MEDIA_FILE_RE`.
- **Produces in `server/hub.ts`:** `CurrentStatus` gains `videoId: string | null`.

- [ ] **Step 1: Write failing tests.**
  - `parseCommand({name:'playVideo', videoId:'0123456789'})` returns the command; an empty or non-string `videoId` returns null.
  - `parseClientMessage` of a `status` without `videoId` gives `videoId: null`; with `videoId: 'abc'` gives `'abc'`; with `videoId: 5` gives null.
  - `normalizePlaylists`:
    - `undefined` → `[]`;
    - drops an item missing `file`;
    - keeps a valid one unchanged.
  - `validateVideoPatch`, one test per rule in Global Constraints, including:
    - `{mode:'segment', startSec: 5, endSec: 5}` throws;
    - `{random: true}` while the mode is `full` throws;
    - `{playSec: 2.5}` throws;
    - `{title: '  '}` throws;
    - `{fit:'fill'}` passes.
  - A hub test: a device's `status` with `videoId` shows in `hub.current().videoId`.
- [ ] **Step 2: Run `node --test shared/protocol.test.ts shared/videos.test.ts server/hub.test.ts`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement the types and functions above.**
  - `EMPTY` in `display/main.ts` and every `DisplayConfig` literal in tests get `playlists: []` (typecheck finds them).
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(protocol): playlists in the display config, playVideo command, status videoId`.

### Task 2: Store — videos and playlists

**Files:**
- Create: `server/store-videos.ts`.
- Modify: `server/store.ts` (open the tables, spread the methods into `Store`, add `playlists` to `getConfig()`).
- Test: `server/store-videos.test.ts`.

**Interfaces:**
- **Consumes:** Task 1 types and `validateVideoPatch`.
- **Produces:** these `Store` methods.
  - `addVideo(v: { title: string; source: 'upload' | 'youtube'; sourceUrl: string | null }): VideoInfo`. New id, status `queued`, appended to `main`.
  - `getVideo(id: string): VideoInfo | null`.
  - `listVideos(): VideoInfo[]`, in `main` order.
  - `setVideoJob(id: string, s: { status: VideoStatus; progress?: number; error?: string | null }): void`. Never bumps the version.
  - `setVideoOutput(id: string, o: { file: string; poster: string; durationSec: number; width: number; height: number; bytes: number }): { previous: { file: string | null; poster: string | null } }`. Bumps the version.
  - `setVideoTitle(id: string, title: string): void`. Used for the yt-dlp title; bumps only if the video is playable.
  - `patchVideo(id: string, patch: unknown): { video: VideoInfo; refit: boolean }`. Validates, bumps; `refit` is true when `fit` changed.
  - `deleteVideo(id: string): VideoInfo`. `StoreMissing` when unknown; bumps.
  - `playlistVersion(): number`.
  - `setPlaylistOrder(playlistId: string, videoIds: string[], expectedVersion: number): void`:
    - `StoreConflict` on a version mismatch;
    - `StoreError` unless the ids are exactly the playlist's set;
    - bumps both the playlist version and the config version.
  - `getConfig().playlists`: `[{ id: 'main', name: 'Main', items }]` with playable videos only, mapped to `PlayItem`.
- **Schema:**
  - tables `videos`, `playlists` (seeded `main`) and `playlist_items(playlist_id, video_id, position)`;
  - created with `CREATE TABLE IF NOT EXISTS`, so an existing database gains them without touching slides or prefs;
  - bump `SCHEMA_VERSION` to `'3'`.

- [ ] **Step 1: Write failing tests** (temp-dir DB, as `server/store.test.ts` does).
  - **Basics:**
    - `addVideo` defaults match Global Constraints;
    - `listVideos` keeps insertion order.
  - **Playability:**
    - a queued video is not in `getConfig().playlists[0].items`;
    - after `setVideoOutput` it is, and `version` went up;
    - `setVideoJob(id,{status:'converting',progress:0.5})` leaves `version` unchanged.
  - **Re-convert:**
    - `patchVideo(id,{fit:'fill'})` returns `refit: true`;
    - `patchVideo(id,{title:'x'})` returns `refit: false`;
    - an invalid patch throws `StoreError`.
  - **Order:**
    - `setPlaylistOrder` with a stale version throws `StoreConflict`;
    - with a missing id it throws `StoreError`;
    - with a valid call the order changes.
  - **Delete:**
    - `deleteVideo` removes the video from the list and the playlist;
    - an unknown id throws `StoreMissing`.
  - **Migration:** opening a database created by the current `main` code (slides and prefs set) keeps them, and `playlists` is `[{id:'main', name:'Main', items:[]}]`.
- [ ] **Step 2: Run `node --test server/store-videos.test.ts`.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement `server/store-videos.ts`** as `videoTables(db)` + `videoMethods(db, { tx, bump, meta, putMeta })`, wired into `openStore`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(store): videos and playlists tables`.

### Task 3: Video tools — sniff, probe, framing, convert, poster

**Files:**
- Create: `server/video-tools.ts`, `server/video-tools.test.ts`.
- Modify: `server/config.ts` (add `ffprobePath` from `FFPROBE_PATH`, default `ffprobe`).

**Interfaces:**
- **Produces:**
  - `class VideoError extends Error`. Its message is shown to Jon.
  - `type Container = 'mov' | 'matroska' | 'avi' | 'mpegts'`.
  - `sniffVideo(head: Buffer): Container | null`:
    - `ftyp` at bytes 4–8 → mov;
    - `1A 45 DF A3` → matroska;
    - `RIFF....AVI ` → avi;
    - `0x47` at bytes 0 and 188 → mpegts.
  - `interface ProbeInfo { durationSec: number; width: number; height: number; fps: number; codec: string }`. `width`/`height` are display dimensions: rotation ±90 swaps them and SAR is applied.
  - `probe(file: string, o: { ffprobePath: string; container?: Container }): Promise<ProbeInfo>`. `VideoError` when there's no video stream or the duration isn't > 0.
  - `framing(p: ProbeInfo, fit: VideoFit): 'cover' | 'blurfill'`.
  - `convertArgs(input: string, container: Container, output: string, p: ProbeInfo, fit: VideoFit): string[]`. Includes `-progress pipe:1 -nostats -an`.
  - `runTool(cmd: string, args: string[], o: { signal?: AbortSignal; onStdoutLine?(l: string): void }): Promise<void>`:
    - rejects `VideoError` with the last stderr line on a non-zero exit;
    - rejects `VideoError('cancelled')` on abort;
    - a missing binary rejects with `VideoError("can't run <cmd>")`.
  - `convert(input: string, container: Container, output: string, o: { ffmpegPath: string; ffprobePath: string; fit: VideoFit; signal?: AbortSignal; onProgress?(f: number): void }): Promise<ProbeInfo>`:
    - probes the input and runs ffmpeg;
    - reports `out_time_us / duration` clamped to 0–1;
    - verifies the output with `probe` (codec `vp9`, 1280×720, duration > 0);
    - returns the output's info.
  - `makePoster(webm: string, jpg: string, atSec: number, o: { ffmpegPath: string; signal?: AbortSignal }): Promise<void>`.

- [ ] **Step 1: Write failing tests.**
  - Skip when ffmpeg is missing, like `backgrounds.test.ts`.
  - **Fixtures:** generate them in a temp dir with ffmpeg lavfi `testsrc2`, as H.264 MP4s:
    - 1920×1080 at 60 fps, 3 s;
    - 1080×1920 at 30 fps, 3 s;
    - 1920×1080 with `-display_rotation 90` (a phone-style rotated file);
    - 1440×1080 4:3;
    - an audio-only M4A.
  - **`sniffVideo`:** MP4 → `mov`, a generated WebM → `matroska`, a PNG → null.
  - **`probe`:**
    - the rotated file reports `width 1080, height 1920`;
    - the audio-only file rejects `VideoError`.
  - **`framing`:**
    - 1920×1080 `whole` → cover;
    - 1080×1920 → blurfill;
    - 1440×1080 → blurfill (4:3 is 25% off);
    - 1280×768 (6.7% off) → cover;
    - any input with `fill` → cover.
  - **`convert`:**
    - 1920×1080@60 → output probe is vp9, 1280×720, fps ≤ 30, no audio stream;
    - progress callbacks are increasing and end at ≥ 0.9.
  - **Rotated file, sideways check:** convert the rotated file with `whole`, then sample the centre pixel column of a frame. The middle third is not blurred, which shows the fitted strip sits in the centre: compare variance between the centre and the edges.
  - **Cancel:** aborting the signal mid-convert rejects `VideoError('cancelled')` within 1 s, and no ffmpeg process with the output path in its arguments remains (`pgrep -f`).
  - **`makePoster`** writes a JPEG starting `FF D8 FF`.
- [ ] **Step 2: Run `node --test server/video-tools.test.ts`.** Expected: FAIL (module missing).
- [ ] **Step 3: Implement.**
  - The blurfill graph is: `split` → background scaled to cover at 320×180, `boxblur=10:2`, `eq=brightness=-0.12`, scaled up to 1280×720 → foreground scaled to fit (`force_original_aspect_ratio=decrease`, `force_divisible_by=2`) → `overlay` centred → `setsar=1`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(server): video tools: sniff, probe, framing, VP9 convert, poster`.

### Task 4: yt-dlp — link check, download, version, update

**Files:** Create `server/ytdlp.ts`, `server/ytdlp.test.ts`. Modify `server/config.ts` (`ytdlpPath: string | null` from `YTDLP_PATH`).

**Interfaces:**
- **Consumes:** `runTool` and `VideoError` (Task 3).
- **Produces:**
  - `isYoutubeUrl(s: string): boolean`.
  - `resolveYtdlp(dataDir: string, envPath: string | null): string`. Order: `envPath`, then `DATA_DIR/bin/yt-dlp` if it exists, then `'yt-dlp'`.
  - `ytdlpVersion(bin: string): Promise<string | null>`.
  - `downloadVideo(url: string, outDir: string, o: { bin: string; signal?: AbortSignal; onProgress?(f: number): void }): Promise<{ file: string; title: string }>`:
    - output template `<outDir>/dl.%(ext)s`;
    - `--progress --newline`, with progress parsed from `[download]  42.3%` lines;
    - `--print before_dl:title:%(title)s`, and the final path from `--print after_move:file:%(filepath)s`.
  - `ytdlpAsset(platform: NodeJS.Platform, arch: string): string | null`.
  - `updateYtdlp(dataDir: string, o: { fetchImpl?: typeof fetch; platform?: NodeJS.Platform; arch?: string; verify?: (bin: string) => Promise<string | null> }): Promise<string>`:
    - downloads to `bin/yt-dlp.tmp`, `chmod 755`;
    - runs `verify` (default `ytdlpVersion`), then renames over `bin/yt-dlp`;
    - returns the version;
    - on any failure removes the temp file and throws `VideoError`.

- [ ] **Step 1: Write failing tests.**
  - **`isYoutubeUrl`:**
    - accepts `https://www.youtube.com/watch?v=x`, `https://youtu.be/x`, `https://www.youtube.com/shorts/x`;
    - rejects `http://youtube.com/watch?v=x`, `https://youtube.com.evil.test/x`, `https://evil.test/?u=youtube.com`, `-o/tmp/x`, `file:///etc/passwd`.
  - **`downloadVideo`**, run against a fake `yt-dlp` (a Node script written into a temp dir) that:
    - records its argv;
    - prints `title:Clip` and two `[download]` lines;
    - writes `dl.mp4`;
    - prints `file:<path>`.
  - **What `downloadVideo` must do:**
    - resolve `{file: …/dl.mp4, title: 'Clip'}`;
    - give progress `[0.4, 1]`;
    - pass argv containing `--ignore-config`, `--no-playlist`, `--` immediately before the URL.
  - **Failures and cancel:**
    - a fake that exits 1 with `ERROR: Video unavailable` rejects with a `VideoError` containing "Video unavailable";
    - abort rejects `'cancelled'`.
  - **`updateYtdlp`** with a fake `fetchImpl` and `verify`:
    - success writes `bin/yt-dlp` with mode 755 and returns the version;
    - when `verify` returns null, the old `bin/yt-dlp` is untouched and no `.tmp` remains;
    - `ytdlpAsset('win32','x64')` → null, and `updateYtdlp` throws `VideoError`.
- [ ] **Step 2: Run `node --test server/ytdlp.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(server): yt-dlp download and self-managed updates`.

### Task 5: Job queue

**Files:** Create `server/video-jobs.ts`, `server/video-jobs.test.ts`.

**Interfaces:**
- **Consumes:** Store methods (Task 2), `convert`/`makePoster`/`sniffVideo`/`VideoError` (Task 3), `downloadVideo` (Task 4).
- **Produces:**
  - `interface JobTools { convert: typeof convert; makePoster: typeof makePoster; download: (url: string, outDir: string, o: { signal?: AbortSignal; onProgress?(f: number): void }) => Promise<{ file: string; title: string }> }`.
  - `createVideoJobs(o: { store: Store; dataDir: string; ffmpegPath: string; ffprobePath: string; tools?: Partial<JobTools>; onConfigChange(): void; log?(msg: string): void }): VideoJobs`.
  - **`VideoJobs` methods:**
    - `addUpload(tmpFile: string, name: string, container: Container): VideoInfo`. Moves the file to `sources/<id>.<ext>`. The title is the name without its extension, or "Untitled video".
    - `addYoutube(url: string): VideoInfo`. The title is the URL until yt-dlp reports one.
    - `cancel(id: string): void`.
    - `retry(id: string): void`.
    - `reconvert(id: string): void`.
    - `remove(id: string): void`. Cancels, deletes the converted file, poster and source, then `store.deleteVideo`.
    - `active(): { id: string; status: 'downloading' | 'converting'; progress: number } | null`.
    - `idle(): Promise<void>`. Resolves when the queue is empty.
    - `close(): void`.
- **On create:**
  - empty `DATA_DIR/tmp/`;
  - mark `downloading`/`converting` videos `failed` with "interrupted by a server restart";
  - queue `queued` videos in `createdAt` order.
- **A job:**
  1. If there's no source file and the video is a YouTube one, it downloads (status `downloading`) and moves the result to `sources/`.
  2. It converts (`converting`) into `tmp/`.
  3. It makes the poster.
  4. It hashes the WebM, moves both files into `media/videos/`, calls `setVideoOutput` and deletes the previous files if their names differ.
  5. It sets `ready` with progress 1, then calls `onConfigChange()`.
- **On failure** the video becomes `failed` with the `VideoError` message (other errors: "conversion failed"), and the old output is kept.
- **Progress** is stored at most every 250 ms.

- [ ] **Step 1: Write failing tests.** Use real ffmpeg with a 2 s 640×360 H.264 fixture, and a fake download tool that copies a fixture.
  - **Upload:**
    - `addUpload` then `idle()` → status `ready`;
    - the `file` and `poster` exist under `media/videos/` and match `MEDIA_FILE_RE`;
    - `onConfigChange` was called;
    - the source is under `sources/`.
  - **YouTube:**
    - `addYoutube` with the fake download → `ready`, and the title becomes the fake's title;
    - a fake that throws `VideoError('Video unavailable')` → `failed` with that error.
  - **One at a time:** two uploads; the second stays `queued` while the first is `converting`. Check with a convert tool that waits on a promise the test controls.
  - **Cancel:**
    - during convert → `failed` "cancelled" and `tmp/` empty;
    - on a queued job → it never runs.
  - **Retry** of a failed upload → `ready`.
  - **Re-convert:**
    - while converting, `getConfig()` still lists the old `file`;
    - afterwards the new file is listed and the old files are deleted.
  - **Remove** during convert → the row is gone, the source deleted, and no files are left in `media/videos/` or `tmp/` (Review Focus 4).
  - **Restart (Review Focus 3):**
    - a store holding one `converting` and one `queued` video, plus a stray file in `tmp/`;
    - `createVideoJobs` → the first is `failed` "interrupted by a server restart", the second runs to `ready`, and the stray file is gone;
    - `retry` of the first → `ready`.
- [ ] **Step 2: Run `node --test server/video-jobs.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(server): video job queue: download, convert, cancel, retry, recover`.

### Task 6: HTTP — videos API, uploads, Range media, `playVideo`

**Files:**
- Create: `server/http-videos.ts`, `server/media-file.ts`.
- Modify: `server/http.ts` (delegate to `handleVideos` before the `switch`; add `VideoError` → 422 to the error mapping; for `playVideo`, return 409 with `"Add a video slide on the Slides page first"` when no enabled slide has type `video`); `server/main.ts` (create jobs, pass them in, `onConfigChange: hub.broadcastConfig`).
- Test: `server/http-videos.test.ts`, `server/media-file.test.ts`.

**Interfaces:**
- **Consumes:** `VideoJobs` (Task 5), `isYoutubeUrl`/`resolveYtdlp`/`ytdlpVersion`/`updateYtdlp` (Task 4), `sniffVideo` (Task 3).
- **Produces:**
  - `sendMediaFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, type: string): void`. Handles `GET`/`HEAD` with Range:
    - `bytes=a-b`, `a-` and `-n` → 206;
    - an unsatisfiable range → 416 with `Content-Range: bytes */size`;
    - no range, or several ranges → 200 with the whole file;
    - always `Accept-Ranges: bytes`, `Cache-Control: public, max-age=31536000, immutable`.
  - `handleVideos(req, res, url: URL, deps: { store; jobs; hub; dataDir; ytdlpBin(): string; updateYtdlp(): Promise<string> }): Promise<boolean>` (true when handled). Routes:
    - `GET /api/videos` → `{ videos: VideoInfo[], playlistVersion, active, disk: { videosBytes, sourcesBytes }, ytdlp: { version: string | null, managed: boolean } }`.
    - `POST /api/videos`:
      - `Content-Type: application/json` with `{url}`: 400 unless `isYoutubeUrl`;
      - otherwise a raw upload, with the name in `X-Filename` (URI-encoded);
      - streamed to `tmp/upload-<random>`, 413 above 4 GB (`Content-Length` checked first, then the running count);
      - 415 when `sniffVideo` of the first 16 bytes is null;
      - → 201 `{ video }`.
    - `PATCH /api/videos/:id` → `store.patchVideo`; if `refit`, `jobs.reconvert`; broadcast → 200 `{ video }`.
    - `DELETE /api/videos/:id` → `jobs.remove`; broadcast → 200.
    - `POST /api/videos/:id/cancel` and `POST /api/videos/:id/retry` → 200.
    - `PUT /api/playlists/main/order` `{videoIds, expectedVersion}` → 200, or 409 with the current list.
    - `POST /api/yt-dlp/update` → 200 `{ version }`, or 422 with the error.
    - `GET|HEAD /media/videos/<name>` → 404 unless `MEDIA_FILE_RE`, else `sendMediaFile` with `video/webm` or `image/jpeg`.
- **An aborted upload** (`req` `aborted`/`error`, or `res` `close` before the end) removes the temp file, creates no row and logs nothing at error level.

- [ ] **Step 1: Write failing tests.** Use a real server on port 0 with `jobs` from Task 5 (fake tools allowed).
  - **Range:**
    - `bytes=0-99` → 206, 100 bytes, correct `Content-Range`;
    - `bytes=-10` → the last 10 bytes;
    - `bytes=999999-` past the end → 416;
    - `HEAD` → headers only;
    - `/media/videos/../rotator.db` and `/media/videos/x.webm` → 404.
  - **Upload:**
    - posting an MP4 fixture → 201 with status `queued`, and the source exists;
    - posting a PNG → 415 and `tmp/` empty;
    - `Content-Length: 5000000000` → 413 before reading.
  - **Aborted upload (Review Focus 2):** start an upload with a real socket, write 1 MB, destroy the socket. Then:
    - within 1 s `tmp/` is empty;
    - `GET /api/videos` lists nothing;
    - no `console.error` was called (stub it).
  - **YouTube link:** `POST {url:'https://evil.test/x'}` → 400; a YouTube URL → 201.
  - **Patch:** `PATCH` with `{fit:'fill'}` on a ready video → status goes `queued`/`converting`, and `getConfig()` still lists the old file.
  - **Order:** `PUT …/order` with a stale version → 409.
  - **Cross-site:** a `POST /api/videos` with `Origin: http://evil.test` → 403 (the existing check).
  - **`playVideo`:**
    - with no video slide → 409 and the message;
    - with an enabled `video` slide → 200.
- [ ] **Step 2: Run `node --test server/http-videos.test.ts server/media-file.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement**, then wire `server/main.ts`.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(server): videos API, streamed uploads, Range media, playVideo`.

### Task 7: Display — `ctx.media`, the shared cursor, play now, status

**Files:**
- Create: `display/media.ts`, `display/media.test.ts`.
- Modify: `display/slide-api.ts`, `display/main.ts`, `display/thumb.ts` (nothing more than `playlists` passing through `thumbConfig`), and every test that builds a `SlideContext` (typecheck finds them).

**Interfaces:**
- **Consumes:** `Playlist`, `PlayItem`, the `playVideo` command and `normalizePlaylists` (Task 1).
- **Produces in `display/media.ts`:**
  - `interface MediaApi { items(playlistId: string): PlayItem[]; peek(playlistId: string): PlayItem | null; next(playlistId: string): PlayItem | null; url(file: string): string; playing(videoId: string | null): void; onChange(cb: () => void): () => void; onJump(cb: (playlistId: string) => void): () => void }`.
  - `createMedia(o: { serverUrl: string; storage: Storage | null; onPlaying(videoId: string | null): void }): MediaApi & { setPlaylists(p: Playlist[]): void; jumpTo(playlistId: string, videoId: string): boolean; nowPlaying(): string | null }`.
  - **Cursor rules:**
    - `next` returns the item at `nextId`, or if it's gone, the one at `min(nextIndex, n-1)`, then advances with wraparound;
    - `peek` doesn't advance;
    - `jumpTo` sets `nextId` and fires `onJump`.
- **`SlideContext` gains:**
  - `media: MediaApi`;
  - `thumb: boolean` (true in preview mode);
  - `isPaused(): boolean`.
- **`display/main.ts`:**
  - **Playlists:** `applyConfig` calls `media.setPlaylists(normalizePlaylists(raw.playlists))`.
  - **Play now:** `runCommand` `playVideo` looks for the first enabled slide with `type === 'video'`, then:
    - `jumpTo(settings.playlist ?? 'main', videoId)`;
    - if that slide is `rotation.current`, the slide restarts through `onJump`; otherwise `rotation.goto(id)`.
  - **Status:** `sendStatus` includes `videoId: media.nowPlaying()`, and `onPlaying` triggers `sendStatus`.
  - **Preview mode** passes `storage: null`.

- [ ] **Step 1: Write failing tests** (`display/media.test.ts`, with a `Map`-backed fake `Storage`).
  - **Advancing:**
    - with items A, B, C, `next` gives A, B, C, A;
    - `peek` doesn't advance.
  - **Cursor survives:**
    - a new `createMedia` over the same storage continues where it left off;
    - removing B while it's next makes `next` give C (same index);
    - after `jumpTo('main','C')`, `next` gives C and `onJump` fired with `'main'`;
    - `jumpTo` of an unknown id returns false.
  - **Edges:**
    - an empty playlist → `next` returns null;
    - `url('a.webm')` → `<serverUrl>/media/videos/a.webm`.
  - **`main.ts` routing:** a test in `display/stage.test.ts` style checking that `playVideo` picks the first *enabled* video slide in rotation order and ignores disabled ones. Extract the lookup as `findVideoSlide(slides: SlideInstance[]): SlideInstance | null` in `display/media.ts` so it's unit-tested.
- [ ] **Step 2: Run `node --test display/media.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement**, and add `media`/`thumb`/`isPaused` to `makeContext` and the test fakes.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(display): ctx.media with a shared playlist cursor; playVideo; status videoId`.

### Task 8: The `video` slide

**Files:**
- Create: `slides/video/display.ts`, `slides/video/player.ts`, `slides/video/player.test.ts`, `slides/video/display.test.ts`.
- Modify: `slides/README.md` (document `ctx.media`, `ctx.thumb`, `ctx.isPaused`).

**Interfaces:**
- **Consumes:** `MediaApi`, `SlideContext` (Task 7), `formatTemp` (`shared/units.ts`).
- **Produces in `slides/video/player.ts`:**
  - `interface VideoLike { currentTime: number; play(): Promise<void>; pause(): void; load(): void; setAttribute(n: string, v: string): void; removeAttribute(n: string): void; addEventListener(t: string, cb: () => void): void; removeEventListener(t: string, cb: () => void): void }`.
  - `playRange(item: PlayItem, rand: () => number): { start: number; end: number }`:
    - `full`: 0 → `durationSec`;
    - `segment`: `startSec` → `endSec`;
    - `duration`: `startSec` (or, with `random`, `rand() * max(0, durationSec − playSec)`) → `+ playSec`, capped at `durationSec`.
  - `class VisitPlayer`:
    - constructor options: `{ video: VideoLike; sched: Scheduler; media: MediaApi; playlistId: string; itemsPerVisit: number; isPaused(): boolean; onDone(): void; log: Logger; rand?: () => number }`;
    - `start(): void` begins a visit;
    - `restart(): void`, for play now;
    - `stop(): void` pauses, removes `src`, calls `load()`, clears timers and calls `media.playing(null)`.
  - **Playing an item:**
    - set `src` with `#t=<start>`, play, call `media.playing(item.id)`;
    - poll every 500 ms;
    - when `currentTime ≥ end − 0.05` (or `ended`), go to the next item, unless `isPaused()`, which seeks back to `start` and plays again.
- **Produces in `slides/video/display.ts`:**
  - `SlideModule` `{ type: 'video', name: 'Video', version: '1.0.0' }`;
  - **settings:**
    - `itemsPerVisit` (number, 1–20, default 1);
    - `overlay` (boolean, default false);
    - `overlayRole` (select over the six sensor roles, default `gpuTemp`);
    - `playlist` (kind `playlist`, default `main`);
  - `selfTimed: !ctx.thumb`, `fps: 30`;
  - a black full-bleed section with a `<video muted playsinline>` (`object-fit: cover`);
  - with the overlay on, the bottom-right corner shows the clock (respecting `prefs.clock24h`) and `formatTemp` of the role, in theme variables, with a text shadow;
  - in preview mode, an `<img>` of `media.peek()`'s poster (or a "No videos yet" card), and no `<video>`.

- [ ] **Step 1: Write failing tests** for `player.test.ts`, with a `FakeVideo` driven by the test and the existing `display/testing/fake-scheduler.ts`.
  - **`playRange`:**
    - `duration`+`random` with `rand=()=>0.5`, `durationSec 100`, `playSec 20` → `{start: 40, end: 60}`;
    - `playSec` longer than the video → `end = durationSec`.
  - **A visit:**
    - `itemsPerVisit 2` plays A, then B, then calls `onDone` once;
    - the next `start()` (a new visit) plays C (the shared cursor).
  - **Paused:** with `isPaused()` true, reaching `end` seeks to `start` and doesn't advance or call `onDone`.
  - **Stall:** `currentTime` never advancing for 8 s skips to the next item and logs a warning with the video id.
  - **All failing (Review Focus 5):**
    - a playlist of 5 where every item errors → `onDone` after exactly 3 failures, and the timers are cleared;
    - a playlist of 2 that both fail → `onDone` after 2.
  - **Empty playlist** → `onDone` on the next tick, not synchronously inside `start()`.
  - **`stop()`** removes `src` and calls `load()`, and nothing fires afterwards.
  - **Deleted mid-play (Review Focus 4):** the playing item disappears from `media.items()` (`onChange`) → it's skipped right away.
- [ ] **Step 2: Write failing tests** for `display.test.ts` (happy-dom).
  - In preview mode the slide renders an `<img>` with the poster URL and no `<video>`, and `selfTimed` is false.
  - With the overlay off there's no overlay element; with it on, the overlay shows the time and "—" for an unmapped role.
- [ ] **Step 3: Run `node --test slides/video/`.** Expected: FAIL.
- [ ] **Step 4: Implement**, then run `npm run gen:slides` (registers the type).
- [ ] **Step 5: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 6: Commit** `feat(slides): video slide`.

### Task 9: Control page — Videos tab

**Files:**
- Create: `control/pages/Videos.ts`, `control/VideoEdit.ts`, `control/pages/Videos.test.ts`, `control/time.ts`, `control/time.test.ts`.
- Modify:
  - `control/main.ts` (a `videos` tab after `slides`);
  - `control/api.ts`: `listVideos`, `uploadVideo(file, onProgress)` (XHR, `X-Filename`), `addYoutube`, `patchVideo`, `deleteVideo`, `cancelVideo`, `retryVideo`, `setVideoOrder`, `updateYtdlp`, `playVideo`;
  - `control/SettingsForm.ts` (the `playlist` kind renders an enabled select with one option, "Main playlist");
  - `control/pages/Now.ts` (shows "Playing: <title>" when `current.videoId` matches a video);
  - `control/styles.css`.

**Interfaces:**
- **Consumes:** the REST shapes from Task 6 and `VideoInfo` (Task 1).
- **Produces in `control/time.ts`:**
  - `parseTime(s: string): number | null` accepts `83`, `1:23` and `1:02:03`, with an optional `.5`;
  - `formatTime(sec: number): string` gives `m:ss`, or `h:mm:ss`.
- **The Videos page:**
  - **Add card:** a file input plus an upload progress bar, and a "Paste a YouTube link" field with an Add button.
  - **The list in playlist order.** Each row has:
    - the poster;
    - the title;
    - the duration;
    - a status (`Queued`, `Downloading 42%`, `Converting 61%`, `Failed: <reason>`, `Ready`, or for a re-convert: `Converting 61% — still playing the current version`);
    - a play-mode summary;
    - up/down buttons, plus drag on pointer devices;
    - Play now (ready videos only);
    - Edit;
    - Cancel (while queued or working);
    - Retry (failed);
    - Delete (`ConfirmDialog`).
  - **Edit panel (`VideoEdit`):**
    - title;
    - framing radios "Show whole video" / "Fill screen" (with the hint "Changing this re-converts the video");
    - mode select and its time fields;
    - `<video controls muted src=/media/videos/<file>>` with Set start here, Set end here and Preview (plays the range once);
    - when `canPlayType('video/webm; codecs="vp9"')` is `''`, the player is replaced by "This browser can't play the preview — type the times instead.";
    - Save shows server validation errors inline.
  - **Footer:** "Videos 120 MB · originals 340 MB", plus `yt-dlp <version>` and an "Update yt-dlp" button (busy state, then the result).
  - **Play now:** shows the server's 409 message in a `Notice` when there's no video slide.

- [ ] **Step 1: Write failing tests.**
  - **`time.test.ts`:**
    - `parseTime('1:23')` = 83;
    - `parseTime('83')` = 83;
    - `parseTime('1:2:3')` = 3723;
    - `parseTime('1:75')` = null;
    - `parseTime('')` = null;
    - `formatTime(3723)` = `'1:02:03'`.
  - **`Videos.test.ts`** (happy-dom, fake `api`, like `Themes.test.ts`):
    - **Status text:** rows render in order with the right status text for each `VideoStatus`, including the re-convert wording.
    - **Polling interval:** 1 s while a job is active and 10 s when idle. Assert on the `usePoll` interval, with fake timers.
    - **Delete:** opens `ConfirmDialog`, and `api.deleteVideo` is called only after Confirm.
    - **Reorder:** "Move down" calls `setVideoOrder` with the swapped ids and the current `playlistVersion`; a 409 reloads the list and shows a notice.
    - **Edit:** with `canPlayType` stubbed to `''` the fallback text shows instead of the `<video>`; Save sends the typed times parsed by `parseTime`.
    - **Play now:** a 409 shows "Add a video slide on the Slides page first".
    - **No popups:** `control/no-popups.test.ts` still passes (it scans the new files).
- [ ] **Step 2: Run `node --test control/`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `feat(control): Videos page`.

### Task 10: End-to-end smoke, then the real tools

**Files:** Modify `scripts/smoke.mjs`.

- [ ] **Step 1: Add smoke steps** (headless Chrome plays VP9).
  - **Upload and play:**
    - start the server with `YTDLP_PATH` pointing at a fake yt-dlp in the smoke's temp dir;
    - generate a 4 s 1080×1920 H.264 fixture with ffmpeg and upload it via `POST /api/videos`;
    - wait for `ready`;
    - add an enabled `video` slide via `PUT /api/slides`;
    - `goto` it;
    - on the widget page, wait until `#app .slide.active video` has `currentTime > 1`;
    - check `/api/state` `current.videoId` equals the video's id.
  - **Play now:** `POST playVideo` for a second uploaded video → `current.videoId` switches to it.
  - **Delete while playing:** delete the playing video → within 10 s the slide plays the other one, or rotation moves on.
  - **Tabs fit:** open the control page at 360×780 on `#/videos`; `document.documentElement.scrollWidth <= 360`; all six tab labels are visible.
- [ ] **Step 2: Run `npm run smoke` in the worktree.** Expected: all steps `ok`.
- [ ] **Step 3: Real-tool check** (in the worktree, on a throwaway server on port 8898 with its own `DATA_DIR`; never the live one).
  - **YouTube:** add `https://www.youtube.com/watch?v=jNQXAC9IVRw` (a 19 s public video) → `ready`; the output probe is vp9 1280×720.
  - **Update button:** `POST /api/yt-dlp/update` → a version string; `DATA_DIR/bin/yt-dlp --version` matches.
  - **Screenshot:** a puppeteer screenshot of `/display/dev.html` on the video slide, saved to the scratchpad for Jon.
- [ ] **Step 4: Run `npm test && npm run typecheck`.** Expected: pass.
- [ ] **Step 5: Commit** `test(smoke): video upload, play, play now, delete while playing; six tabs fit`.
