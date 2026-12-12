import { SHARED_DEFAULTS, SHARED_CONTROLS, placeholderSet, LOGW, LOGH } from './config.js';
import { STYLES, styleById } from './styles/index.js';
import { renderMP4, cancelRender } from './render.js';
import { readHost, photoLoaders, saveToHost, tellHostSong, prepareHostSong, rememberOnHost } from './host.js';
import { exifTime, colourSignature, groupPhotos } from './photoinfo.js';
import { mulberry32, shuffled } from './draw.js';
import { analyseSong } from './beats.js';
import { findFocus, focusAvailable, focusPan } from './focus.js';

const $ = id => document.getElementById(id);

let images = [];                 // user photos in the order they were loaded or dragged into:
                                 // {src,w,h,imgEl,time,sig,level,featured,moment}
let playSet = [];                // the same photos in the order they will be shown
let orderMode = 'time';          // 'time' | 'moments' | 'shuffle' | 'manual'
let mixSeed = 1;                 // re-rolled each time "Moments mixed" is chosen
const placeholders = placeholderSet();
const getSet = () => (images.length ? playSet : placeholders);

// Work out the showing order. Photos are grouped into "moments" (taken close
// together in time) and, inside a moment, "scenes" (photos that look alike); the
// Magazine style keeps a scene on one page and a moment on its own pages.
//   time    = moments in the order they happened
//   moments = each moment kept together, the moments themselves shuffled
//   shuffle = everything shuffled (the style does the shuffling)
//   manual  = exactly the order of the thumbnails
function arrange(){
  const sorted = groupPhotos(images);                    // also numbers the moments and scenes
  if (orderMode === 'manual' || orderMode === 'shuffle'){
    for (const im of images) im.moment = im.scene = null;  // neighbours are no longer related
    playSet = images.slice();
  } else if (orderMode === 'moments'){
    const groups = [];
    for (const im of sorted) (groups[im.moment] = groups[im.moment] || []).push(im);
    playSet = shuffled(groups, mulberry32(mixSeed)).flat();
  } else playSet = sorted;
  setShared('order', orderMode === 'shuffle' ? 'shuffle' : 'ordered');
  const moments = new Set(sorted.map(im => im.moment)).size;
  const sizes = {}; for (const im of sorted) sizes[im.scene] = (sizes[im.scene] || 0) + 1;
  const alike = Object.values(sizes).filter(n => n > 1).length;
  $('orderNote').textContent = !images.length ? '' :
    orderMode === 'manual' ? 'Drag the photos into the order you want.' :
    orderMode === 'shuffle' ? 'Every photo in a random place.' :
    `Grouped by when the photos were taken (${moments} moment${moments !== 1 ? 's' : ''}) and by look (${alike} set${alike !== 1 ? 's' : ''} of look-alikes)` + (orderMode === 'moments' ? '. Moments shown in a random order.' : ', shown in order.');
}

// Each style keeps its own settings, so switching back and forth loses nothing.
// The shared ones (order, frame rate) are written to all of them.
const paramsOf = {};
for (const s of STYLES) paramsOf[s.id] = { ...s.defaults, ...SHARED_DEFAULTS };
function setShared(key, value){ for (const s of STYLES) paramsOf[s.id][key] = value; }

let style = STYLES[0];
let P = paramsOf[style.id];
let sim = null;                  // the style's engine driving the preview

const canvas = $('stage');
const ctx = canvas.getContext('2d');

let playing = true;
let lastT = 0;
let rendering = false;

function startStyle(id){
  style = styleById(id);
  P = paramsOf[style.id];
  sim = style.create({ params: P, getSet, finite: false, seed: style.seed || (Math.random()*1e6)|0 });
  buildStylePicker();
  buildControls();
  updateDuration();
  renderThumbs();
  sim.draw(ctx);
  $('liveStatus').innerHTML = sim.status();
  previewing = false; pageNow = 0; pick = hover = -1;
  $('app').classList.toggle('arranging', arranging());
  pagesUi(true); setPlayIcon();
  syncPlayer(true); redraw();
}

/* ---------------- preview loop ---------------- */
function loop(t){
  if (!lastT) lastT = t;
  let dt = (t - lastT)/1000; lastT = t;
  if (dt > 0.1) dt = 0.1;
  if (playing && !rendering && !arranging()){
    sim.step(dt);
    sim.draw(ctx);
    $('liveStatus').innerHTML = sim.status();
    syncPlayer(false);
  }
  drawHead();
  requestAnimationFrame(loop);
}

/* ---------------- style picker ---------------- */
function buildStylePicker(){
  const host = $('styles');
  host.innerHTML = '';
  for (const s of STYLES){
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'style-card' + (s === style ? ' active' : '');
    b.setAttribute('aria-pressed', s === style);
    b.innerHTML = `<span class="style-art art-${s.id}"><i></i><i></i><i></i><i></i></span>` +
      `<span class="style-name">${s.name}</span><span class="style-blurb">${s.blurb}</span>`;
    // choosing a style is the first step: it then moves on to the photos
    b.addEventListener('click', () => { if (rendering) return; if (s !== style) startStyle(s.id); if (tab === 'style') setTab('photos'); });
    host.appendChild(b);
  }
}

/* ---------------- controls ---------------- */
function buildControls(){
  const host = $('controls');
  host.innerHTML = '';
  for (const c of [...style.controls, ...SHARED_CONTROLS]){
    if (c.group){
      const h = document.createElement('div'); h.className = 'group';
      h.innerHTML = `<h2>${c.group}</h2>`;
      host.appendChild(h);
      continue;
    }
    const set = v => { if (c.key in SHARED_DEFAULTS) setShared(c.key, v); else P[c.key] = v; };
    if (c.type === 'color'){
      const row = document.createElement('label'); row.className = 'switch';
      row.innerHTML = `<span>${c.label}</span><input type="color" value="${P[c.key]}">`;
      row.querySelector('input').addEventListener('input', e => { set(e.target.value); onParamChange(c.key); });
      host.appendChild(row);
    } else if (c.type === 'toggle'){
      const row = document.createElement('div'); row.className = 'switch';
      row.innerHTML = `<span>${c.label}</span><button type="button" class="toggle${P[c.key]?' on':''}" role="switch" aria-checked="${!!P[c.key]}" aria-label="${c.label}"></button>`;
      const t = row.querySelector('.toggle');
      t.addEventListener('click', () => { set(!P[c.key]); t.classList.toggle('on', P[c.key]); t.setAttribute('aria-checked', P[c.key]); onParamChange(c.key); });
      host.appendChild(row);
    } else if (c.type === 'seg'){
      const row = document.createElement('div'); row.className = 'switch';
      row.innerHTML = `<span>${c.label}</span><div class="seg">` +
        c.options.map(([v, text]) => `<button type="button" data-v="${v}" class="${P[c.key] === v ? 'active' : ''}">${text}</button>`).join('') + '</div>';
      row.querySelector('.seg').addEventListener('click', e => {
        const btn = e.target.closest('button'); if (!btn) return;
        set(btn.dataset.v);
        [...e.currentTarget.children].forEach(b => b.classList.toggle('active', b === btn));
        onParamChange(c.key);
      });
      host.appendChild(row);
    } else if (c.type === 'text'){
      const wrap = document.createElement('div'); wrap.className = 'ctrl';
      wrap.innerHTML = `<label>${c.label}</label><input type="text" class="textin" placeholder="${c.placeholder || ''}">`;
      const input = wrap.querySelector('input');
      input.value = P[c.key];
      input.addEventListener('input', () => { set(input.value); onParamChange(c.key); });
      host.appendChild(wrap);
    } else {
      const wrap = document.createElement('div'); wrap.className = 'ctrl';
      wrap.innerHTML =
        `<label>${c.label} <span class="val">${c.fmt(P[c.key])}</span></label>
         <input type="range" min="${c.min}" max="${c.max}" step="${c.step}" value="${P[c.key]}" aria-label="${c.label}">`;
      const input = wrap.querySelector('input');
      const out = wrap.querySelector('.val');
      input.dataset.key = c.key;
      input.addEventListener('input', () => {
        set(parseFloat(input.value));
        // a min / max pair cannot cross: push the other one along
        if (c.notAbove && P[c.key] > P[c.notAbove]){ P[c.notAbove] = P[c.key]; syncSlider(c.notAbove); }
        if (c.notBelow && P[c.key] < P[c.notBelow]){ P[c.notBelow] = P[c.key]; syncSlider(c.notBelow); }
        out.textContent = c.fmt(P[c.key]);
        onParamChange(c.key);
      });
      host.appendChild(wrap);
    }
  }
}

