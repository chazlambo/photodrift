# Photodrift: architecture

Every part of Photodrift as a state diagram, with the functions that implement it. Function names are
given instead of line numbers; search for the name. Working rules are in [`../CLAUDE.md`](../CLAUDE.md),
the user-facing description in [`../README.md`](../README.md).

Photodrift is a public static page, and it is also the montage step of the owner's video suite: it
runs inside UpdateHub, which hands it a video's photos and song and takes the MP4 back. The suite is
described in UpdateHub's `docs/VISION.md` and `docs/ARCHITECTURE.md` (a separate repository; on the
owner's PC it is the sibling folder `UpdateHub`). Photodrift knows nothing about UpdateHub by name:
see [Host mode](#10-host-mode).

**Keeping this true.** When you change a state, a transition or the style interface, change its
diagram in the same piece of work. The Mermaid blocks were parsed with Mermaid 11 when written.

## Contents

1. [What it is made of](#1-what-it-is-made-of)
2. [The page's state](#2-the-pages-state)
3. [Loading photos](#3-loading-photos)
4. [Order: moments and scenes](#4-order-moments-and-scenes)
5. [Emphasis: the star](#5-emphasis-the-star)
6. [Preview and playback](#6-preview-and-playback)
7. [Music and the beat](#7-music-and-the-beat)
8. [The style interface](#8-the-style-interface)
9. [Export](#9-export)
10. [Host mode](#10-host-mode)
11. [Deployment](#11-deployment)
12. [Known sharp edges](#12-known-sharp-edges)

---

## 1. What it is made of

```mermaid
flowchart TB
    html[index.html] --> app[js/app.js<br/>state, panel, preview loop, export button]
    app --> styles[js/styles/index.js<br/>STYLES]
    styles --> drift[drift.js]
    styles --> mag[magazine.js]
    app --> info[js/photoinfo.js<br/>EXIF time, look signature, grouping]
    app --> beats[js/beats.js<br/>tempo and beats]
    app --> render[js/render.js<br/>frames to MP4]
    app --> host[js/host.js<br/>optional hand-off]
    drift --> draw[js/draw.js<br/>seeded random, cover-fit drawing, easing]
    mag --> draw
    mag --> info
    render --> mux[vendor/mp4-muxer, the fast export]
    render --> ff[vendor/ffmpeg shim and worker, the fallback]
    ff -. "about 30 MB, from a CDN, first fallback export" .-> core[ffmpeg core, single thread]
```

Vanilla ES modules, no build step, no framework, no server, no `localStorage`. The canvas is always
1920×1080 (`LOGW`, `LOGH`) and CSS scales it to fit.

**The one idea that holds it together:** the preview and the export call the same `draw(ctx)` of the
same engine. What you see is what is encoded.

---

## 2. The page's state

All in module variables at the top of `app.js`.

| Variable | Holds |
| --- | --- |
| `images` | the photos in the owner's own order (loaded, or dragged) |
| `playSet` | the same photos in showing order, made by `arrange()` |
| `orderMode` | `time`, `moments`, `shuffle` or `manual` |
| `style`, `P`, `paramsOf` | the current style, its settings, and every style's settings (so switching loses nothing) |
| `sim` | the current style's engine, driving the preview |
| `playing`, `rendering` | preview running; an export in progress |
| `song` | `{name, bytes, ext, info}`; `info` is also the shared setting `song` |
| `host` | the manifest when opened by a host, else null |

```mermaid
stateDiagram-v2
    [*] --> Placeholders: page opens (startStyle)
    Placeholders --> Loading: photos dropped, picked, or fetched from a host
    Loading --> Previewing: applyImages
    Previewing --> Loading: other photos chosen
    Previewing --> Previewing: settings, order, star, style, song
    Previewing --> Paused: play button or Space
    Paused --> Previewing: play button or Space
    Previewing --> Exporting: Export
    Paused --> Exporting: Export
    Exporting --> Previewing: finished, failed or cancelled
```

Before any photo is loaded, `getSet()` returns coloured placeholder tiles, so every style can be
tried at once. `?style=magazine` opens on that style.

---

## 3. Loading photos

```mermaid
flowchart LR
    F[files] --> T{image type?}
    T -- no --> X[ignored]
    T -- yes --> E[exifTime<br/>first 256 KB, else the file date]
    E --> I[decode the full picture]
    I --> S[colourSignature<br/>16×16 sample: layout, hue, light, detail]
    S --> K[shrink to 2560 px on the long edge,<br/>keep as a JPEG blob and a small thumbnail]
    K --> A[applyImages:<br/>arrange, rebuild the engine, thumbnails, length]
```

`readPhoto` does this for one photo (a `File`, or a function that fetches one, which is how host
mode overlaps downloading with decoding). `loadFiles` runs up to 8 at a time, shows "Loading photos…
n of N", and calls `applyImages` once at the end. The look signature is always measured from the full
picture, so grouping does not depend on the shrink. Photos are kept at screen size because the
video is 1920×1080: a trip's worth of full-size photos used to hold hundreds of MB.
`applyImages` releases the object URLs of the photos it replaces. A file that will not decode
still gets a slot, with no signature. Browsers cannot draw HEIC, so those never arrive as images;
convert them first (ClipSorter does).

---

## 4. Order: moments and scenes

```mermaid
stateDiagram-v2
    [*] --> time
    time --> moments: Moments mixed (a new deal each click)
    time --> shuffle
    time --> manual: a thumbnail dragged, or My order
    moments --> time
    moments --> moments: clicked again, dealt again
    moments --> shuffle
    moments --> manual
    shuffle --> time
    shuffle --> moments
    shuffle --> manual
    manual --> time
    manual --> moments
    manual --> shuffle
```

| Mode | `playSet` | `moment`, `scene` on each photo | `P.order` given to the style |
| --- | --- | --- | --- |
| `time` | moments in the order they happened | set | `ordered` |
| `moments` | each moment kept whole, moments shuffled by `mixSeed` | set | `ordered` |
| `shuffle` | the owner's order; the style shuffles | null | `shuffle` |
| `manual` | exactly the thumbnails' order | null | `ordered` |

`groupPhotos` (`photoinfo.js`):

```mermaid
flowchart TD
    P[photos sorted by time] --> G[gap to the next photo]
    G --> M{gap > the larger of 20 minutes<br/>and 6 × the median gap?}
    M -- yes --> NM[new moment]
    M -- no --> SM[same moment]
    SM --> L[inside a moment: lookDistance between every pair]
    NM --> L
    L --> C[join the closest groups while their<br/>average distance is under LOOK_ALIKE 0.28<br/>with 0.07 off for shots within 20 s]
    C --> SC[scenes]
```

`lookDistance` compares colour layout, hue, brightness and detail. It knows nothing about faces or
objects. The weights and the 0.28 threshold were checked on two real trips (pairs taken within 10 s
against pairs over an hour apart; AUC 0.96 and 0.97). **Re-run that kind of check on real photos
before changing either.**

Magazine uses the grouping in two places: `breakScore` prefers to turn the page at a change of
moment, then of scene, then of look; `together` charges for mixing moments or scenes on one page.

---

## 5. Emphasis: the star

The ★ on a thumbnail cycles through the levels the current style lists in `levels`.

```mermaid
stateDiagram-v2
    [*] --> Plain
    Plain --> Biggest: star
    Biggest --> Half: star (Magazine)
    Half --> Full: star (Magazine)
    Full --> Plain: star
    Biggest --> Plain: star (Drift, which has one level)
```

| `level` | Magazine | Drift |
| --- | --- | --- |
| 0 | an ordinary box | an ordinary photo |
| 1 | the biggest box on its page | always on top, large and slow |
| 2 | half the page | as 1 |
| 3 | the whole page | as 1 |

`featured` is kept as `level > 0` for Drift.

---

### What matters in a photo (crops around people)

`js/focus.js`. After the photos are loaded, `analyseFocus()` in `app.js` looks at each one in the
background with two models that run in the page (`vendor/mediapipe`: EfficientDet-Lite2 for people and
animals, BlazeFace for close-up faces). Each photo is looked at whole and as four overlapping quarters,
so people far away are found. The answer is `im.focus = { keep, must }`, boxes in 0..1 of the photo:
`keep` is everyone whole, `must` their heads and faces (`undefined` = not looked at yet, `null` = failed,
`{keep: null}` = nobody). It takes about 0.3 s a photo, so it is kept in the project state by file name.

Two places use it:

- `drawItem` (`draw.js`) asks `focusPan` which part of the photo a crop shows: around the people, never
  cutting heads when the window can hold them. This replaces the centre crop and the random zoom drift.
- Magazine's `build()` passes every box through `fitBox`: when filling the place the layout gave it would
  cut into `keep`, the box takes the nearest shape that does not and the paper shows beside it; if that
  would fill under 72% of the place, bodies may be cut but never `must`. A photo with nobody in it must
  keep its middle (`CENTRE`). `paperLeft` adds the same thing to the cost of a candidate layout, so shapes
  that need no shrinking win. The Magazine setting `smartCrop` turns both off.

Checked on 47 photos of a real trip: 29 had people; with a centre crop 5 boxes cut a head (Fit photos)
and 4 (Original); with this, none. Thresholds (`PERSON_SCORE`, `FACE_SCORE`, `MIN_AREA`) were set by
looking at the boxes drawn over those photos; do the same on real photos before changing them. Known
limits: a single skier a few pixels tall is not found, and it knows people and animals, nothing else.

### The viewer

Thumbnails are 52 px, too small to judge a photo by. Clicking one (or "Look through the photos")
opens the viewer (`openViewer`, `drawViewer` in `app.js`; the `#viewer` block in `index.html`): one
photo at screen size, in the same order as the thumbnails, with a button per level. Keys: left and
right to move, 0 for plain, 1 to 3 for a level, S to step through them, F for the next featured
photo, Esc to close. Every change goes through `setLevel`, the same function the star button uses, so
the show, the length and the thumbnails stay in step. Its key handler runs first and swallows the
keys it uses, so Esc does not reach the player underneath.

---

## 6. Preview and playback

`loop` runs on every animation frame: when `playing` and not `rendering` it calls `sim.step(dt)`
(at most 0.1 s), `sim.draw(ctx)`, updates the readout and keeps the audio in step.

**Magazine** has a clock, `sim.t`. A page's life:

```mermaid
stateDiagram-v2
    [*] --> Arriving: starts[i] reached
    Arriving --> Held: every photo has faded in, one at a time in reading order
    Held --> Leaving: starts[i+1] reached
    Leaving --> [*]: faded to paper over 0.45 s while the next page arrives
```

- Nothing moves while a page is held, unless Slow zoom is on.
- In the preview the show loops (`t` wraps at `endAt`). In an export it plays once and fades to
  black over the last 1.2 s (`endFade`), then `allDone()` is true.
- Pages are built by `build()` and timed by `schedule()`. A change to a layout setting rebuilds;
  other settings are read at draw time (`onParam`, `LAYOUT_KEYS`).
- `seed: 1` is fixed, so the export shows exactly the pages of the preview. *Layout variation*
  re-rolls the choices.

**Drift** has no clock. Each photo is a particle:

```mermaid
stateDiagram-v2
    [*] --> Entering: spawned above the frame (or mid-screen when the preview starts)
    Entering --> Drifting: past the top fade zone
    Drifting --> Leaving: into the bottom fade zone
    Leaving --> Entering: preview, respawned with the next photo
    Leaving --> Dead: export, and the queue is empty
    Dead --> [*]
```

An export ends when the queue is empty and every particle is dead. Drift has no fixed seed, so each
run differs.

---

### The steps, the strip and arranging a page

The page is a bar (five steps and Export), the preview with a strip under it, and one pane per step
(`setTab`): Style, Photos, Pages, Music, Look. Style comes first because the pages, the featured sizes
and the beat all depend on it; choosing a card moves on to Photos. The strip (`drawStrip`, `drawHead`) shows every page as a block
across the length of the show and the songs under them; a click seeks. It is hidden for a style with
no pages.

On the Pages step the preview holds one page still (`arranging()`, `drawArrange` -> the engine's
`drawStill`). Clicking two photos, or dragging one onto another, calls the engine's `swapOnPage`;
"Try another layout" calls `nextLayout`, "Undo my changes" `resetPage`. The engine keeps these in the
param `pageEdits[key] = { order, si }`, where `key` is the sorted `uid`s of the photos on the page, so
an edit follows its photos and lies dormant if the grouping changes. In `build()` the usual search for
a shape still runs on the page as it would have been (it uses the random stream and `prevShape`), and
only then is the owner's order laid out, so no other page changes. Play on this step plays from the
page (`previewing`); a click on the preview returns to arranging. An engine without `drawStill` has
no Pages step.

Pages can also be moved (`movePage`: the buttons, or dragging a small page onto another). The engine keeps
the param `pageOrder`, a list of page keys; `build()` makes the pages as usual and only then puts them in
that order, so the grouping and the shapes do not change. A page the list does not know follows the page
it came after. Every page has a key now, single-photo pages too.

The show closes on black over `endFade` in the preview as well as in the export (`duration()` is
`endAt + endFade` for both), and `syncPlayer` fades the preview's music over the last 1.5 s as the export does.

### Remembering a project

With a host that gives `remember` in its manifest, `saveSoon()` (called from `updateDuration` and after a
page edit) posts `projectState()` a moment after each change: style, order, each photo's level, every
style's settings, page arrangements and page order. Photos are named by file name there, because `uid`s
change with every load. `restoreState()` applies the host's `state` once the photos are in. The host's songs in use are kept too (by the
host's id, in order) and loaded again from the manifest; a song added from a file cannot be brought back.
A project with no saved state starts with the songs the host marks `pick`. Without a host nothing is kept (no localStorage).

## 7. Music and the beat

```mermaid
stateDiagram-v2
    [*] --> NoSong
    NoSong --> Analysing: Add a song, or a host's song chosen (loadSong)
    Analysing --> HasSong: analyseSong gave tempo and beats
    Analysing --> NoSong: not readable as audio
    HasSong --> Analysing: another song (added after the others)
    HasSong --> NoSong: the last one removed
```

**Several songs.** `songs` in `app.js` is a list; they play one after another. `track()` turns the list
into the shared param `song`: `{ duration, parts: [{ ...analysis, start, length }] }` (plus the first
song's `bpm/period/beats/bar` for anything that reads those). A song that another follows is cut at
`info.end`, where its sound stops (the silence that ends most files would be a hole). `musicChanged()`
is the one place the list is applied; `tellHost()` reports the host's songs in use, in order.
Magazine's `schedule()` lays every part's beats on one line (`grid`) and steps through it; when the next
song begins inside a page, the page turns on that song's first bar line. `syncPlayer` plays the `<audio>`
of the part that covers `sim.t`. The export joins the songs (`joinPcm` in the fast path, a `concat`
filter in the fallback). The Music step's note compares `sim.endAt` with the music's length and offers
"Add another song" or "Make the show as long as the music" when the photos run past it.

`analyseSong` (`beats.js`): decode, build an onset curve, find the tempo by autocorrelation, then
track the beats with dynamic programming. It returns `{duration, end, bpm, period, beats, bar}` (`end` = where the sound stops). Checked
on four songs with known tempos (within 1 BPM, or exactly half for one fast song, which is fine for
page changes). Re-check tempo and the evenness of beat spacing on real songs if you change it.

Three switches, shared by all styles (shown for Magazine, which has pages):

| Setting | Effect |
| --- | --- |
| `beatSync` | `schedule()` puts page changes on beats: a whole number of beats per page (rounded to 2s, or 4s when long), the first change on a bar line, each page starting 0.4 s early so its photos land on the beat, photos staggered on half or quarter beats |
| `fitSong` | the page time is stretched so the show lasts as long as the song |
| `songInFile` | the export carries the song, faded out over the last 1.5 s |

In the preview the `<audio>` element is slaved to `sim.t` (`syncPlayer`): it is re-seated whenever it
drifts more than 0.3 s. Drift has no clock, so the song just plays alongside.

---

## 8. The style interface

A style is one module exporting an object, listed in `js/styles/index.js`:

```
{ id, name, blurb, defaults, controls, levels,
  create(opts), estimate(set, P), summary(set, P), cap(set, P), seed? }
```

| Member | Meaning |
| --- | --- |
| `defaults` | the style's own settings; the shared ones (`order`, `fps`, `song`, `beatSync`, `fitSong`, `songInFile`) are added from `config.js` |
| `controls` | the panel, generated: `{group}` headings; sliders `{key, label, min, max, step, fmt, notAbove?, notBelow?}`; or `type: 'color' \| 'toggle' \| 'seg' (with options) \| 'text'` |
| `levels` | labels for star levels 1, 2, 3 that the style supports |
| `create({params, getSet, finite, seed})` | returns an engine |
| `estimate`, `summary` | length in seconds, and the line under it |
| `cap` | the most seconds an export may run (a safety net; the engine's `allDone` ends it) |
| `seed` | set it when the export must match the preview (Magazine); leave it out to differ each time (Drift) |

The engine:

```mermaid
stateDiagram-v2
    [*] --> Built: create
    Built --> Built: step(dt), draw(ctx), status()
    Built --> Built: onParam(key), rebuilds only when the key needs it
    Built --> Built: rebuildOrder(), refresh(), reset()
    Built --> Finished: finite, and allDone() is true
    Finished --> [*]
```

`finite` is true for an export. The picker card's small picture is CSS: `.art-<id>` in `styles.css`.

---

## 9. Export

`renderMP4(style, params, getSet, onProgress, song)` in `render.js`. Not a screen capture: every
frame is drawn offline, so it is frame-perfect however slow the PC. There are two ways to encode and
the page picks one (`exportKind` reports which):

- **Fast** (`renderFast`): the browser's own encoders through WebCodecs (`VideoEncoder` H.264,
  `AudioEncoder` AAC), written to an MP4 by the vendored `mp4-muxer` (`vendor/mp4-muxer`, MIT). Each
  frame goes from the canvas straight to the encoder, so nothing piles up in memory and there is
  nothing to download. Used whenever `fastConfig` finds a supported H.264 setting (and AAC, when a
  song is included).
- **Fallback** (`renderSlow`): ffmpeg.wasm, as before. Used when WebCodecs cannot do the job, when
  the fast path fails before finishing, or when `params.slowExport` is set (for testing).

```mermaid
stateDiagram-v2
    [*] --> Choosing: Export pressed
    Choosing --> Drawing: WebCodecs can encode it (fast)
    Choosing --> LoadingEngine: it cannot, or slowExport (fallback)
    Drawing --> Drawing: draw a frame, hand it to the encoder, step 1/fps
    Drawing --> Cancelled: Cancel
    Drawing --> Finishing: allDone(), or the cap reached
    Drawing --> LoadingEngine: the encoder failed, start again with ffmpeg
    Finishing --> Reading: encoders flushed, song cut to length and faded, MP4 closed
    LoadingEngine --> SlowDrawing: ffmpeg core ready (first time downloads about 30 MB)
    LoadingEngine --> Failed: both CDNs unreachable
    SlowDrawing --> SlowDrawing: draw, save as a JPEG into ffmpeg's memory, step 1/fps
    SlowDrawing --> Cancelled: Cancel
    SlowDrawing --> Encoding: allDone(), or the cap reached
    Encoding --> Reading: H.264 (crf 18, yuv420p, faststart), plus AAC when a song is included
    Encoding --> Failed: ffmpeg error or out of memory
    Reading --> Saving: opened by a host with a save address
    Reading --> Downloading: stand-alone
    Saving --> Done: the host answered with a name and path
    Saving --> Downloading: the host refused, download instead
    Downloading --> Done
    Done --> [*]
    Cancelled --> [*]
    Failed --> [*]
```

- A snapshot of the settings (`{...P}`) and a fresh engine with `finite: true` are used, so the
  preview is untouched.
- Fast path details: 12 Mbit/s variable bitrate, a keyframe every 2 seconds, the encoder's queue is
  kept short (it waits when more than 6 frames are queued), and the page yields through a
  `MessageChannel` every few frames so the progress bar and Cancel stay alive without the 4 ms
  `setTimeout` floor. The song is decoded, cut to the video's length and faded over the last 1.5 s.
- Measured on the owner's PC with 187 photos: a 4:43 montage took 994 s with ffmpeg.wasm; the fast
  path made a 6:20 one in 104 s (about 14 times faster per frame). The output was checked by
  decoding it start to finish with desktop ffmpeg.
- The fallback uses the single-threaded ffmpeg core on purpose: no `SharedArrayBuffer`, so no
  special headers, so it works on plain static hosting. The small shim and worker are vendored
  (`vendor/ffmpeg`) because a worker cannot be loaded from another origin; the core itself comes
  from jsDelivr, then unpkg (`CORE_BASES`). In the fallback all frames sit in memory until encoded,
  so a very long show can hit the WebAssembly memory ceiling.

---

## 10. Host mode

`js/host.js`. With `?host=<url>` in the address, Photodrift fetches that URL as a JSON manifest and
loads what it lists. Without it, the file does nothing.

```mermaid
stateDiagram-v2
    [*] --> Alone: no host in the address
    [*] --> Asking: host in the address (readHost)
    Asking --> HostError: not same-origin, or the host answered with an error
    Asking --> Fetching: manifest read
    Fetching --> Ready: photos loaded (six at a time), the picked song analysed
    Ready --> Ready: another of the host's songs chosen
    Ready --> Saved: export posted to the host's save address
    Saved --> Ready: export again
```

```
{ host: "UpdateHub", name: "Summer Trip", title: "Summer Trip",
  photos: [{ url, name, time }],     time in ms, used when a photo has no EXIF date
  songs:  [{ url, name, ext, pick, id, group }], pick = load this one straight away; group = a heading
  choose: { url, body }, optional: on choosing a listed song, { ...body, song: id } is POSTed here
  skipped: 3,                         photos left out because a browser cannot draw them
  save:   { url, label } }            the MP4 is POSTed here as video/mp4; answers { name, path }
```

- **Same origin only.** The host URL and every URL in the manifest are checked; anything else
  throws. Photodrift never fetches from or posts to another site because an address said so. On
  GitHub Pages there is no such host, so the public page is unaffected.
- What changes on screen: a box naming the host and the photo count, the Magazine title pre-filled
  from `title` (only when empty), a "Use a song from this video…" list, and the export button
  reading "Export and save to the trip folder" (from `save.label`).
- After a successful save there is no automatic download; a "Download a copy" link remains.
- The host is generic. UpdateHub's side is `montage_manifest`, `montage_photo_path` and
  `montage_save` in its `updatehub.py`.

---

## 11. Deployment

Pushing to `main` deploys to GitHub Pages (`.github/workflows/deploy.yml`). So **a push publishes**:
commit and push only when the owner asks. Locally, serve the folder over http (`npx serve .`); it
does not run from `file://`.

To check a change: open `?style=magazine` and use `window.photodrift` from the console (`sim`,
`params`, `images`, `startStyle`, `setPlaying`, `redraw`, `setOrder`, `setSong`) to freeze a moment.

---

## 12. Known sharp edges

1. **In the fallback export, Cancel is only noticed between frames.** During ffmpeg's encode the
   button does nothing until ffmpeg returns. (The fast export checks every frame.)
2. **Loading is slower than it was** (about 28 s for 187 photos, was 14 s), the price of shrinking
   each photo once so memory stays low. The work is on the main thread; a worker with
   `OffscreenCanvas` would be the next step.
3. **The fast export's bitrate is fixed** (12 Mbit/s), not quality-based like the fallback's crf 18.
4. **Object URLs are never revoked** (exported videos, songs). A long session with many exports
   holds them all.
5. **Magazine's Shuffle is the same shuffle every time**, because its seed is fixed.
6. **Changing the order does not restart the show** (`setOrder` rebuilds without `reset`), so the
   preview continues from the same second with different pages.
7. **When the show is longer than the song**, the preview's audio is held at the song's end and
   re-seated every frame.
8. **Magazine's `measure` is remembered** for the same photos, order, levels, song and layout
   settings, so `estimate` and `summary` no longer rebuild the engine on every change. A new setting
   that changes the layout must be added to `LAYOUT_KEYS` or the length shown will go stale.
9. **Drift's film grain is not seeded**, so two exports differ in grain even with the same photos.
10. `photodrift-index.html` in the repository root is an old single-file version, still tracked and
    still deployed. It is the owner's to remove.
