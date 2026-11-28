# Long Videos Continue Across Visits — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A per-video "Continue across visits" switch. A video with it on plays up to the slide's Duration per visit and picks up where it stopped next visit, until it reaches its end.

**Architecture:** The server stores a `resume` flag per video and puts it on each `PlayItem`. The display keeps a per-playlist bookmark `{ videoId, file, atSec }` inside the existing cursor entry in `localStorage` (`display/media.ts`). `VisitPlayer` (`slides/video/player.ts`) reads the bookmark when it starts a video, and writes it (holding the cursor on that video) when the Duration cap or an early hide cuts the video off.

**Tech Stack:** TypeScript on Node 24 (`node --test`, `node:sqlite`), Preact + htm on the control page.

**Spec:** `docs/superpowers/specs/2026-11-27-video-continue-design.md` (parent: `docs/superpowers/specs/2026-11-26-video-slides-design.md`).

## Global Constraints

- The field is `resume: boolean` on `PlaySettings` (so it travels on `VideoInfo`, `VideoPatch`, `PlayItem`). Default `false`. UI label: **"Continue across visits"**.
- `resume` is allowed with `full` and `segment` modes only. Switching to `duration` mode turns it off automatically, the way leaving `duration` turns off `random`. Asking for `resume: true` in `duration` mode is refused: `continue across visits only works with "whole video" or "start to end"`.
- Resume rewinds **2 s** (`RESUME_REWIND_SEC = 2`), never before the item's own start.
- Videos with `resume` off behave exactly as today. Every existing test keeps passing unchanged, apart from adding `resume: false` to fixture helpers.
- Configs cached before this change (items without `resume`) must still load: a missing `resume` reads as `false`, and the item is not dropped.
- Work in a git worktree. Nothing reaches `main` or the LCD (`npm run deploy`) without showing Jon first.
- Commits are SSH-signed: run git with `SSH_AUTH_SOCK=${SSH_AUTH_SOCK:-$HOME/.ssh/agent.sock}`, or the commit hangs.
- Never `alert`/`confirm`/`prompt` in the control page.

## Review Focus

1. **Play now on another video slide while a continuing video plays.** `jumpTo` moves the cursor, then the old slide's `hide()` → `stop()` runs. The old player must not drag the cursor back onto its video. Covered by the guarded `hold` (Task 2 test `hold is ignored once Play now moved the cursor`, Task 3 test `Play now elsewhere is not undone by the old player stopping`).
2. **`ctx.done()` → hide → `stop()` after a visit ended normally.** `stop()` must not write a second bookmark at the end of a finished video. Covered by the "finishing" guard (Task 3 test `a continuing video that finishes clears its bookmark and the playlist moves on`, which stops the player after done).
3. **Re-conversion (Framing change) or a changed start/end.** A bookmark for the old file, or outside the new range, must be ignored and cleared, so the video starts from its start point (Task 3 test `a stale bookmark is ignored`).
4. **Videos per visit > 1.** A continuing video cut off part-way ends the visit, even if fewer than N videos played (Task 3 test `a cut-off continuing video ends the visit early`).
5. **A cached config from before this change.** Items without `resume` must load with `resume: false` (Task 1 test in `shared/protocol.test.ts`).

Accepted, not handled: a page reload in the middle of a chunk loses that chunk's progress. The next visit resumes from the last bookmark, or from the start.

---

### Task 1: `resume` on the server and in the config

**Files:**
- Modify: `shared/protocol.ts` (`PlaySettings`, `isPlayItem`, `normalizePlaylists`)
- Modify: `shared/videos.ts` (`PLAY_DEFAULTS`, `KEYS`, `validateVideoPatch`)
- Modify: `server/store-videos.ts` (`videoTables` migration, `Row`, `toInfo`, `insert`, `toItem`, `patchVideo`)
- Test: `shared/videos.test.ts`, `shared/protocol.test.ts`, `server/store-videos.test.ts`; add `resume: false` to the PlayItem/VideoInfo fixture helpers in `display/media.test.ts`, `slides/video/player.test.ts`, `slides/video/display.test.ts`, `control/pages/Videos.test.ts`

**Interfaces:**
- Produces: `PlaySettings.resume: boolean`, `PlayItem.resume`, `VideoInfo.resume`, `VideoPatch.resume?`; `PLAY_DEFAULTS.resume === false`.

- [ ] **Step 1: Write the failing tests**