function syncSlider(key){
  const el = document.querySelector(`input[data-key="${key}"]`);
  if (!el) return;
  el.value = P[key];
  const def = style.controls.find(c => c.key === key);
  const out = el.closest('.ctrl').querySelector('.val');
  if (def && out) out.textContent = def.fmt(P[key]);
}

// The engine decides what a changed setting needs (most are simply read at draw time).
function onParamChange(key){
  sim.onParam(key);
  updateDuration();
  redraw();
}

/* ---------------- duration estimate ---------------- */
function updateDuration(){
  const set = getSet();
  const secs = style.estimate(set, P);
  $('durBig').textContent = fmtTime(secs);
  $('durSub').textContent = style.summary(set, P);
  $('imgCount').textContent = set.length;
  // what follows the pages: the strip, the songs' page ranges and the Pages step
  drawStrip(); musicUi(); pagesUi(true);
  saveSoon();
}

/* ---------------- file loading ---------------- */
// Photos are kept at the size the video can show, not the size the camera took, and as small JPEGs
// that the browser decodes when a page needs them. A 12-megapixel photo is 48 MB once decoded; the
// 1920x1080 frame never needs more than MAX_EDGE of it (a full-page photo with the most zoom). So a
// few hundred photos fit in memory, and every frame draws faster.
const MAX_EDGE = 2560, THUMB_EDGE = 220, LOADERS = Math.max(2, Math.min(8, navigator.hardwareConcurrency || 4));
// decode() does the decoding off the main thread, so several photos really do load at once
const picture = async url => { const img = new Image(); img.src = url; await img.decode(); return img; };
const toBlob = (canvas, q) => new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
async function readPhoto(f){
  if (typeof f === 'function'){ try { f = await f(); } catch (e) { return null; } }   // a photo still to be fetched (host.js)
  // when it was taken: the camera's own date if the file carries one, else the file's date
  let time = f.lastModified || 0;
  try { time = exifTime(await f.slice(0, 262144).arrayBuffer()) ?? time; } catch (e) { /* keep the file date */ }
  const fullUrl = URL.createObjectURL(f);
  try {
    const full = await picture(fullUrl);
    const sig = colourSignature(full);                       // from the whole photo, as the look measure was tuned
    const fw = full.naturalWidth, fh = full.naturalHeight;
    const k = Math.min(1, MAX_EDGE / Math.max(fw, fh));
    const c = document.createElement('canvas');
    c.width = Math.round(fw * k); c.height = Math.round(fh * k);
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(full, 0, 0, c.width, c.height);
    const w = c.width, h = c.height;
    const blob = await toBlob(c, 0.92);
    const t = THUMB_EDGE / Math.min(w, h), tc = document.createElement('canvas');
    tc.width = Math.round(w * t); tc.height = Math.round(h * t);
    tc.getContext('2d').drawImage(c, 0, 0, tc.width, tc.height);
    const src = tc.toDataURL('image/jpeg', 0.8);
    c.width = tc.width = 0;                                  // let go of the pixels now
    const url = URL.createObjectURL(blob);
    return { src, url, w, h, imgEl: await picture(url), time, sig, level: 0, uid: ++uidSeq, name: f.name || '' };
  } catch (e) { return null; }                               // not a picture this browser can draw
  finally { URL.revokeObjectURL(fullUrl); }
}
let loadRun = 0, uidSeq = 0;                     // uid: how a page remembers which photos an arrangement was for
async function loadFiles(fileList){
  const files = [...fileList].filter(f => typeof f === 'function' || f.type.startsWith('image/'));
  if (!files.length) return;
  const run = ++loadRun, label = $('drop').querySelector('strong');
  const loaded = new Array(files.length);
  let next = 0, done = 0;
  const say = () => { label.textContent = `Loading photos… ${done} of ${files.length}`; };
  say();
  await Promise.all(Array.from({ length: Math.min(LOADERS, files.length) }, async () => {
    while (next < files.length && run === loadRun){
      const i = next++;
      loaded[i] = await readPhoto(files[i]);
      done++; say();
    }
  }));
  if (run !== loadRun) return;                               // other photos were chosen meanwhile
  applyImages(loaded.filter(Boolean));
}

function applyImages(loaded){
  for (const old of images) if (old.url && !loaded.includes(old)) URL.revokeObjectURL(old.url);   // give the memory back
  images = loaded;
  arrange();
  sim.rebuildOrder();
  sim.reset();
  renderThumbs();
  updateDuration();
  const d = $('drop');
  d.querySelector('strong').textContent = `${images.length} photo${images.length!==1?'s':''} loaded ✓`;
  d.querySelector('span').textContent = 'click to replace';
  analyseFocus();
}

// Look at each photo for the people in it (js/focus.js), in the background, so that crops are placed
// around them and never cut into them. A photo's answer is `focus`: undefined = not looked at yet,
// null = could not be. The pages are laid out again once, when every photo has been looked at.
let focusRun = 0;
async function analyseFocus(){
  const run = ++focusRun, note = $('focusNote');
  if (!images.some(im => im.focus === undefined)) return;
  if (!(await focusAvailable())){ note.hidden = true; return; }
  let done = 0;
  for (const im of images){
    if (run !== focusRun) return;                           // other photos were loaded meanwhile
    if (im.focus !== undefined) continue;                   // already known (restored with the project)
    while (rendering) await new Promise(r => setTimeout(r, 500));
    try { const f = await findFocus(im.imgEl), round = b => b && b.map(v => +v.toFixed(3)); im.focus = { keep: round(f.keep), must: round(f.must) }; }
    catch (err){ console.error(err); im.focus = null; }
    done++;
    note.hidden = false;
    note.textContent = `Finding the people in each photo, so no crop cuts into them… ${done} looked at`;
    await new Promise(r => setTimeout(r, 0));               // let the page breathe
  }
  if (run !== focusRun) return;
  const withPeople = images.filter(im => im.focus && im.focus.keep).length;
  note.hidden = false;
  note.textContent = `Crops are placed around the people in ${withPeople} of ${images.length} photos.`;
  if (done){ sim.refresh(); updateDuration(); redraw(); }
}

