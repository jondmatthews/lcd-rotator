# Open-source release: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (native, in one session: heavy test runs
> must not overlap on this Mac). Steps use checkbox syntax for tracking.

**Goal:** make the repo ready to be public: safe on a home network, nothing private, a README with screenshots.

**Architecture:** one pure request check (`server/access.ts`) in front of every HTTP request and WebSocket upgrade.
YouTube becomes a server setting the control page reads. Screenshots come from a script that runs a temporary
server with made-up data.

**Tech stack:** Node 26, TypeScript run directly, `node --test`, puppeteer-core. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-06-open-source-design.md`

## Global constraints

- Local names: `localhost`, single-label, `.local`, `.internal`, `.home.arpa`. Env: `ALLOWED_HOSTS`, `ALLOW_NULL_ORIGIN=1`,
  `SERVER_HOSTS` (required to package), `YOUTUBE=1` (off by default).
- Screenshots never read `data/`. No `alert`/`confirm`/`prompt` in the UI.
- Commits signed, on branch `open-source-prep`. Making the repo public needs Jon's go-ahead.

## Review focus

1. `Host` as IPv6, upper case, with a trailing dot, or missing: the first three work, missing is refused. (Task 1)
2. iCUE's widget (`file://`) still gets CORS headers and a WebSocket. (Task 1, and Task 6 on the real LCD)
3. Videos queued from YouTube before it was switched off: they fail with a clear message, not a download. (Task 2)
4. YouTube off must not trim or delete trailers already downloaded. (Task 2)
5. Packaging without `SERVER_HOSTS`: a one-line explanation, not a widget pointing nowhere. (Task 3)

---

### Task 1: Request check

**Files:** create `server/access.ts`, `server/access.test.ts`; modify `server/http.ts`, `server/config.ts`,
`server/http.test.ts`, `scripts/smoke.mjs`.

**Produces:** `hostAllowed(host: string | undefined, extra: readonly string[]): boolean`;
`originAllowed(origin: string | undefined, host: string, allowNull: boolean): boolean`;
`AppConfig.allowedHosts: string[]`, `AppConfig.allowNullOrigin: boolean`.

- [ ] Tests for `hostAllowed`: true for `127.0.0.1:8787`, `[::1]:8787`, `LOCALHOST`, `my-server:8787`, `mini.local`,
  `my-server.internal.`, `a.home.arpa`, and `lcd.example.com` when listed; false for `undefined`, `''`,
  `evil.test:8787`, `127.0.0.1.evil.test`, `local.evil.test`, and `lcd.example.com` when not listed.
- [ ] Tests for `originAllowed`: true for `undefined`, `file://`, own http and https origin; `null` only with `allowNull`;
  false for `https://evil.test`.
- [ ] Server tests: foreign `Host` is 403 on read and write; `Origin: null` and `https://evil.test` are 403 with no
  CORS header on `/api/state` and `/api/integrations`; `file://` gets 200 and `access-control-allow-origin: *`; a
  WebSocket with a bad Origin or Host is refused with 403, and `file://` connects. Rewrite old tests that expect open reads.
- [ ] See them fail, implement, see them pass. The check replaces `PRIVATE`/`refused` in `http.ts`; writes keep the
  stricter same-origin rule. CORS headers go out only when an allowed Origin was sent; `Vary: Origin` always.
- [ ] Commit `fix(server): only answer local host names, the widget and the control page`.

### Task 2: YouTube off by default

**Files:** modify `server/config.ts`, `server/http.ts`, `server/http-videos.ts`, `control/api.ts`,
`control/pages/Videos.ts`, `control/pages/Settings.ts`, their tests.

**Produces:** `AppConfig.youtube: boolean` (env `YOUTUBE === '1'`); `youtube: boolean` in `VideosState` and `/api/state`.

- [ ] Server tests with it off: adding a link, playlist preview/import, yt-dlp update, saving a TMDB key and
  saving/refreshing a feed are 403 `YouTube downloads are off on this server (set YOUTUBE=1)`; uploads still work; a
  queued YouTube video fails with that message; feeds don't start or trim. Existing YouTube tests set `YOUTUBE: '1'`.
- [ ] Control tests with it off: no link form, trailer panel, yt-dlp line or TMDB card.
- [ ] See them fail, implement (the download tool itself is gated, so retries and the queue are covered), see them pass.
- [ ] Commit `feat: YouTube downloads and trailer feeds are opt-in`.

### Task 3: Nothing of Jon's baked in

**Files:** modify `scripts/package-widget.mjs`, `scripts/build-image.sh`, `Dockerfile`, `package.json`, `.gitignore`,
`.dockerignore`; delete `spike/`; create `deploy.env.example`, local `deploy.env` (git-ignored).

- [ ] `package-widget.mjs` without `SERVER_HOSTS` exits 1 with an example command. `smoke` defaults it to `localhost`.
- [ ] `build-image.sh` reads `deploy.env` and passes `SERVER_HOSTS`, `SERVER_PORT` and `YOUTUBE` as build args; the
  Dockerfile installs yt-dlp only when `YOUTUBE=1`.
- [ ] Remove `spike/` and its ignore lines. Say "the user" rather than "Jon" in code comments and `slides/README.md`.
- [ ] Verify: packaging fails without hosts, works with them; `npm run smoke` passes. Commit.

### Task 4: Screenshots

**Files:** create `scripts/screenshots.mjs`, `docs/screenshots/*.png`; modify `package.json`.

- [ ] `npm run screenshots`: temporary server and data folder, made-up sensors, weather, UniFi and photos, a well-known
  public place as the location. Takes slides at 1256×696, a theme sheet, and the control page at desktop and phone size.
- [ ] Look at every image: real content, no errors, nothing private. Commit.

### Task 5: README, license, CI

**Files:** create `README.md`, `LICENSE` (MIT, Jon Matthews, 2026), `.github/workflows/ci.yml`; modify `package.json`
(`license`), and add TMDB's and Open-Meteo's credits to the control page where missing.

- [ ] README per the spec, checked against the code for every command and setting it names.
- [ ] CI: Node 26, ffmpeg, `npm ci`, `npm run typecheck`, `npm test` on push and pull request.
- [ ] Commit.

### Task 6: Verify and deploy

- [ ] Type check, full tests, smoke, one after another. gitleaks over the whole history of `main` and this branch.
- [ ] One fresh reviewer over the branch diff; fix what's real.
- [ ] Keep the current image as `lcd-rotator:previous`, deploy, and confirm the LCD reconnects (`/api/state` lists a
  `device` client on the new version) and nothing is refused in the log. If not, restore it and fix.
- [ ] Ask Jon about merging and making the repo public.
