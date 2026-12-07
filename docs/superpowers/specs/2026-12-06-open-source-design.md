# Open-sourcing LCD Rotator: design

Status: approved by Jon, 2026-12-06.

## Intent

Put the project out there: a public GitHub repo with a good README and nice screenshots. It is not a push for
users or contributors, so easy installation for strangers is not a goal.

**Goals:** safe to run on a home network; nothing private in the repo or screenshots; a README worth reading.

**Non-goals:** a login, Docker Compose, prebuilt images, support for other hardware.

**Anti-goals:** breaking Jon's live LCD; publishing Jon's cameras, photos, network or location.

## Approaches to access control

1. **Request check, no login (picked).** One check on Host and Origin closes every cross-site hole found.
   It doesn't keep out other people on the same network; the README says so.
2. **Login.** Also covers people on the network, but the LCD can't type a password, so the widget would need its
   own token. Too much for a home gadget.

## The holes (reproduced 2026-12-06 on a throwaway server)

- Private reads accept `Origin: null`, which any website can send from a sandboxed iframe.
- `Host` isn't checked, so DNS rebinding can read and write.
- `/ws` accepts any Origin and sends the config, including the weather location. Open reads such as
  `/api/state` expose the same to any website.

## Request check

For every HTTP request and WebSocket upgrade:

- **Host** must be an IP address, `localhost`, a single-label name, a name under `.local`, `.internal` or
  `.home.arpa`, or one listed in `ALLOWED_HOSTS`. Public DNS can't point those local names at anything, which
  is what stops rebinding. Anything else: 403.
- **Origin** must be absent, the server's own, or `file://` (iCUE's widget page). Anything else: 403, no CORS headers.
- `ALLOW_NULL_ORIGIN=1` also accepts `null`, for the smoke test only: desktop Chrome sends it for `file://` pages.

Seen on the real LCD (2026-12-06): iCUE fetches with Origin `file://` but opens its WebSocket with `null`. So the
display first fetches `/api/ws-ticket`, which only an allowed page can read, and opens `/ws?ticket=…`; a WebSocket with
the right ticket may have Origin `null`. The ticket is random and changes when the server restarts.

Upgrading a running LCD: one still on display code from before the ticket can't connect to be told to reload. Run the
new server once with `ALLOW_NULL_ORIGIN=1`, let the LCD reload, then run it without.

## Everything else

- **README:** what it is, supported hardware (Corsair pump LCD, iCUE on Windows), setup, writing a slide
  (link to `slides/README.md`), security note ("trusted home network only, don't expose to the internet").
- **Screenshots:** `npm run screenshots` drives headless Chrome against a temporary server with made-up data:
  slides, themes, control page. Never reads `data/`.
- **Setup:** `SERVER_HOSTS` is required to package the widget. Jon's values live in a git-ignored file that the
  image build passes in.
- **YouTube downloads and trailer feeds:** off by default, switched on for Jon's install.
- **Legal:** MIT license, credits the data services require, "not affiliated with Corsair".
- **Housekeeping:** CI (type check and tests), remove `spike/`, run gitleaks. Keep `docs/superpowers/`.

## Left to the builder

File names, setting names not given above, screenshot composition, README wording.

## Needs Jon's go-ahead

Making the repo public.
