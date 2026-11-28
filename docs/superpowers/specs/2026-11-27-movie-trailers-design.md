# Movie Trailers From TMDB — Design (Plan 3e)

Date: 2026-11-27
Status: approved 2026-11-27 (Jon: "Go ahead and implement this, when you think it's good put it on the device.")
Parent: `2026-11-26-video-slides-design.md`, `2026-11-26-multiple-playlists-design.md`.

## Intent

Something good on the LCD without curating it: a playlist that fills itself with movie trailers from a
year range Jon picks, and keeps changing. Jon: "Just something good on the screen, so we could do a year
range?" and "a 'present' checkbox next to the 2nd year field so it's set and forget."

## Goals

- A playlist can be switched to **Trailers from TMDB** with: From year, To year or **present**, how many
  trailers to keep (default 20) and how many to swap each day (default 5).
- The server keeps it filled and rotating on its own; the existing video slide plays it (1–N per visit
  via "Videos per visit"). Nothing on the LCD side changes.
- With "present" (or a To year of this year or later), **new trailers come first**, and upcoming movies
  count: in January a "2027" playlist starts small and grows as trailers come out.
- **Newest trailer per movie**: if a movie in a present-style feed gets a newer trailer, it replaces the
  old one.
- Disk use stays flat: rotated-out trailers are deleted with their files.

## Non-goals

- Titles, release dates or posters on the LCD. Genre or rating filters. Sources other than TMDB.
- Streaming from YouTube on the LCD (impossible: everything is downloaded and converted, as today).
- Dropping kept originals to save disk (trailers keep theirs like any video).

## Anti-goals

