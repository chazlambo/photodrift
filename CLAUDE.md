# Photodrift — project context for Claude Code

Photodrift turns a folder of photos into a slideshow video and exports a clean MP4.
It has several **styles** (ways of making the slideshow), picked at the top of the panel:
Drift (the original slow parallax backdrop) and Magazine (collage pages, modelled on the
Magazine theme in Apple Photos). **It runs 100% in the browser**: no server, no uploads.
MP4 encoding happens locally via ffmpeg.wasm.

## How it works
- Live preview and the MP4 export share the SAME canvas draw code (the style's engine), so
  the preview is exactly what gets encoded (WYSIWYG). Internal resolution is 1920×1080;
  the canvas is CSS-scaled to fit.
- Export draws every frame offline to an offscreen canvas, writes JPEGs into
  ffmpeg.wasm's virtual FS, then encodes H.264 — frame-perfect, not a real-time capture.
- Uses the SINGLE-THREADED ffmpeg core (`@ffmpeg/core`, UMD from CDN) on purpose: no
  SharedArrayBuffer, so no COOP/COEP headers needed → works on plain GitHub Pages.

## File map
- `index.html`: shell; loads the vendored ffmpeg.wasm shim (`window.FFmpegWASM`)
- `css/styles.css`: styling (dark cinematic; Instrument Serif + DM Mono + Bricolage Grotesque)
- `js/config.js`: `LOGW/LOGH`, the settings every style shares (`order`, `fps`), `placeholderSet()`
- `js/draw.js`: helpers the styles share (seeded RNG, rounded rect, cover-fit drawing with zoom, easing)
- `js/photoinfo.js`: `exifTime()`, `colourSignature()`, `lookDistance()`, `groupPhotos()` (moments by time, then scenes by look inside each moment)
- `js/beats.js`: `analyseSong(arrayBuffer)` -> `{ duration, bpm, period, beats, bar }` (onset curve, autocorrelation tempo, dynamic-programming beat tracker)
- `js/styles/index.js`: the `STYLES` list
- `js/styles/drift.js`, `js/styles/magazine.js`: one style each
- `js/render.js`: `renderMP4(style, params, getSet, onProgress)` ffmpeg.wasm export + `cancelRender()`
- `js/app.js`: style picker, preview loop, control generation, drag-reorder thumbnails, export wiring
- `.github/workflows/deploy.yml`: GitHub Pages auto-deploy on push to `main`

## Adding a style
A style is one module exporting an object, listed in `js/styles/index.js`:
`{ id, name, blurb, defaults, controls, featureHint, create(opts), estimate(set, P), summary(set, P), cap(set, P), seed? }`.
- `create({ params, getSet, finite, seed })` returns an engine with `reset()`, `step(dt)`,
  `draw(ctx)`, `allDone()`, `refresh()`, `rebuildOrder()`, `onParam(key)` and `status()` (short
  HTML for the readout under the preview). `finite` is true for export: play once, then `allDone()`.
- `controls` entries: a slider (`min/max/step/fmt`, optional `notAbove` / `notBelow` naming the
  other half of a min/max pair), or `type: 'color' | 'toggle' | 'seg' (with `options`) | 'text'`.
- `estimate` is the video length in seconds, `cap` the most seconds an export may run.
- Set `seed` when the export must show exactly what the preview shows (Magazine does); leave
  it out for a style that should differ every time (Drift).
- The picker card's little picture is CSS: `.art-<id>` in `styles.css`.

## Magazine: what it copies and what it adds
Measured from screen recordings of the Apple theme (notes at the top of `magazine.js`): paper
rgb(236,238,235), 1 to 6 photos per page in fixed boxes that crop to fill, nothing moves while
a page is held, the old page fades out whole while new photos fade in one by one in reading
order with a soft shadow, bold white capital title at the bottom right of page one. Settings
that reproduce it: Layouts = Original, Page change = Fade, Slow zoom = off. Additions: Fit
photos (boxes sized from the photos' proportions, shape chosen for least cropping), photos
per page limits, slide / rise changes, slow zoom, starred photo gets the biggest box, layout
variation. Page shapes are the `SHAPES` trees; add a shape there and both layout modes use it.

## Order, emphasis and music (app-level, shared by the styles)
- `app.js` keeps `images` (the user's own order) and `playSet` (the showing order made by
  `arrange()` from the Order choice: time / moments / shuffle / manual). Styles only ever see
  `getSet()` in showing order plus `P.order` = `'ordered'` or `'shuffle'`. Each photo carries
  `time`, `sig`, `moment` and `scene` (both null when the order is manual or shuffled) and `level`.
- The look measure and its `LOOK_ALIKE` threshold (0.28) were tuned on a real trip: pairs taken
  within 10 s against pairs over an hour apart (AUC about 0.96), then checked unchanged on a
  second trip (AUC 0.97). Refitted weights gained under 0.005 AUC, so they were not changed. It compares colour, layout,
  brightness and detail; it knows nothing about faces or objects. Re-run that kind of check on
  real photos before changing the weights or the threshold.
- `level`: 0 plain, 1 biggest spot, 2 half page, 3 full page. A style lists what it supports in
  `levels` (the ★ cycles through them); `featured` is kept as `level > 0` for Drift.
- Magazine's `build()` turns the page where `breakScore` is highest (a change of moment, then
  a change of scene, then look) and `together()` charges for mixing moments or scenes on a page.
- A song lives in `app.js` (`song`: bytes for the export, an `<audio>` for the preview) and
  its analysis is the shared param `song`. Magazine's `schedule()` sets `starts[]` from the
  beats when `beatSync` is on; `fitSong` stretches the show to the song. The preview audio is
  slaved to `sim.t` when the engine has one.
- The beat tracker was checked against four songs with known tempos (within 1 BPM, or exactly
  half for one fast song, which is fine for page changes). If you change it, re-check tempo
  and the spread of beat spacing on real songs.

## Conventions
- Vanilla ES modules, no build step, no framework. Keep it that way unless asked.
- Panel controls are generated from the style's `controls` array: add or change a control
  there, not in HTML.
- Each style has its own params object (`paramsOf[id]` in `app.js`), so switching styles
  keeps both sets of settings. Most params are read at draw time; the engine's `onParam(key)`
  handles the ones that need a rebuild.
- No localStorage/sessionStorage anywhere.
- To check a change: serve the folder, open `?style=magazine`, and use `window.photodrift`
  (`sim`, `params`, `startStyle`, `setPlaying`, `redraw`) from the console to freeze a moment.

## Run / deploy
- Local: `npx serve .` or `python3 -m http.server 8080` (needs http://, not file://).
- Deploy: push to `main`; in GitHub repo Settings → Pages set Source = "GitHub Actions".

## Known caveats
- First export downloads the ~25 MB ffmpeg engine (cached after).
- All frames sit in memory during encode, so very long clips can hit WASM's memory
  ceiling. Mitigate with a lower frame rate (Export) or shorter clips.

## Likely next tasks
- Initialize git, push to a new GitHub repo, enable Pages (Actions source).
- Optional: hero/landing section above the tool, favicon + social share image, demo GIF.
- Optional speed-up: switch `render.js` to `@ffmpeg/core-mt` + add `coi-serviceworker`
  for cross-origin isolation (see README "faster exports").
