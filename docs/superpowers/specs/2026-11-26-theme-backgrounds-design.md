# Theme backgrounds

**Status:** approved by Jon on 2026-11-26:
- "has to be uploaded"
- "one background image per theme again for consistency"
- "Blur would be nice"
- "absolutely slider"

## Intent

Jon wants more depth behind the slides: a photo, dimmed so the LCD still reads as mostly black. A theme is the unit
of consistency (see `2026-11-26-slide-themes-design.md`), so each theme owns at most one background image, and
switching theme switches the image.

## Goals

- **Per-theme image.** Instrument and Signal can each have one uploaded image, or none. None means plain black,
  as today.
- **Two sliders per theme, live on the LCD:**
  - **brightness:** default 0.15, range 0.05 to 0.40; the cap keeps the slide text readable;
  - **blur:** default 6 px, range 0 to 24 px.
- **Control page.** A Background row per theme on Settings, with:
  - a thumbnail;
  - Upload (a file input; no browser popups);
  - the two sliders;
  - Remove, behind the styled ConfirmDialog.
- **Server.**
  - Accepts JPG, PNG or WebP up to 15 MB.
  - Normalizes it once with ffmpeg: cover-crop and scale to exactly 1256×696, encoded as JPEG (the Mac's Homebrew ffmpeg has no WebP encoder).
  - Stores it under `DATA_DIR/backgrounds/` with a content-hash file name, so a replacement is a new URL and the
    LCD never shows a stale cached copy.
  - Serves it from the server.

## Non-goals

- An image per slide.
- Video backgrounds.
- Server-side blur. Blur is CSS so the slider is live.
- An image library or history: replacing an image deletes the old file.

## Anti-goals

- Anything that costs per-frame work at 5 fps. The layer is static, and CSS `filter: blur()` on a static layer
  rasterizes once.
- Text that becomes hard to read. Brightness is capped, and the image sits under the slides, never over them.
- A `data:` or `blob:` image URL. The iCUE runtime blocks both; the image must be served over HTTP from the server.

## Approaches

1. **Upload, normalize on the server, CSS dim and blur on the LCD (chosen).**
   - The panel only ever decodes a 1256×696 image.
   - Brightness and blur stay live sliders with no re-upload.
2. **Bake brightness and blur into the image on the server.**
   - Cheapest for the panel.
   - Every slider move is a re-encode, and the slider stops feeling live.
3. **Use the original upload with CSS `background-size: cover`.**
   - No ffmpeg.
   - The panel decodes a possibly 6000-px photo, and any format Chromium happens to read gets through unchecked.

## Design

- **Data.**
  - `DisplayConfig.backgrounds: Record<Theme, { file: string; brightness: number; blur: number } | null>`, stored
    in the store's meta table.
  - Old configs have none, so every theme is `null`.
  - Changes bump the config version; they don't bump `slidesVersion`.
- **API.**
  - `PUT /api/backgrounds/:theme`: raw image body; 415 for other types, 413 over 15 MB.
  - `PATCH /api/backgrounds/:theme {brightness?, blur?}`: values are validated and clamped, otherwise 400.
  - `DELETE /api/backgrounds/:theme`.
  - `GET /media/backgrounds/<file>`: long-lived cache headers.
  - An unknown theme is 404.
- **Processing.**
  - ffmpeg command: `scale=1256:696:force_original_aspect_ratio=increase,crop=1256:696`.
  - A probe failure or decode failure is a 422 with a readable message, and the old image is kept.
- **Display.**
  - `#app` gets a `#bg` layer behind the slides.
  - Its background is `serverUrl + '/media/backgrounds/' + file` for the active theme.
  - `opacity` is the brightness and `filter: blur(Npx)` is the blur.
  - The layer extends `2×blur` beyond the panel on each side so the edges don't fade.
  - It cross-fades over 400 ms when the theme or image changes.
  - If the image fails to load, the layer stays black and the failure is logged.

## Risk to check first: checked 2026-11-26, passed

A spike build on the real LCD (role `device`, boot path `live`) loaded a 1256×696 PNG and JPEG from the server via `new Image()`, and issued the CSS `background-image` request. The design stands.


The widget's network permissions are fixed at install. Images must load from the server hosts the widget already
allows; the loader's fetches do, but a CSS `url()` image hasn't been tried on the device.

Verify this on the panel before building the upload path. If it fails, fall back to fetching the bytes with
`fetch()`. A `blob:` URL is blocked, so that fallback needs another route, which would change this design. Come
back to Jon in that case.

## Left to the builder

- JPEG quality (`-q:v` around 3).
- Thumbnail size on the control page.
- Slider step sizes: brightness 0.01, blur 1 px.