/* ---------------- thumbnails + drag reorder ---------------- */
let dragIdx = null;
const LEVEL_MARK = ['★', '★', '½', '▣'];
// Set how much a photo is featured (0 = plain) and let the show, the length and the thumbnails catch up.
function setLevel(im, level){
  im.level = level;
  im.featured = level > 0;
  sim.refresh();
  updateDuration();
  renderThumbs();
  redraw();
  if (!$('viewer').hidden) drawViewer();
}

// ---------- the viewer: go through the photos large and choose which to feature ----------
// Thumbnails are too small to judge a photo by. The viewer shows one photo at screen size, in the order
// the thumbnails are in. Keys: left/right to move, 0 for plain, 1..n for a level, S to step through the
// levels, F to jump to the next featured photo, Esc to close.
let viewAt = 0;
const viewList = () => orderMode === 'shuffle' ? images : playSet;
function openViewer(i){
  if (!viewList().length) return;
  viewAt = Math.max(0, Math.min(viewList().length - 1, i));
  $('viewer').hidden = false;
  drawViewer();
  $('viewer').focus();
}
function closeViewer(){
  $('viewer').hidden = true;
  const t = document.querySelector(`.thumb[data-i="${viewAt}"]`);
  if (t) t.scrollIntoView({ block: 'nearest' });
}
function drawViewer(){
  const list = viewList(), im = list[viewAt], levels = style.levels;
  if (!im) return closeViewer();
  const lv = Math.min(im.level || 0, levels.length);
  $('viewerImg').src = im.url || im.src;
  const featured = list.filter(x => x.level > 0).length;
  $('viewerCount').textContent = `${viewAt + 1} of ${list.length}` + (featured ? ` · ${featured} featured` : '');
  $('viewerLevels').innerHTML = ['Plain', ...levels.map(l => l.replace(/^\S+ /, ''))].map((name, k) =>
    `<button data-lv="${k}" class="${k === lv ? 'active' : ''}" title="Key ${k}">${k ? LEVEL_MARK[k] + ' ' : ''}${name[0].toUpperCase() + name.slice(1)}</button>`).join('');
  $('viewer').classList.toggle('featured', lv > 0);
  // have the neighbours decoded before they are asked for
  [list[viewAt + 1], list[viewAt - 1]].forEach(n => { if (n && n.url) new Image().src = n.url; });
}
function stepViewer(d){ const n = viewList().length; viewAt = (viewAt + d + n) % n; drawViewer(); }
function nextFeatured(){
  const list = viewList();
  for (let k = 1; k <= list.length; k++){ const j = (viewAt + k) % list.length; if (list[j].level > 0){ viewAt = j; return drawViewer(); } }
}
$('viewerPrev').addEventListener('click', () => stepViewer(-1));
$('viewerNext').addEventListener('click', () => stepViewer(1));
$('viewerClose').addEventListener('click', closeViewer);
$('viewerFeatured').addEventListener('click', nextFeatured);
$('viewerLevels').addEventListener('click', e => { const b = e.target.closest('[data-lv]'); if (b) setLevel(viewList()[viewAt], +b.dataset.lv); });
$('viewer').addEventListener('click', e => { if (e.target === $('viewer') || e.target === $('viewerStage')) closeViewer(); });
$('viewAll').addEventListener('click', () => openViewer(0));
document.addEventListener('keydown', e => {
  if ($('viewer').hidden) return;
  const im = viewList()[viewAt], n = style.levels.length;
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowRight') stepViewer(1);
  else if (e.key === 'ArrowLeft') stepViewer(-1);
  else if (/^[0-9]$/.test(e.key) && +e.key <= n) setLevel(im, +e.key);
  else if (e.key === 's' || e.key === 'S') setLevel(im, (Math.min(im.level || 0, n) + 1) % (n + 1));
  else if (e.key === 'f' || e.key === 'F') nextFeatured();
  else return;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);

function renderThumbs(){
  $('thumbsWrap').hidden = images.length === 0;
  const host = $('thumbs');
  host.innerHTML = '';
  const levels = style.levels;                           // what this style offers, e.g. biggest / half / full
  $('levelNote').textContent = levels.length > 1
    ? 'Click a photo to see it large and choose there. Or click its ★ to step through: ' + levels.map(l => l.replace(/^\S+ /, '')).join(', then ') + ', then off.'
    : 'Click a photo to see it large. Click its ★ to feature it: ' + levels[0].replace(/^\S+ /, '') + '.';
  // shown in playing order, except when shuffled (then there is no fixed order to show)
  const shown = orderMode === 'shuffle' ? images : playSet;
  shown.forEach((im, i) => {
    const lv = Math.min(im.level || 0, levels.length);
    const t = document.createElement('div');
    t.className = 'thumb' + (lv ? ' featured' : ''); t.draggable = true; t.dataset.i = i;
    t.innerHTML = `<img src="${im.src}" alt=""><span class="num">${i+1}</span>` +
      `<button class="star${lv ? ' on' : ''}" title="${lv ? levels[lv-1] : 'Feature this photo'}" aria-label="Photo ${i+1}: ${lv ? levels[lv-1] : 'not featured'}">${LEVEL_MARK[lv]}</button>`;
    t.querySelector('.star').addEventListener('click', e => {
      e.stopPropagation();
      setLevel(im, ((Math.min(im.level || 0, levels.length)) + 1) % (levels.length + 1));
    });
    t.addEventListener('click', () => openViewer(i));       // a plain click opens the photo large
    t.addEventListener('dragstart', e => {
      if (e.target.classList.contains('star')){ e.preventDefault(); return; } // let the star be clicked
      dragIdx = i; t.classList.add('dragging');
    });
    t.addEventListener('dragend',   () => { dragIdx = null; t.classList.remove('dragging'); document.querySelectorAll('.thumb.over').forEach(e=>e.classList.remove('over')); });
    t.addEventListener('dragover', e => { e.preventDefault(); t.classList.add('over'); });
    t.addEventListener('dragleave', () => t.classList.remove('over'));
    t.addEventListener('drop', e => {
      e.preventDefault();
      const to = i;
      if (dragIdx === null || dragIdx === to) return;
      // dragging makes the order yours: start from what is shown and switch to "My order"
      images = shown.slice();
      const [moved] = images.splice(dragIdx, 1);
      images.splice(to, 0, moved);
      setOrder('manual');
    });
    host.appendChild(t);
  });
}

/* ---------------- order ---------------- */
function setOrder(mode){
  if (mode === 'moments') mixSeed = (Math.random() * 1e6) | 0;      // each click deals the moments again
  orderMode = mode;
  [...$('orderSeg').children].forEach(b => b.classList.toggle('active', b.dataset.order === mode));
  arrange();
  sim.rebuildOrder();
  renderThumbs();
  updateDuration();
  redraw();
}
$('orderSeg').addEventListener('click', e => {
  const btn = e.target.closest('button'); if (btn) setOrder(btn.dataset.order);
});

/* ---------------- music ---------------- */
// Songs play one after another. Each is kept as bytes (for the export) and as an <audio> element (for
// the preview). Together they go to every style's settings as `song`: the whole length, plus `parts`
// with each song's beats and the time it starts at.
let songs = [];                  // { name, bytes, ext, info, player, hostId }
let loose = 0;                   // which song is playing when the style has no clock (Drift)
const SONG_COLOURS = ['var(--song1)', 'var(--song2)', 'var(--song3)', 'var(--song4)'];
const safe = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtTime = secs => { const whole = Math.round(secs), mm = Math.floor(whole/60), ss = whole % 60; return mm > 0 ? `${mm}:${String(ss).padStart(2,'0')}` : `${ss}s`; };
function track(){
  if (!songs.length) return null;
  let start = 0;
  const parts = songs.map((s, i) => {
    // a song that another follows stops where its sound stops, not at the silence that ends the file
    const length = i + 1 < songs.length ? (s.info.end || s.info.duration) : s.info.duration;
    const part = { ...s.info, start, length };
    start += length;
    return part;
  });
  const first = songs[0].info;
  return { duration: start, bpm: first.bpm, period: first.period, beats: first.beats, bar: first.bar, parts };
}
// the list of songs changed: every style gets the new music and the page follows
function musicChanged(){
  for (const s of songs) s.player.pause();
  setShared('song', track());
  loose = 0;
  if (sim){ sim.onParam('song'); if (!arranging()) sim.reset(); updateDuration(); syncPlayer(true); redraw(); }
}
// tell a host which of its songs are in use, in order, so its own pages agree with this one
function tellHost(){
  if (host && host.choose) tellHostSong(host.choose, songs.map(s => s.hostId).filter(Boolean)).catch(err => console.error(err));
}
// which pages a song plays over, for its row in the list
function songUse(i){
  if (!sim.starts || typeof sim.pageAt !== 'function') return '';
  const p = P.song.parts[i], end = sim.endAt;
  if (p.start >= end) return 'Not reached: the photos end before it starts';
  const a = sim.pageAt(p.start + 0.5) + 1, b = sim.pageAt(Math.min(end, p.start + p.length) - 0.01) + 1;
  const used = Math.min(end - p.start, p.length);
  return (a === b ? `Page ${a}` : `Pages ${a} to ${b}`) + (used < p.length - 2 ? ` · ${fmtTime(used)} of it used` : '');
}
function musicUi(){
  const paged = !!sim.starts;
  $('songList').innerHTML = songs.map((s, i) =>
    `<div class="song"><span class="n" style="background:${SONG_COLOURS[i % 4]}">${i + 1}</span>` +
    `<div class="text"><b>${safe(s.name)}</b><span>${fmtTime(s.info.duration)} · ${Math.round(s.info.bpm)} beats a minute</span><span>${songUse(i)}</span></div>` +
    `<div class="acts">${i ? `<button type="button" class="btn small" data-up="${i}" title="Play this song before the one above it">Move up</button>` : ''}` +
    `<button type="button" class="btn small" data-remove="${i}" aria-label="Remove ${safe(s.name)}">Remove</button></div></div>`).join('');
  const more = songs.length ? 'another song' : 'a song';
  $('songBtn').textContent = `+ Add ${more} from a file`;
  const sel = $('hostSongs');
  if (sel.options.length) sel.options[0].textContent = `+ Add ${more}: ${(sel.dataset.group || '').toLowerCase()}…`;
  $('songOptions').hidden = !songs.length;
  $('syncRows').hidden = !paged;
  const note = $('coverNote');
  note.className = 'callout';
  if (!songs.length) note.textContent = 'Songs play one after another with the preview, and pages can change on the beat.';
  else if (!paged) note.textContent = songs.length > 1 ? 'The songs play one after another alongside the photos.' : 'The song plays alongside the photos.';
  else {
    const show = sim.endAt, music = P.song.duration, last = P.song.parts[songs.length - 1];
    if (show - music > 1.5){
      note.className = 'callout warn';
      note.innerHTML = `<span><b>The photos run ${fmtTime(show - music)} past the music.</b> The last pages would play in silence.</span>` +
        `<span class="btnrow"><button type="button" class="btn" data-do="add">Add another song</button><button type="button" class="btn" data-do="fit">Make the show as long as the music</button></span>`;
    } else {
      note.className = 'callout ok';
      note.innerHTML = `<span><b>The music covers every page.</b>${music - show > 2 && show > last.start ? ` ${songs.length > 1 ? 'The last song' : 'The song'} fades out with the last page, ${fmtTime(show - last.start)} in.` : ''}</span>`;
    }
  }
}
$('songBtn').addEventListener('click', () => $('songInput').click());
// Take a song's bytes (a picked file, or one handed over by a host), find the beat and add it after the others.
async function loadSong(name, blob, ext, hostId){
  const btn = $('songBtn');
  btn.disabled = true; btn.textContent = 'Finding the beat…';
  try {
    const buf = await blob.arrayBuffer();
    const info = await analyseSong(buf.slice(0));          // decoding takes the buffer, so give it a copy
    const player = new Audio();
    player.preload = 'auto';
    player.src = URL.createObjectURL(blob);
    // a style with no clock just plays the songs round and round
    player.addEventListener('ended', () => {
      if (typeof sim.t === 'number' || !songs.length) return;
      loose = (loose + 1) % songs.length;
      songs[loose].player.currentTime = 0;
      syncPlayer(false);
    });
    songs.push({ name, bytes: new Uint8Array(buf), ext, info, player, hostId: hostId || '' });
    btn.disabled = false;
    musicChanged();
    return true;
  } catch (err){ console.error(err); alert('That file could not be read as audio.'); btn.disabled = false; musicUi(); return false; }
}
function removeSong(i){
  const [gone] = songs.splice(i, 1);
  if (!gone) return;
  gone.player.pause(); URL.revokeObjectURL(gone.player.src);
  musicChanged(); tellHost();
}
function moveSongUp(i){
  if (i < 1 || i >= songs.length) return;
  [songs[i - 1], songs[i]] = [songs[i], songs[i - 1]];
  musicChanged(); tellHost();
}
$('songInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (f && await loadSong(f.name.replace(/\.[^.]+$/, ''), f, (/\.([a-z0-9]+)$/i.exec(f.name) || [0, 'mp3'])[1].toLowerCase())) tellHost();
});
$('songList').addEventListener('click', e => {
  const up = e.target.closest('[data-up]'), rm = e.target.closest('[data-remove]');
  if (up) moveSongUp(+up.dataset.up); else if (rm) removeSong(+rm.dataset.remove);
});
$('coverNote').addEventListener('click', e => {
  const b = e.target.closest('[data-do]'); if (!b) return;
  if (b.dataset.do === 'fit'){ $('fitSong').checked = true; $('fitSong').dispatchEvent(new Event('change')); }
  else if (!$('hostPick').hidden) $('hostFind').focus();
  else $('songBtn').click();
});
for (const [id, key] of [['beatSync','beatSync'], ['fitSong','fitSong'], ['songInFile','songInFile']]){
  $(id).addEventListener('change', e => { setShared(key, e.target.checked); sim.onParam(key); updateDuration(); redraw(); });
}
// Keep the preview's sound in step with the picture. Magazine has a clock (sim.t), so the song that
// covers that moment plays from the matching place; Drift has none, so there the songs simply play.
function syncPlayer(jump){
  if (!songs.length) return;
  const want = playing && !rendering && !arranging();
  const clock = typeof sim.t === 'number', parts = P.song.parts;
  let i = loose, local = 0;
  if (clock){
    i = parts.findIndex((p, k) => sim.t < p.start + p.length || k === parts.length - 1);
    local = sim.t - parts[i].start;
  } else if (jump){ i = loose = 0; }
  songs.forEach((s, k) => { if (k !== i && !s.player.paused) s.player.pause(); });
  const pl = songs[i].player;
  if (clock){
    if (local >= songs[i].info.duration - 0.05){ if (!pl.paused) pl.pause(); return; }     // past the end of the music
    if (jump || Math.abs(pl.currentTime - local) > 0.3) pl.currentTime = Math.max(0, local);
    // the music fades out as the show closes on black, as it does in the MP4
    pl.volume = typeof sim.duration === 'function' ? Math.max(0, Math.min(1, (sim.duration() - sim.t) / 1.5)) : 1;
  } else { if (jump) pl.currentTime = 0; pl.volume = 1; }
  if (want && pl.paused) pl.play().catch(() => {});
  if (!want && !pl.paused) pl.pause();
}