- The TMDB key reaching the LCD, the display config, logs or any GET response (only "a key is set,
  ending …abcd").
- The rotation deleting videos Jon added himself to the playlist: only videos the feed added are touched.
- A failed or vanished YouTube trailer being retried every day.
- A trailer Jon deleted by hand coming back.
- The pool emptying during a swap: old trailers go only after their replacements are ready.

## Approaches

- **A. A trailer feed on a playlist (Jon's pick).** Playlist settings gain the feed; a server job picks
  movies, queues downloads through the existing queue, and trims. Reuses playlist, queue and player.
- **B. A new "Trailers" slide type** with its own hidden playlist. Rejected: duplicates the video slide
  (every playback fix twice) and ties a download job to slide settings.
- **Source**: TMDB (year filtering, popularity, trailer lists) over a re-synced YouTube channel (no year
  ranges). Needs Jon's free TMDB API key.

## How it works

### TMDB (`server/tmdb.ts`)

- Base `https://api.themoviedb.org/3` (`TMDB_URL` env overrides it for tests and the smoke run).
- The key is either a v3 API key (sent as `api_key=`) or a v4 read access token (starts with `eyJ`,
  sent as `Authorization: Bearer`). Saving a key checks it with `GET /authentication`.
- `GET /discover/movie` with `primary_release_date.gte/lte`, `sort_by=popularity.desc`,
  `include_adult=false`, `include_video=false`, `language=en-US`, optional `vote_count.gte`, up to 5 pages
  (100 movies) per query.
- `GET /movie/{id}/videos?language=en-US`; the trailer is the newest `site: "YouTube"` video of type
  `Trailer` (else `Teaser`), official ones first. No such video: the movie is skipped and remembered.

### Which movies (`shared/trailers.ts`, pure)

- Ranges, with `today` and `upcomingEnd = today + 2 years` (present) or Dec 31 of the To year:
  - **established**: From Jan 1 … min(To Dec 31, today − 60 days), `vote_count.gte=100`;
  - **recent**: max(From, today − 60 d) … min(To, today), no vote minimum (new releases have few votes);
  - **upcoming**: max(From, tomorrow) … upcomingEnd, no vote minimum (TMDB popularity tracks the hype).
  Empty ranges are skipped. Candidates are merged and ordered by popularity.
- **Fresh mode** = present, or To ≥ this year. Picks: movies never added before, by popularity, then
  the rest, least recently added first. **Past mode**: never-added movies in random order, then least
  recently added. Movies already in the playlist or marked bad are never picked.

### A run (`server/trailer-feeds.ts`), daily per feed, or "Refresh now", or on saving the feed

1. Fetch candidates. Remove feed videos whose movie's release year is now outside the range.
2. `wanted = (pool size − feed videos not failed) + swaps per day`, floored at 0, capped by candidates.
   Swaps only happen when the pool is full; below the target it just fills.
3. For each pick, look up its trailer; queue it with `jobs.addYoutube(watchUrl, playlistId,
   "<title> (<year>)")` and tag the video with the movie id. Stop at `wanted` or after 3× as many
   lookups.
4. Fresh mode: also re-check trailers of the movies in the pool; a newer trailer is queued for the same
   movie.
5. Record `last_run_at`, or the error ("TMDB refused the key", "couldn't reach TMDB: …").

### Trim (every 10 minutes, no network)

- Feed videos that **failed** (download or conversion): deleted, and the movie marked bad.
- Two feed videos for the same movie: once the newer is ready, the older is deleted.
- More **ready** feed videos than the pool size: the oldest-added are deleted down to the pool size.
- Deleting goes through `jobs.remove` (cancels jobs, removes files, updates the LCD).

### Scheduling

- A 10-minute timer in the server: trim every feed, then run any enabled feed whose last run is 24 h or
  more ago (so a restart catches up). Feeds run one at a time; a run in progress is not started twice.
- Nothing runs without a key; the feed shows "Add a TMDB key in Settings".

### Data (store)

- `meta.tmdbKey` (server-only).
- `trailer_feeds`: `playlist_id` (PK), `from_year`, `to_year` (null = present), `pool_size`,
  `swaps_per_day`, `last_run_at`, `last_error`.
- `trailer_movies`: `playlist_id`, `movie_id` (PK together), `title`, `release_date`, `last_added_at`,
  `bad` (no trailer, or its video failed).
- `videos.tmdb_movie_id` (null for everything else). Deleting a playlist deletes its feed and movies.
- Limits: years 1900 … this year + 2, From ≤ To; pool 1–50; swaps 0–pool.

### REST

- `GET /api/tmdb` → `{ configured, hint }` (`hint` = last 4 characters). `PUT /api/tmdb { key }`
  (checked with TMDB first; 400 with the reason if refused). `DELETE /api/tmdb`.
- `GET /api/videos` gains `trailers` (the current playlist's feed or null) and `tmdbConfigured`.
- `PUT /api/playlists/:id/trailers { fromYear, toYear|null, poolSize, swapsPerDay }` saves and starts a
  run; `DELETE` turns the feed off (its videos stay, as ordinary videos); `POST …/trailers/refresh` runs
  now and returns `{ added, error }`.

### Control page

- **Settings**: a "Movie trailers" card: TMDB key (password field) with Save / Remove, "Key saved
  (…abcd)", a link to where to get one, and TMDB's notice: "This product uses the TMDB API but is not
  endorsed or certified by TMDB."
- **Videos**, under the playlist bar: "Fill with movie trailers…" opens From / To / ☐ present / Keep /
  Swap per day, Save, Cancel. With a feed on: "Trailers from TMDB · 1980–1989 · keeps 20, swaps 5 a
  day · updated 3 h ago", the last error if any, Refresh now, Change, Turn off. Without a key: a
  pointer to Settings.

## Constraints

- Everything in the parent designs holds (VP9 conversion, one job at a time, no JS popups).
- The TMDB key never leaves the server except to TMDB.
- Development in a worktree; tests use a fake TMDB (injected fetch); deploy with `npm run deploy`.

## Left to the builder

- Exact table/column names, module boundaries, UI layout within the existing styles.

## Changes after review (2026-11-27)

A fresh review of the branch found these; the code follows this section where it differs from above.

- **No trailer yet ≠ bad.** A movie with no usable trailer is looked at again after 3 days, so upcoming
  films get in once their trailer is out.
- **Failures ban a trailer, not a movie, and only when permanent** (unavailable, private, removed,
  age-gated, blocked in the country). A restart (`interrupted by a server restart`), network trouble or
  YouTube's bot check just removes the video; it can be picked again.
- **Daily cap.** A run adds `max(pool − trailers in range, swaps − trailers added in the last 24 h)`, so
  Refresh now, re-saving and error retries never add more than the daily swaps. Refresh on a day that's
  already swapped says "Nothing new to add today".
- **Changing the years** no longer deletes at once: out-of-range trailers don't count toward the pool, the
  new range fills, and trim removes out-of-range ones first as the new ones become playable.
- **Turning a feed off keeps its tags and history**, so turning it on again carries on with the same
  trailers. Deleting the playlist forgets everything. **A moved trailer** loses its tag (an ordinary video
  in its new playlist).
- **Deleted by hand** (Videos page Delete): that movie is never picked again for that playlist.
- **Saving the key** runs feeds that were waiting for one right away.
- One movie TMDB can't look up (HTTP error) is skipped; the run carries on. The 10-minute check catches
  and logs its own errors.
