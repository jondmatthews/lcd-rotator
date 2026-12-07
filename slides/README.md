# Writing a slide

A slide type is one folder: `slides/<type>/`. The folder name **is** the type.

```
slides/my-slide/
  display.ts     required: what draws on the LCD
  server.ts      optional: fetches and caches outside data for the display part
```

## The display part

`display.ts` default-exports a `SlideModule` (see `display/slide-api.ts`):

```ts
import type { SlideModule } from '../../display/slide-api.ts';

const mySlide: SlideModule = {
  type: 'my-slide',              // must equal the folder name
  name: 'My slide',              // shown in the control page
  version: '1.0.0',
  settings: [                    // the control page builds a form from this
    { key: 'title', label: 'Title', kind: 'text', default: 'Hello' },
    // kinds: text, number (min/max), boolean, select (options), duration (seconds),
    //        location ({name, lat, lon} via city search), sensor (a sensor id), playlist (Plan 3)
  ],
  mount(root, ctx) {
    root.innerHTML = `<h1>${ctx.settings.title}</h1>`;
    return {
      show() {},                  // became visible: start timers/animation
      hide() {},                  // no longer visible: stop them
      update(settings, prefs) {}, // settings or prefs changed
      destroy() {},               // removed from the rotation
      // fps: 5,                  // iCUE.fpsLimit while visible (default 5)
      // selfTimed: true,         // call ctx.done() when finished instead of using the duration
    };
  },
};
export default mySlide;
```

Rules:

- **Draw inside `root` only.** It is a 1256×696 box. Scope your CSS to your own class names.
- **Use `ctx` for everything outside your box:** settings, prefs (units, 12/24 h), time (`ctx.now()`),
  logging (`ctx.log`), and your server part (`ctx.api(path)`).
- **Sensors:** `ctx.sensor(role)` gives `{ value, units, name }` for the sensor the user assigned to a role
  (`cpuTemp`, `cpuLoad`, `gpuTemp`, `gpuLoad`, `coolant`, `pump`) or `null` if none; values are strings.
  `ctx.sensors.onChange(cb)` fires at most once a second. Format with `shared/units.ts`.
- **Videos:** `ctx.media` gives the playlists' playable videos (`items(id)`), the shared "next video"
  (`peek(id)` looks, `next(id)` takes it and moves on), `url(file)` for a file under `/media/videos/`,
  `playing(id | null)` to report what's on screen, and `onChange`/`onJump` (Play now) subscriptions.
  See `slides/video/` for a full example.
- **Previews and pause:** `ctx.thumb` is true in a theme card's preview on the control page: keep it
  light (the video slide shows a poster there). `ctx.isPaused()` says the rotation is paused; a
  self-timed slide should keep going instead of finishing.
- **Never fetch other websites from the display.** The widget's network permissions are fixed when
  it's installed, so a new domain would force everyone to reinstall it. Put outside requests in your
  server part and call it through `ctx.api()`.
- **Stop work when hidden.** Timers and `requestAnimationFrame` loops should run only between
  `show()` and `hide()`. Use `root.ownerDocument.defaultView` for timers.
- **Never throw on purpose.** If something's missing, show `—`. A slide that throws is skipped
  and logged, not fatal.

## Themes

One theme applies to every slide (Themes page). The display puts it on `#app` as `data-theme`, plus its layout
family as `data-layout` (`rings` or `panels`, from `shared/themes.ts`), and `display/main.css` gives each theme its
values for these variables:

`--bg --fg --muted --faint --rule --track --tick --tick-major --load --warm --accent --cell-off --font --num-weight --glow`

- **Use the variables, never fixed colours or fonts**, and your slide follows every theme (dark and light) with no
  extra work. `--load` is for machine values and `--warm` for the outside world.
- **Big numbers** get `font-weight: var(--num-weight); text-shadow: var(--glow);`, and may also take
  `font-family: var(--num-font, inherit); font-style: var(--num-style, normal)` (serif, italic and 7-segment themes).
- **Layout changes only when you need them.** Key them on the layout family, never on a theme name:
  `[data-layout="panels"] .my-thing { … }`, with one markup for every theme so switching restyles the slide live.
  `slides/system-stats` and `slides/clock-weather` do this, and read optional variables for the panels look, each
  with a fallback that is Signal's: `--bracket --panel-bg --panel-border --panel-head --panel-top --panel-radius
  --panel-blur --panel-flag --cell-w --cell-h --cell-gap --bar-radius --range-cell-w --range-cell-h`, and
  `--ring-width --ring-cap --label-font --occlude` for both layouts.
- **A theme's backdrop** (grid, sun, scanlines) is drawn in `#app .decor` (under the background photo, hidden while
  a photo shows) and `#app .decor-over` (over the slides), both created by `display/theme.ts`.
- **A new theme** is an entry in `shared/themes.ts` plus an `#app[data-theme="<id>"]` block in `display/main.css`.
  Keep text at least 4.5:1 against `--bg` and every colour of its backdrop (`display/theme.test.ts` checks).

## The server part (optional)

`server.ts` default-exports a `SlideServerPart` (see `server/slide-servers.ts`):

```ts
import type { SlideServerPart } from '../../server/slide-servers.ts';

const part: SlideServerPart = {
  type: 'my-slide',                         // must equal the folder name
  async handle({ method, path, query, body }) {
    if (method === 'GET' && path === '/data') return { status: 200, body: { hello: 'world' } };
    return { status: 404, body: { error: 'not found' } };
  },
};
export default part;
```

Requests to `/api/slides/my-slide/<path>` reach `handle` with `path = '/<path>'`; the display calls them
with `ctx.api('/data')`. Cache outside data here, give outbound requests a timeout, and on failure return
the last good value (marked stale) rather than an error, so the LCD never shows one. See
`slides/clock-weather/server.ts` for a complete example.

After adding or renaming a folder, run `npm run gen:slides` (the build does this for you), then
add a test in `slides/slides.test.ts` if your slide has logic worth pinning.