/* ---------------- transport ---------------- */
function setPlayIcon(){
  const running = tab === 'pages' && hasPages() ? previewing : playing;
  $('playIcon').innerHTML = running ? '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
}
$('playBtn').addEventListener('click', () => {
  if (tab === 'pages' && hasPages()){
    // on the Pages step the button plays the show from this page; pressing it again comes back to arranging
    if (previewing){ previewing = false; pageNow = sim.pageAt(sim.t); }
    else { previewing = true; playing = true; pick = -1; sim.t = sim.starts[pageNow] || 0; lastT = 0; }
    $('app').classList.toggle('arranging', arranging());
    pagesUi(true);
  } else { playing = !playing; if (playing) lastT = 0; }
  setPlayIcon(); syncPlayer(true); redraw();
});
$('restartBtn').addEventListener('click', () => {
  if (arranging()) return goPage(0);
  sim.rebuildOrder(); sim.reset(); sim.draw(ctx); syncPlayer(true); updateDuration();
});
$('presentBtn').addEventListener('click', () => $('app').classList.toggle('present'));
document.addEventListener('keydown', e => {
  const typing = ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName);
  if (e.key === 'Escape') $('app').classList.remove('present');
  if (e.code === 'Space' && !typing && e.target.tagName !== 'BUTTON'){ e.preventDefault(); $('playBtn').click(); }
  if (arranging() && !typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')){ e.preventDefault(); goPage(pageNow + (e.key === 'ArrowLeft' ? -1 : 1)); }
});

