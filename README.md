# Photodrift

Turn a folder of photos into a slideshow video and export it as a clean MP4. There are two styles, chosen at the top of the panel:

- **Drift**: a slow, parallax drifting backdrop, the kind of ambient, layered motion you'd want behind end credits or on an idle screen. Photos float down the frame at different sizes and speeds.
- **Magazine**: pages of photo collages on pale paper, modelled on the Magazine theme in Apple Photos' slideshows. Each page holds 1 to 6 photos; on a page change the old page fades away and the new photos land one at a time in reading order.

**Everything runs in your browser.** Your photos are never uploaded anywhere — there is no server, no account, and no storage. The MP4 is encoded locally, by the browser itself.

## Features

- Live, WYSIWYG preview — the canvas you tune is the exact frame that gets exported
- Magazine: photos per page, time per page, a title on the first page, paper colour, margins and gaps. **Layouts** is either *Original* (the theme's fixed boxes, which crop photos to fit) or *Fit photos* (the same page shapes, with each box sized from its photo so much less is cropped). Beyond the original: slide and rise page changes, an optional slow zoom inside each photo, and a **Layout variation** slider to re-roll the pages
- **Look through the photos**: click any thumbnail to see it large, step through with the arrow keys, and choose how much to feature each one (keys 0 to 3; F jumps to the next featured photo).
- **Whole pages only for photos I chose** (Magazine, on by default): a photo gets a page to itself only when you set it to *the whole page*. A photo that would otherwise be left alone joins the page before or after it.
- **Emphasis per photo**: click a photo's ★ to step through *biggest spot on its page*, *half the page* and *the whole page* (Magazine); in Drift a starred photo stays on top, large and slow
- **Order**: photos are grouped twice: into *moments* by when they were taken, and inside each moment into sets that look alike (same colours in the same places, same palette, same brightness and amount of detail). Magazine keeps a look-alike set on one page and gives each moment its own pages. *By time* shows the moments in the order they happened; *Moments mixed* keeps the groups but shuffles the moments; *Shuffle* mixes everything; *My order* is whatever you drag. The date comes from the camera's EXIF data where the file has it, else the file's date. The look comparison is about colour and composition, not what is in the picture: it does not recognise people or objects
- **Crops around people**: each photo is looked at in your browser for the people in it. A crop is placed around them and never cuts into a head; when a box's shape would cut people out, the box takes a shape that keeps them and the page's paper shows beside it. *Never crop into people* (Magazine, on by default) turns it off.
- **Five steps**: Style, Photos, Pages, Music, Look across the top, the style chosen first; the preview, a strip of every page with the songs under it, and Export stay in view.
- **Arrange a page** (Magazine, Pages step): the preview holds one page still. Click a photo and then another, or drag one onto another, and they swap places. *Try another layout* keeps the photos and changes the arrangement; *Undo my changes* puts the page back. *Move page earlier / later*, or dragging a small page onto another, changes the order of the pages.
- **More than one song**: songs play one after another. The Music step says when the photos run past the music and offers to add another song or to make the show as long as the music.
- **Music**: add a song and it plays with the preview and is put in the MP4 (faded out at the end). The beat is detected in the browser; Magazine can change pages on the beat, with photos landing on half beats, and can stretch the show to the length of the song
- Tunable drift: count on screen, average time on screen, parallax depth, size range, spread, corner radius, shadow, edge fade, tilt, background, vignette
- Drag-to-reorder thumbnails, with four orders: **By time**, **Moments mixed**, **Shuffle**, **My order**
- One-click **MP4 export**, rendered frame-by-frame (no real-time screen recording, no dropped frames)
- Presentation mode for a clean full-frame view

## Run locally

It's plain static files — any static server works:

```bash
# pick one
npx serve .
python3 -m http.server 8080
```

Then open the printed URL. (Opening `index.html` via `file://` won't work because ES modules need `http`.)

## Deploy (auto)

This repo ships a GitHub Actions workflow that publishes the site on every push to `main`.

1. Push the repo to GitHub.
2. In **Settings → Pages**, set **Source: GitHub Actions**.
3. Push to `main` — the site builds and deploys automatically. The live URL appears in the Actions run summary.

No build step, no secrets, no server.

## How the MP4 export works

The app draws every frame to an offscreen 1920×1080 canvas and encodes H.264. Because it's offline (not a real-time capture), the result is frame-perfect.

In a browser with WebCodecs (Chrome, Edge and other recent browsers) the frames go straight to the browser's own video encoder and are written to an MP4 by [mp4-muxer](https://github.com/Vanilagy/mp4-muxer). That is fast: a six-minute montage takes about two minutes. Where WebCodecs can't do it, the app falls back to [ffmpeg.wasm](https://ffmpegwasm.netlify.app/) (the single-threaded core, which needs no special headers, so it works on GitHub Pages), which is roughly ten times slower.

### Tips & limits

- Only when the ffmpeg.wasm fallback is used: the first export downloads the ~30 MB engine (cached afterward), and frames are held in memory during encoding, so very long videos can hit WebAssembly's memory ceiling.
- Photos are shrunk to screen size as they load, so a few hundred photos stay well within memory.

## Opened by another app

Another app on the same site can open Photodrift with `?host=<url>`. That URL returns a small JSON
manifest of photos and songs to load and an address to send the finished MP4 to, so nothing has to be
picked or downloaded by hand. Only same-origin addresses are accepted, and without `?host` nothing
changes. The format is described at the top of `js/host.js`.

## Project layout

How every part works, with state diagrams: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

```
index.html              # shell + loads ffmpeg.wasm (UMD) from CDN
css/styles.css          # styling
js/config.js            # dimensions, shared settings, placeholders
js/draw.js              # drawing helpers shared by the styles
js/photoinfo.js         # date taken (EXIF), colour fingerprint, grouping into moments
js/beats.js             # tempo and beat detection for an added song
js/styles/index.js      # the list of styles
js/styles/drift.js      # Drift: particle simulation + drawing, its settings and controls
js/styles/magazine.js   # Magazine: page layouts, page changes, its settings and controls
js/render.js            # MP4 export: WebCodecs, with an ffmpeg.wasm fallback
js/app.js               # style picker, preview loop, controls, thumbnails, export wiring
.github/workflows/      # GitHub Pages auto-deploy
```

## License

MIT — see [LICENSE](./LICENSE). ffmpeg.wasm and the FFmpeg core are distributed under their own licenses.
