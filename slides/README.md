# Writing a slide

A slide type is one folder: `slides/<type>/`. The folder name **is** the type.

```
slides/my-slide/
  display.ts     required: what draws on the LCD
  server.ts      optional (Plan 2): fetches and caches outside data for the display part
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
- **Use `ctx` for everything outside your box:** settings, prefs (units, 12/24 h), sensor values,
  time (`ctx.now()`), logging (`ctx.log`), and your server part (`ctx.api(path)`).
- **Never fetch other websites from the display.** The widget's network permissions are fixed when
  it's installed, so a new domain would force everyone to reinstall it. Put outside requests in your
  server part and call it through `ctx.api()`.
- **Stop work when hidden.** Timers and `requestAnimationFrame` loops should run only between
  `show()` and `hide()`. Use `root.ownerDocument.defaultView` for timers.
- **Never throw on purpose.** If something's missing, show `—`. A slide that throws is skipped
  and logged, not fatal.

After adding or renaming a folder, run `npm run gen:slides` (the build does this for you), then
add a test in `slides/slides.test.ts` if your slide has logic worth pinning.