/* ---------------- file inputs ---------------- */
const drop = $('drop'), fileInput = $('fileInput');
drop.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', e => loadFiles(e.target.files));
['dragenter','dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave','drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => { if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files); });

/* ---------------- export ---------------- */
const renderBtn = $('renderBtn'), overlay = $('renderOverlay');
const roFill = $('roFill'), roPct = $('roPct'), roLabel = $('roLabel'), dlLink = $('dlLink');

function setProgress(p, label){
  roFill.style.width = Math.round(p*100) + '%';
  roPct.textContent = Math.round(p*100) + '%';
  if (label) roLabel.textContent = label;
}

renderBtn.addEventListener('click', async () => {
  if (rendering) return;
  rendering = true;
  overlay.hidden = false;
  renderBtn.disabled = true;
  setProgress(0, 'Loading engine…');
  try {
    const name = `photodrift-${style.id}.mp4`;
    const music = songs.length && P.songInFile ? songs.map((s, i) => ({ bytes: s.bytes, ext: s.ext, use: i + 1 < songs.length ? P.song.parts[i].length : 0 })) : null;
    for (const s of songs) s.player.pause();
    const blob = await renderMP4(style, { ...P }, getSet, setProgress, music);
    const url = URL.createObjectURL(blob);
    dlLink.href = url; dlLink.download = name; dlLink.hidden = false;
    let saved = null;
    if (host && host.save){                                // opened by a host: it keeps the file, no download needed
      setProgress(1, 'Saving…');
      try { saved = await saveToHost(host.save, blob); }
      catch (err){ console.error(err); alert(err.message + ' It is downloaded instead.'); }
    }
    if (saved){ $('hostNote').textContent = `Saved as ${saved.name || 'the montage'}${saved.path ? ' in ' + saved.path.replace(/[\\/][^\\/]*$/, '') : ''}.`; dlLink.textContent = 'Download a copy'; }
    else {
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
    }
  } catch (err){
    if (err && err.message === 'cancelled'){ /* user cancelled */ }
    else { roLabel.textContent = 'Export failed'; console.error(err); alert('Export failed: ' + (err?.message || err)); }
  } finally {
    rendering = false;
    renderBtn.disabled = false;
    overlay.hidden = true;
    lastT = 0;
    syncPlayer(true); redraw();
  }
});
$('roCancel').addEventListener('click', () => cancelRender());

/* ---------------- opened by a host (see host.js) ---------------- */
let host = null;
async function startHost(){
  const box = $('hostBox'), note = $('hostNote');
  try { host = await readHost(); }
  catch (err){ box.hidden = false; $('hostName').textContent = 'Could not load from the host'; note.textContent = err.message; return; }
  if (!host) return;
  box.hidden = false;
  $('hostName').textContent = host.name ? `${host.name} · from ${host.host}` : `from ${host.host}`;
  if (host.title && !paramsOf.magazine.title){ paramsOf.magazine.title = host.title; if (style.id === 'magazine') buildControls(); }
  if (host.save) renderBtn.textContent = 'Export and ' + host.save.label.charAt(0).toLowerCase() + host.save.label.slice(1);
  const left = host.skipped ? ` ${host.skipped} could not be used (convert HEIC photos to JPG first).` : '';
  if (!host.photos.length){ note.textContent = `${host.host} has no photos for this video yet.` + left; }
  else {
    note.textContent = `Getting photos from ${host.host}…`;
    await loadFiles(photoLoaders(host.photos));
    note.textContent = `${images.length} photo${images.length !== 1 ? 's' : ''} from ${host.host}.` + left;
    // carry on where this project was left; a project already under way opens on its photos
    if (restoreState(host.state)){ note.textContent += ' Your featured photos, page changes and settings are back as you left them.'; if (tab === 'style') setTab('photos'); }
  }
  if (host.songs.length){
    // The host's songs. Its first group (the songs of this project) is a dropdown; everything can be
    // searched; the other groups are lists that stay closed until opened. Choosing a song adds it after
    // the songs already here.
    const groups = [...new Set(host.songs.map(s => s.group))], sel = $('hostSongs');
    const row = i => `<button type="button" class="pickrow" data-song="${i}">${safe(host.songs[i].name)}</button>`;
    const inGroup = g => host.songs.map((s, i) => s.group === g ? i : -1).filter(i => i >= 0);
    const drawLists = () => {
      sel.innerHTML = `<option value=""></option>` + inGroup(groups[0]).map(i => `<option value="${i}">${safe(host.songs[i].name)}</option>`).join('');
      sel.dataset.group = groups[0] || `from ${host.host}`;
      const open = new Set([...$('hostGroups').querySelectorAll('details[open]')].map(d => d.dataset.g));
      $('hostGroups').innerHTML = groups.slice(1).map(g => `<details class="lib" data-g="${safe(g)}"${open.has(g) ? ' open' : ''}><summary>${safe(g)} <span>${inGroup(g).length}</span></summary><div class="picklist">${inGroup(g).map(row).join('')}</div></details>`).join('');
      find();
      musicUi();
    };
    const find = () => {
      const q = $('hostFind').value.trim().toLowerCase();
      const hits = q ? host.songs.map((s, i) => s.name.toLowerCase().includes(q) ? i : -1).filter(i => i >= 0) : [];
      $('hostFound').innerHTML = !q ? '' : hits.length ? hits.slice(0, 8).map(row).join('') + (hits.length > 8 ? `<p class="note">${hits.length - 8} more. Keep typing to narrow it down.</p>` : '') : '<p class="note">No song by that name.</p>';
    };
    let busy = false;
    const say = text => { $('hostBusy').textContent = text; $('hostBusy').hidden = !text; $('hostPick').classList.toggle('busy', !!text); };
    const add = async (i, tell) => {
      const s = host.songs[i];
      if (!s || busy) return;
      busy = true;
      try {
        if (!s.url){
          say(`Getting the audio for ${s.name.replace(/\s+\(audio fetched when chosen\)$/, '')}. This can take a minute…`);
          await prepareHostSong(s);
          s.name = s.name.replace(/\s+\(audio fetched when chosen\)$/, '');
        } else say(`Adding ${s.name}…`);
        if (await loadSong(s.name, await (await fetch(s.url)).blob(), s.ext, s.id) && tell) tellHost();
      } catch (err){ console.error(err); alert(err.message || String(err)); }
      finally { busy = false; say(''); $('hostFind').value = ''; drawLists(); }
    };
    $('hostPick').hidden = false;
    sel.addEventListener('change', () => { if (sel.value !== '') add(+sel.value, true); });
    $('hostFind').addEventListener('input', find);
    $('hostPick').addEventListener('click', e => { const b = e.target.closest('[data-song]'); if (b) add(+b.dataset.song, true); });
    drawLists();
    // the songs this project was left with, in order (only the host's own songs can be brought back, not
    // one added from a file); a project never saved here starts with the songs the host marks
    const left = host.state && Array.isArray(host.state.songs) ? host.state.songs.map(id => host.songs.findIndex(s => s.id && s.id === id)).filter(i => i >= 0) : null;
    if (left) for (const i of left) await add(i, false);
    else for (const [i, s] of host.songs.entries()) if (s.pick) await add(i, false);
  }
  stateReady = true;
}

/* ---------------- remembering the work on a project ---------------- */
// A host can keep what was decided here (featured photos, page arrangements and order, settings) and
// hand it back next time: `state` and `remember` in its manifest (host.js). Photos are named by file
// name, since their numbers here change with every load. Without a host nothing is kept.
let stateReady = false, saveTimer = 0;
function projectState(){
  const nameOf = new Map(images.map(im => [im.uid, im.name]));
  const names = key => String(key).split('.').map(u => nameOf.get(+u));
  const params = {};
  for (const s of STYLES){ const p = { ...paramsOf[s.id] }; delete p.song; delete p.pageEdits; delete p.pageOrder; params[s.id] = p; }
  const mag = paramsOf.magazine || {}, levels = {};
  for (const im of images) if (im.level) levels[im.name] = im.level;
  const focus = {};
  for (const im of images) if (im.focus) focus[im.name] = im.focus;        // looking at a photo is slow: once per project
  return { v: 1, style: style.id, songs: songs.map(s => s.hostId), focus, orderMode, mixSeed, manual: orderMode === 'manual' ? images.map(im => im.name) : null, levels, params,
    edits: Object.values(mag.pageEdits || {}).map(e => ({ photos: e.order.map(u => nameOf.get(u)), si: e.si })).filter(e => e.photos.every(Boolean)),
    pageOrder: mag.pageOrder ? mag.pageOrder.map(names).filter(a => a.every(Boolean)) : null };
}
function saveSoon(){
  if (!stateReady || !host || !host.remember || !images.length) return;
  clearTimeout(saveTimer);
  unsaved = true;
  saveTimer = setTimeout(saveNow, 1200);
}
// The owner must be able to see that their choices are kept, and be told when they are not: a failed
// save is tried again every few seconds and says so in the bar.
let unsaved = false;
async function saveNow(){
  clearTimeout(saveTimer);
  const el = $('saveState');
  try {
    await rememberOnHost(host.remember, projectState());
    unsaved = false;
    el.className = 'save'; el.textContent = `Saved to ${host.host}`;
  } catch (err){
    console.error(err);
    el.className = 'save bad'; el.textContent = `Not saved: ${host.host} is not answering. Keep this window open.`;
    saveTimer = setTimeout(saveNow, 5000);
  }
}
// leaving the page with a save still waiting: send it now (keepalive lets it finish after the page is gone)
window.addEventListener('pagehide', () => { if (unsaved && stateReady && host && host.remember && images.length){ clearTimeout(saveTimer); rememberOnHost(host.remember, projectState(), true).catch(() => {}); } });
function restoreState(st){
  if (!st || st.v !== 1 || !images.length) return false;
  const by = new Map(images.map(im => [im.name, im]));
  for (const [name, f] of Object.entries(st.focus || {})){ const im = by.get(name); if (im && f && typeof f === 'object') im.focus = { keep: f.keep || null, must: f.must || null }; }
  for (const [name, level] of Object.entries(st.levels || {})){ const im = by.get(name); if (im){ im.level = level | 0; im.featured = im.level > 0; } }
  for (const s of STYLES){
    const mine = paramsOf[s.id];
    for (const [k, v] of Object.entries((st.params || {})[s.id] || {})) if (k in mine && !['song', 'pageEdits', 'pageOrder'].includes(k) && typeof v === typeof mine[k]) mine[k] = v;
  }
  const mag = paramsOf.magazine;
  if (mag){
    const uids = list => { const u = (list || []).map(n => by.has(n) ? by.get(n).uid : 0); return u.length && u.every(Boolean) ? u : null; };
    const keyOf = u => u.slice().sort((p, q) => p - q).join('.');
    mag.pageEdits = {};
    for (const e of st.edits || []){ const u = uids(e.photos); if (u) mag.pageEdits[keyOf(u)] = { order: u, si: e.si | 0 }; }
    mag.pageOrder = st.pageOrder ? st.pageOrder.map(uids).filter(Boolean).map(keyOf) : null;
  }
  if (st.orderMode === 'manual' && st.manual){
    const pos = new Map(st.manual.map((n, i) => [n, i]));
    images.sort((a, b) => (pos.has(a.name) ? pos.get(a.name) : 1e9) - (pos.has(b.name) ? pos.get(b.name) : 1e9));
  }
  if (st.mixSeed) mixSeed = st.mixSeed;
  if (['time', 'moments', 'shuffle', 'manual'].includes(st.orderMode)) orderMode = st.orderMode;
  [...$('orderSeg').children].forEach(b => b.classList.toggle('active', b.dataset.order === orderMode));
  arrange();
  for (const id of ['beatSync', 'fitSong', 'songInFile']) $(id).checked = !!P[id];
  startStyle(STYLES.some(s => s.id === st.style) ? st.style : style.id);
  for (const id of ['beatSync', 'fitSong', 'songInFile']) $(id).checked = !!P[id];
  return true;
}

/* ---------------- the steps (tabs) ---------------- */
// Photos, Pages, Music, Look: the right side shows one at a time; the preview and Export stay put.
let tab = 'style';
let pageNow = 0;                 // the page held still on the Pages step
let pick = -1, hover = -1;       // boxes of that page: the one picked for a swap, the one under the pointer
let previewing = false;          // on the Pages step, playing from this page instead of holding still
const hasPages = () => typeof sim.drawStill === 'function';
const arranging = () => tab === 'pages' && hasPages() && !previewing;
function setTab(name){
  if (tab === 'pages' && hasPages() && !previewing && sim.starts.length) sim.t = sim.starts[Math.min(pageNow, sim.starts.length - 1)];   // carry on from the page being arranged
  tab = name; previewing = false; pick = hover = -1; lastT = 0;
  for (const b of $('tabs').children){ const on = b.dataset.tab === name; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on); }
  for (const p of document.querySelectorAll('.pane')) p.hidden = p.dataset.pane !== name;
  if (name === 'pages' && hasPages()) pageNow = sim.pageAt(sim.t);
  $('app').classList.toggle('arranging', arranging());
  pagesUi(true); setPlayIcon(); syncPlayer(true); redraw();
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b && !rendering) setTab(b.dataset.tab); });
$('toMagazine').addEventListener('click', () => { if (!rendering) startStyle('magazine'); });

