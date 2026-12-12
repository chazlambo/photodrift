# Photodrift — project context for Claude Code

Photodrift turns a folder of photos into a slideshow video and exports a clean MP4.
It has several **styles** (ways of making the slideshow), picked at the top of the panel:
Drift (the original slow parallax backdrop) and Magazine (collage pages, modelled on the
Magazine theme in Apple Photos). **It runs 100% in the browser**: no server, no uploads.
MP4 encoding happens locally: the browser's own encoders (WebCodecs) when it has them, ffmpeg.wasm otherwise.

## How it works
- Live preview and the MP4 export share the SAME canvas draw code (the style's engine), so
  the preview is exactly what gets encoded (WYSIWYG). Internal resolution is 1920×1080;
  the canvas is CSS-scaled to fit.
- Export draws every frame offline to an offscreen canvas: frame-perfect, not a real-time capture.
  Fast path (`renderFast`): each frame goes to WebCodecs `VideoEncoder` and into an MP4 through the
  vendored `mp4-muxer`. Fallback (`renderSlow`): JPEGs into ffmpeg.wasm's virtual FS, then H.264.
  Keep both working; `params.slowExport = true` forces the fallback for a test.
- The fallback uses the SINGLE-THREADED ffmpeg core (`@ffmpeg/core`, UMD from CDN) on purpose: no
  SharedArrayBuffer, so no COOP/COEP headers needed → works on plain GitHub Pages.

## File map
- `index.html`: shell; loads the vendored ffmpeg.wasm shim (`window.FFmpegWASM`)
- `css/styles.css`: styling (the same quiet dark look as UpdateHub; Bricolage Grotesque is loaded only for the title drawn on the canvas)
- `js/config.js`: `LOGW/LOGH`, the settings every style shares (`order`, `fps`), `placeholderSet()`
- `js/draw.js`: helpers the styles share (seeded RNG, rounded rect, cover-fit drawing with zoom, easing)
- `js/photoinfo.js`: `exifTime()`, `colourSignature()`, `lookDistance()`, `groupPhotos()` (moments by time, then scenes by look inside each moment)
- `js/beats.js`: `analyseSong(arrayBuffer)` -> `{ duration, bpm, period, beats, bar }` (onset curve, autocorrelation tempo, dynamic-programming beat tracker)
- `js/styles/index.js`: the `STYLES` list
- `js/styles/drift.js`, `js/styles/magazine.js`: one style each
- `js/host.js`: optional hand-off from another app on the same origin (`?host=<url>`): `readHost()`, `photoLoaders()`, `saveToHost()`
- `docs/ARCHITECTURE.md`: **read before changing behaviour**: a state diagram for every part (page state, loading, order, emphasis, playback, music, style interface, export, host mode) and the known sharp edges
- `js/render.js`: `renderMP4(style, params, getSet, onProgress, songs)` (WebCodecs export with an ffmpeg.wasm fallback), `exportKind()`, `cancelRender()`
- `vendor/mp4-muxer/`: the MP4 writer for the fast export (MIT, version in its file header)
- `js/focus.js`: `findFocus(img)` -> `{ keep, must }` (the people in a photo), and the crop arithmetic that uses it: `fitBox`, `paperLeft`, `focusPan`
- `vendor/mediapipe/`: MediaPipe Tasks Vision 1.4.0 (Apache-2.0) and the two models `focus.js` runs, about 27 MB, loaded only when photos are analysed
- `js/app.js`: style picker, preview loop, control generation, drag-reorder thumbnails, export wiring
- `.github/workflows/deploy.yml`: GitHub Pages auto-deploy on push to `main`

## Adding a style
A style is one module exporting an object, listed in `js/styles/index.js`:
`{ id, name, blurb, defaults, controls, levels, create(opts), estimate(set, P), summary(set, P), cap(set, P), seed? }`.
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
- Magazine's `soloChosen` (on by default) is a pass at the end of the grouping in `build()`: a photo alone on a
  page that was not set to level 3 is merged into a neighbouring page. One plain photo between two
  chosen whole-page photos is the case it cannot fix.
- Magazine's `build()` turns the page where `breakScore` is highest (a change of moment, then
  a change of scene, then look) and `together()` charges for mixing moments or scenes on a page.
- Songs live in `app.js` (`songs`, a list played one after another: bytes for the export, an `<audio>`
  each for the preview). `track()` makes the shared param `song` from them: the total `duration` and
  `parts` (each song's analysis plus `start` and `length`). Change the list only through `loadSong`,
  `removeSong`, `moveSongUp`, which call `musicChanged()`.
- The owner's arrangement of a page is the Magazine param `pageEdits` (see "The steps, the strip and
  arranging a page" in the architecture notes). In `build()` keep the natural shape search running
  before a forced layout, or every later page reshuffles.
- A host can keep a project's work (`projectState` / `restoreState` in `app.js`, `state` and `remember` in the
  manifest). Anything new the owner decides per project belongs in `projectState`, by photo file name.
- The page has five steps (Style, Photos, Pages, Music, Look) as panes; `redraw()` is the one way to repaint
  when not playing. Magazine's `schedule()` sets `starts[]` from the
  beats when `beatSync` is on; `fitSong` stretches the show to the song. The preview audio is
  slaved to `sim.t` when the engine has one.
- The beat tracker was checked against four songs with known tempos (within 1 BPM, or exactly
  half for one fast song, which is fine for page changes). If you change it, re-check tempo
  and the spread of beat spacing on real songs.

## Host mode (how UpdateHub uses this page)
- The owner's video hub (a separate local app, UpdateHub) shows this page in an iframe with
  `?style=magazine&host=<its manifest url>`. `host.js` loads the photos and the song the manifest
  lists and posts the exported MP4 back. The manifest format is at the top of `host.js`.
- Photodrift must stay generic about it: no host names in the code, same-origin URLs only, and with no
  `?host` it behaves exactly as the public page. Do not add anything that needs a server.
- `levels` (in a style) lists what the ★ cycles through; `seed` makes the export match the preview.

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
- Only in the fallback export: the first one downloads the ~30 MB ffmpeg engine (cached after), and
  all frames sit in memory during encode, so very long clips can hit WASM's memory ceiling.
- Photos are shrunk to 2560 px on load (`readPhoto`); the look signature is taken from the full
  picture first. Do not move the signature after the shrink without re-checking the grouping.

## Likely next tasks
- The sharp edges listed at the end of `docs/ARCHITECTURE.md` (export cancel and memory, URL clean-up).
- Optional: hero/landing section above the tool, favicon + social share image, demo GIF.
- Optional: move photo loading to a worker (`OffscreenCanvas`) to get the load time back down.