`shared/videos.test.ts`:
```ts
test('resume only with full or segment; leaving for duration mode turns it off', () => {
  const cur = { ...PLAY_DEFAULTS, title: 't', fit: 'whole' };
  assert.deepEqual(validateVideoPatch({ resume: true }, 100, cur), { resume: true });
  assert.deepEqual(validateVideoPatch({ resume: true, mode: 'segment', startSec: 5, endSec: 50 }, 100, cur), { resume: true, mode: 'segment', startSec: 5, endSec: 50 });
  assert.throws(() => validateVideoPatch({ resume: true, mode: 'duration' }, 100, cur), /continue across visits only works/);
  assert.throws(() => validateVideoPatch({ resume: 'yes' }, 100, cur), /resume must be true or false/);
  assert.deepEqual(validateVideoPatch({ mode: 'duration' }, 100, { ...cur, resume: true }), { mode: 'duration', resume: false });
});
```
Also extend `PLAY_DEFAULTS match the spec` to expect `resume: false`.

`shared/protocol.test.ts`:
```ts
test('normalizePlaylists: an item cached before resume existed loads with resume false', () => {
  const old = { id: 'a', title: 'a', file: 'a.webm', poster: '', durationSec: 9, mode: 'full', startSec: 0, endSec: null, playSec: 30, random: false };
  assert.equal(normalizePlaylists([{ id: 'main', name: 'Main', items: [old] }])[0]!.items[0]!.resume, false);
  assert.equal(normalizePlaylists([{ id: 'main', name: 'Main', items: [{ ...old, resume: true }] }])[0]!.items[0]!.resume, true);
});
```

`server/store-videos.test.ts`:
```ts
test('resume: stored, on the PlayItem, and an existing videos table gains the column', () => { ... });
```
It asserts: a new video has `resume === false`; `patchVideo(id, { resume: true })` → `getVideo(id).resume === true`; once the video is ready (use the existing helper the other tests use to mark it ready), `playlists()[0].items[0].resume === true`. Then it creates a DB with the *old* `videos` table (no `resume` column, copy the CREATE from `videoTables` minus the column), inserts a row, runs `videoTables(db)`, and checks the row reads back with `resume === false`.

- [ ] **Step 2: Run them to see them fail**

Run: `node --test shared/videos.test.ts shared/protocol.test.ts server/store-videos.test.ts`
Expected: FAIL (`resume` is unknown / undefined).

- [ ] **Step 3: Implement**

- `PlaySettings` gains `resume: boolean` (doc comment: "keep going from where the last visit stopped (full/segment only)").
- `isPlayItem` accepts `resume` when it is missing or boolean. `normalizePlaylists` maps each item to `{ ...item, resume: item.resume === true }`.
- `validateVideoPatch`: `'resume'` goes in `KEYS`; it must be a boolean; after merging, `if (current.resume && next.mode === 'duration' && !('resume' in p)) { out.resume = false; next.resume = false; }`, then refuse `next.resume && next.mode === 'duration'` with the Global Constraints message.
- `videoTables`: the same `PRAGMA table_info` pattern as `playlists.created_at`: `ALTER TABLE videos ADD COLUMN resume INTEGER NOT NULL DEFAULT 0`. `Row.resume: number`, `toInfo` maps `r.resume === 1`, `toItem` copies `resume`, `patchVideo`'s UPDATE writes `resume`. `insert` can rely on the column default.
- Add `resume: false` to the fixture helpers listed under Files.

- [ ] **Step 4: Run the full suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: all pass, no type errors.

- [ ] **Step 5: Commit** — `feat(videos): a per-video resume flag, stored and sent to the display`

---

### Task 2: The bookmark in `display/media.ts`

**Files:**
- Modify: `display/media.ts`
- Test: `display/media.test.ts`

**Interfaces:**
- Consumes: `PlayItem.resume`, `PlayItem.file` (Task 1).
- Produces, on `MediaApi`:
  ```ts
  export interface Bookmark { videoId: string; file: string; atSec: number }
  /** Where a continuing video stopped in this playlist, or null. */
  bookmark(playlistId: string): Bookmark | null;
  /** A continuing video was cut off at atSec: it plays next, from there. Ignored unless `item` is the
   *  video next() last returned for this playlist (Play now since then wins). */
  hold(playlistId: string, item: PlayItem, atSec: number): void;
  clearBookmark(playlistId: string): void;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
test('hold puts the video back as next and remembers where it stopped; it survives a reload', () => {
  // playlist A, B, C with storage; next() → A; hold('main', A, 42) → peek() is A, bookmark() is { videoId: 'A', file: 'A.webm', atSec: 42 }
  // a second createMedia on the same storage: peek() A, bookmark() the same
});
test('clearBookmark forgets it; the cursor stays where it is', () => { ... });
test('hold is ignored once Play now moved the cursor', () => {
  // next() → A; jumpTo('main', 'C'); hold('main', A, 42) → peek() still C, bookmark() null
});
test('jumpTo drops the bookmark', () => { /* next() A, hold A@42, jumpTo B → bookmark() null */ });
test('each playlist keeps its own bookmark', () => { ... });
test('a stored cursor from before bookmarks still loads', () => { /* storage holds { main: { nextId: 'B', nextIndex: 1 } } → peek B, bookmark null */ });
```