// Draw what the preview should show when it is not running by itself.
function redraw(){
  if (arranging()) drawArrange();
  else if (!playing){ sim.draw(ctx); $('liveStatus').innerHTML = sim.status(); }
}

/* ---------------- the Pages step: swap photos inside a page ---------------- */
// The page is held still with every photo landed. Click one photo and then another (or drag one onto
// another) and they change places; the engine keeps that as the owner's arrangement of the page.
function drawArrange(){
  sim.drawStill(ctx, pageNow);
  const page = sim.pages[pageNow];
  if (!page) return;
  const ring = (k, colour, w) => {
    const c = page.cells[k]; if (!c) return;
    ctx.save(); ctx.strokeStyle = colour; ctx.lineWidth = w; ctx.strokeRect(c.x + w/2, c.y + w/2, c.w - w, c.h - w); ctx.restore();
  };
  if (page.items.length > 1 && hover >= 0 && hover !== pick) ring(hover, 'rgba(255,255,255,.9)', 5);
  if (pick >= 0) ring(pick, '#f0b445', 10);
  $('liveStatus').innerHTML = `page <b>${pageNow + 1}</b> of ${sim.pages.length}`;
}
function drawMinis(){
  const pc = (v, of) => (v / of * 100).toFixed(2) + '%';
  $('pageMinis').innerHTML = sim.pages.map((page, i) =>
    `<button type="button" class="mini${i === pageNow ? ' now' : ''}" data-p="${i}" draggable="true" title="Page ${i + 1}. Drag it onto another page to move it there."><span class="mini-page" style="background:${P.paper}">` +
    page.cells.map((c, k) => {
      const im = page.items[k], box = `left:${pc(c.x, LOGW)};top:${pc(c.y, LOGH)};width:${pc(c.w, LOGW)};height:${pc(c.h, LOGH)}`;
      const pan = im.src ? focusPan(im, c.w / c.h) : null;      // the small page shows the same part of the photo
      const at = pan ? `;object-position:${((pan[0] + 1) * 50).toFixed(1)}% ${((pan[1] + 1) * 50).toFixed(1)}%` : '';
      return im.src ? `<img src="${im.src}" style="${box}${at}" alt="" loading="lazy">` : `<u style="${box};background:${im.c ? im.c[0] : '#888'}"></u>`;
    }).join('') + `</span><span>${i + 1}${page.edited ? ' · changed' : ''}</span></button>`).join('');
}
// full = the pages themselves changed, so the small pictures are drawn again
function pagesUi(full){
  if (tab !== 'pages') return;
  const ok = hasPages();
  $('pagesNone').hidden = ok; $('pagesBody').hidden = !ok;
  if (!ok) return;
  const n = sim.pages.length;
  pageNow = Math.max(0, Math.min(n - 1, pageNow));
  const page = sim.pages[pageNow], many = !!page && page.items.length > 1;
  if (pick >= (page ? page.items.length : 0)) pick = -1;
  $('pageTitle').innerHTML = `Page ${n ? pageNow + 1 : 0} <span>of ${n}</span>`;
  $('pageHint').innerHTML =
    previewing ? 'Playing from this page. Press pause, or click the preview, to go back to arranging.' :
    !images.length ? 'These are placeholders. Add your photos on the Photos step, then arrange the pages here.' :
    !many ? 'This page has one photo, so there is nothing to swap. Use ‹ and › for another page.' :
    pick >= 0 ? '<span><b>1 photo picked.</b> Click another photo on this page to swap them. Click it again to let go.</span>' :
    'Click a photo in the preview, then another, and they swap places. Or drag one onto another.';
  $('pageLayout').disabled = previewing || !(many && page.key);
  $('pageUndo').disabled = previewing || !(page && page.edited);
  $('pagePrev').disabled = pageNow <= 0; $('pageNext').disabled = pageNow >= n - 1;
  const movable = !previewing && !!page && !!page.key;
  $('pageEarlier').disabled = !movable || pageNow <= 0; $('pageLater').disabled = !movable || pageNow >= n - 1;
  $('pageOrderUndo').hidden = !sim.moved;
  if (full) drawMinis();
  else for (const m of $('pageMinis').children) m.classList.toggle('now', +m.dataset.p === pageNow);
  const now = $('pageMinis').querySelector('.mini.now');
  if (now) now.scrollIntoView({ block: 'nearest' });
}
function goPage(i){
  if (!hasPages()) return;
  if (previewing){ previewing = false; $('app').classList.add('arranging'); setPlayIcon(); syncPlayer(true); }
  pageNow = Math.max(0, Math.min(sim.pages.length - 1, i)); pick = hover = -1;
  pagesUi(false); redraw();
}
function afterPageEdit(){ pick = -1; drawStrip(); pagesUi(true); redraw(); saveSoon(); }
// move the page being arranged to another place in the show, and stay on it
function movePage(from, to){
  if (!sim.movePage(from, to)) return;
  pageNow = to; pick = -1;
  updateDuration(); redraw();
}
$('pagePrev').addEventListener('click', () => goPage(pageNow - 1));
$('pageNext').addEventListener('click', () => goPage(pageNow + 1));
$('pageMinis').addEventListener('click', e => { const m = e.target.closest('[data-p]'); if (m) goPage(+m.dataset.p); });
$('pageLayout').addEventListener('click', () => { if (sim.nextLayout(pageNow)) afterPageEdit(); });
$('pageUndo').addEventListener('click', () => { if (sim.resetPage(pageNow)) afterPageEdit(); });
$('pageEarlier').addEventListener('click', () => movePage(pageNow, pageNow - 1));
$('pageLater').addEventListener('click', () => movePage(pageNow, pageNow + 1));
$('pageOrderUndo').addEventListener('click', () => { if (sim.resetOrder()){ pageNow = 0; updateDuration(); redraw(); } });
// drag a small page onto another to put it there
let dragPage = -1;
$('pageMinis').addEventListener('dragstart', e => { const m = e.target.closest('[data-p]'); dragPage = m ? +m.dataset.p : -1; });
$('pageMinis').addEventListener('dragover', e => { if (dragPage >= 0 && e.target.closest('[data-p]')) e.preventDefault(); });
$('pageMinis').addEventListener('drop', e => { const m = e.target.closest('[data-p]'); if (m && dragPage >= 0){ e.preventDefault(); movePage(dragPage, +m.dataset.p); } dragPage = -1; });