- [ ] **Step 2: Run to see them fail**

Run: `node --test display/media.test.ts`
Expected: FAIL (`hold` is not a function).

- [ ] **Step 3: Implement**

`Cursor` gains an optional `bookmark?: Bookmark`, saved under the same `rotator.videoCursor` key. Keep an in-memory `taken: Map<playlistId, videoId>`: `next()` sets it, and `jumpTo()` deletes it and the bookmark. `hold` checks `taken.get(id) === item.id` and that the item is still in the list. It then sets `cursors[id] = { nextId: item.id, nextIndex: <its index>, bookmark: { videoId: item.id, file: item.file, atSec } }` and saves. `next()` must carry the bookmark over when it rewrites the cursor. A malformed stored bookmark (wrong field types) reads as null.

- [ ] **Step 4: Run tests**

Run: `node --test display/media.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(display): playlists remember where a continuing video stopped`

---

### Task 3: The player continues across visits

**Files:**
- Modify: `slides/video/player.ts`
- Test: `slides/video/player.test.ts`

**Interfaces:**
- Consumes: `MediaApi.bookmark / hold / clearBookmark` (Task 2), `PlayItem.resume` (Task 1).
- Produces: `export const RESUME_REWIND_SEC = 2`. `playRange(item, rand, maxSec = null, from: number | null = null)`: when `from` is non-null, the start becomes `max(itemStart, from - RESUME_REWIND_SEC)`, and the cap counts from that start.

Behaviour (spec, "How it works"):
- **Starting an item** (`playNext`): if `item.resume` and `media.bookmark(pl)` matches (`videoId === item.id`, `file === item.file`, and `itemStart < atSec < itemEnd`, where the item's own range is `playRange(item, rand)`), start from it. Otherwise call `media.clearBookmark(pl)` if a bookmark exists. Keep the item's own (uncapped) end in a field, e.g. `ownEnd`.
- **Reaching the end** (`itemEnded`, not paused): if `item.resume` and `range.end < ownEnd - END_SLACK` (the cap cut it off), call `media.hold(pl, item, range.end)` and then `finish()`, which ends the visit even with fewer than `itemsPerVisit` played. If `item.resume` and it reached its own end, call `media.clearBookmark(pl)`, then carry on as today.
- **Paused**: if `item.resume` and the cap cut it off, set `range.end = ownEnd` and keep playing without seeking. At the real end it loops `range.start…ownEnd` as today.
- **`stop()` while `live`** (hidden early) for a resume item: `media.hold(pl, item, video.currentTime)` before releasing the decoder. Not when `finishing` (visit already over).

- [ ] **Step 1: Write the failing tests** (use `setup` with `storage: null` media; resume items via `item('L', { durationSec: 100, resume: true })`)

```ts
test('playRange from a bookmark rewinds 2 s, never before the start, and caps from there', () => {
  assert.deepEqual(playRange(item('a', { durationSec: 100, resume: true }), () => 0, 10, 30), { start: 28, end: 38 });
  assert.deepEqual(playRange(item('a', { mode: 'segment', startSec: 20, endSec: 90, durationSec: 100, resume: true }), () => 0, 10, 21), { start: 20, end: 30 });
});
test('a continuing video plays Duration, then the next visit picks up 2 s before where it stopped', () => {
  // [L(100 s, resume), B], maxItemSec 10: start → src L#t=0; play 10.1 s → done 1, media.peek is L, bookmark atSec 10
  // stop; start → src L#t=8
});
test('a continuing video that finishes clears its bookmark and the playlist moves on', () => {
  // L durationSec 15, maxItemSec 10: visit 1 cut at 10; visit 2 from 8 to 15 → done; stop() after done; bookmark null, peek B
});
test('a cut-off continuing video ends the visit early', () => {
  // [A, L(resume), B], itemsPerVisit 3, maxItemSec 10, A durationSec 5: A plays, L cut at 10 → done 1, B not started
});
test('hidden part-way, it resumes from where it was hidden', () => {
  // start; play 4 s; stop → bookmark atSec ≈ 4; start → src L#t=2 (approx, assert start between 1.9 and 2.1)
});
test('Play now elsewhere is not undone by the old player stopping', () => {
  // start (L); media.jumpTo('main','B'); player.stop() → peek still B, bookmark null
});
test('a stale bookmark is ignored: other file, or outside the range', () => {
  // hold L@50 then setPlaylists with L.file changed → start: src L#t=0, bookmark cleared
  // same with L as segment 0–40 → starts at 0
});
test('a video with resume off ignores the cap-and-continue path (today\'s behaviour)', () => {
  // the existing Duration-cap test, plus: after it, media.bookmark('main') is null
});
test('paused: a continuing video plays past the cap to its end', () => {
  // paused, L(20 s, resume), maxItemSec 5: play 12 s → still L, currentTime > 10 (not looped at 5)
});
```

- [ ] **Step 2: Run to see them fail**

Run: `node --test slides/video/player.test.ts`
Expected: the new tests FAIL; the existing ones pass.

- [ ] **Step 3: Implement** as described under Behaviour.

- [ ] **Step 4: Run tests**

Run: `npm test && npm run typecheck`
Expected: all pass.

- [ ] **Step 5: Commit** — `feat(video): a continuing video picks up where the last visit stopped`

---

### Task 4: The switch on the Videos page

**Files:**
- Modify: `control/VideoEdit.ts`, `control/pages/Videos.ts` (`modeSummary`)
- Test: `control/pages/Videos.test.ts` (it renders `Videos` with a fake api; open Edit from a row)

**Interfaces:**
- Consumes: `VideoInfo.resume`, `VideoPatch.resume` (Task 1).

- [ ] **Step 1: Write the failing tests**

```ts
test('modeSummary says when a video continues across visits', () => {
  assert.equal(modeSummary(v('a', { resume: true })), 'Whole video · continues across visits');
  assert.equal(modeSummary(v('a', { mode: 'segment', startSec: 5, endSec: 83, resume: true })), '0:05–1:23 · continues across visits');
});
```
And an Edit test (render `Videos`, click a row's Edit): with mode Whole video, a `data-field="resume"` checkbox is shown. Ticking it and saving sends `{ resume: true }`. In mode "Play N seconds" the checkbox is not rendered. Saving after switching a resume video to that mode sends `{ mode: 'duration', resume: false }` (as with `random`).

- [ ] **Step 2: Run to see them fail**

Run: `node --test control/pages/Videos.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`modeSummary` appends `' · continues across visits'` when `v.resume`. In `VideoEdit`, add `const [resume, setResume] = useState(v.resume)`. Below the mode fields, for `mode !== 'duration'`, render a switch the same way the `random` one is built:
```
<label class="field inline"><span class="field-label">Continue across visits</span><input type="checkbox" class="switch" data-field="resume" …/></label>
<span class="field-hint">Each visit plays up to the slide's Duration, then the next visit picks up where it stopped.</span>
```
In `save`: if `mode !== 'duration'` and `resume !== v.resume`, set `patch.resume = resume`; if `mode === 'duration'` and `v.resume`, set `patch.resume = false`.

- [ ] **Step 4: Run tests and builds**

Run: `npm test && npm run typecheck && npm run build:control && npm run build:display`
Expected: all pass, both builds succeed.

- [ ] **Step 5: Commit** — `feat(control): "Continue across visits" switch in video Edit`

---

### Task 5: Check it for real, then hand to Jon

- [ ] **Step 1:** Update the parent spec's Video slide section with one bullet pointing to `2026-11-27-video-continue-design.md`. Commit with the docs.
- [ ] **Step 2:** Run `npm test && npm run typecheck && npm run smoke`. Expected: all pass.
- [ ] **Step 3:** Run the server from the worktree on a spare port with a copy of `DATA_DIR`, not the live one. On the Videos page, turn the switch on for a video longer than the slide's Duration. Open `/display/` in a browser and confirm: the first visit stops at Duration, the next visit starts about 2 s before that point, and at the end the playlist moves on.
- [ ] **Step 4:** Stop. Show Jon the branch and results. Merging to `main` and `npm run deploy` wait for his go-ahead.