const boxUnder = e => { const r = canvas.getBoundingClientRect(); return sim.boxAt(pageNow, (e.clientX - r.left) / r.width * LOGW, (e.clientY - r.top) / r.height * LOGH); };
let downBox = -1;
canvas.addEventListener('pointerdown', e => {
  if (tab === 'pages' && previewing){ goPage(sim.pageAt(sim.t)); return; }      // a click stops the play-through
  if (!arranging() || rendering) return;
  downBox = boxUnder(e);
  if (downBox >= 0){ try { canvas.setPointerCapture(e.pointerId); } catch (err){ /* not a live pointer */ } canvas.classList.add('dragging'); }
});
canvas.addEventListener('pointermove', e => {
  if (!arranging()) return;
  const h = boxUnder(e);
  if (h !== hover){ hover = h; drawArrange(); }
});
canvas.addEventListener('pointerleave', () => { if (hover >= 0){ hover = -1; redraw(); } });
canvas.addEventListener('pointerup', e => {
  canvas.classList.remove('dragging');
  if (!arranging() || downBox < 0) return;
  const from = downBox, to = boxUnder(e), page = sim.pages[pageNow];
  downBox = -1;
  if (to < 0 || !page || page.items.length < 2 || !page.key) return;
  if (to !== from){ if (sim.swapOnPage(pageNow, from, to)) return afterPageEdit(); }       // dragged onto another photo
  else if (pick < 0) pick = to;
  else if (pick === to) pick = -1;
  else if (sim.swapOnPage(pageNow, pick, to)) return afterPageEdit();
  pagesUi(false); drawArrange();
});

/* ---------------- the strip under the preview ---------------- */
// Every page as a block across the length of the show, the songs under them, and a line for now.
let stripNow = -1, clockText = '';
const clockTime = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function drawStrip(){
  const has = !!sim.starts && typeof sim.t === 'number' && sim.pages.length > 0;
  $('strip').hidden = !has;
  if (!has) return;
  const total = sim.endAt || 1, pct = v => (100 * v / total).toFixed(3) + '%';
  $('stripPages').innerHTML = sim.pages.map((page, i) => `<i style="left:${pct(sim.starts[i])};width:${pct(sim.lengthOf(i))}"${page.edited ? ' class="edited"' : ''}></i>`).join('');
  const parts = P.song ? P.song.parts : [], music = P.song ? P.song.duration : 0;
  $('stripSongs').innerHTML = parts.map((p, i) => p.start >= total ? '' :
    `<i style="left:${pct(p.start)};width:${pct(Math.min(p.length, total - p.start))};background:${SONG_COLOURS[i % 4]}">${i + 1} · ${safe(songs[i].name)}</i>`).join('') +
    (music < total - 1.5 ? `<i class="none" style="left:${pct(music)};width:${pct(total - music)}">${music ? 'no music' : 'no music yet'}</i>` : '');
  stripNow = -1;
}
// every frame: the line, the clock and which block is lit
function drawHead(){
  if (!sim.starts || typeof sim.t !== 'number'){ if (clockText){ clockText = ''; $('clock').textContent = ''; } return; }
  const still = arranging(), i = still ? pageNow : sim.pageAt(sim.t), total = sim.endAt || 1;
  const t = still ? sim.starts[i] || 0 : sim.t;
  $('stripHead').style.left = (100 * Math.min(1, t / total)).toFixed(3) + '%';
  const text = `${clockTime(t)} <span>/ ${clockTime(total)}</span>`;
  if (text !== clockText){ clockText = text; $('clock').innerHTML = text; }
  if (i !== stripNow){
    stripNow = i;
    [...$('stripPages').children].forEach((el, k) => { el.classList.toggle('now', k === i); el.classList.toggle('past', k < i); });
  }
}
$('strip').addEventListener('click', e => {
  if (rendering) return;
  const r = $('strip').getBoundingClientRect();
  const t = Math.max(0, Math.min(0.999, (e.clientX - r.left) / r.width)) * sim.endAt;
  if (tab === 'pages') return goPage(sim.pageAt(t));
  sim.t = t; lastT = 0;
  syncPlayer(true); redraw();
});

/* ---------------- init ---------------- */
// ?style=magazine opens on that style (also handy for a launcher shortcut)
startStyle(new URLSearchParams(location.search).get('style') || STYLES[0].id);
// the title is drawn on the canvas, so its font has to be loaded before it is used
startHost();
if (document.fonts && document.fonts.load){
  document.fonts.load('800 80px "Bricolage Grotesque"').then(() => sim.draw(ctx)).catch(() => {});
}
requestAnimationFrame(loop);

// for checks from the console and automated tests
window.photodrift = { get images(){ return images; }, get song(){ return songs[0] || null; }, get songs(){ return songs; }, loadSong, removeSong, setOrder, applyImages, setTab, goPage,
  get tab(){ return tab; }, projectState, restoreState, movePage, get pageNow(){ return pageNow; }, get pick(){ return pick; }, analyseSong, renderThumbs,
  get sim(){ return sim; }, get style(){ return style; }, get params(){ return P; }, startStyle, ctx,
  setPlaying(v){ playing = v; }, redraw(){ sim.draw(ctx); } };
