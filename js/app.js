import { SHARED_DEFAULTS, SHARED_CONTROLS, placeholderSet } from './config.js';
import { STYLES, styleById } from './styles/index.js';
import { renderMP4, cancelRender } from './render.js';
import { exifTime, colourSignature, groupPhotos } from './photoinfo.js';
import { mulberry32, shuffled } from './draw.js';
import { analyseSong } from './beats.js';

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
  $('syncRows').hidden = !song || style.id !== 'magazine';
  syncPlayer(true);
}

/* ---------------- preview loop ---------------- */
function loop(t){
  if (!lastT) lastT = t;
  let dt = (t - lastT)/1000; lastT = t;
  if (dt > 0.1) dt = 0.1;
  if (playing && !rendering){
    sim.step(dt);
    sim.draw(ctx);
    $('liveStatus').innerHTML = sim.status();
    syncPlayer(false);
  }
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
    b.addEventListener('click', () => { if (s !== style && !rendering) startStyle(s.id); });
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
  if (!playing){ sim.draw(ctx); $('liveStatus').innerHTML = sim.status(); }
}

/* ---------------- duration estimate ---------------- */
function updateDuration(){
  const set = getSet();
  const secs = style.estimate(set, P);
  const mm = Math.floor(secs/60), ss = Math.round(secs%60);
  $('durBig').textContent = mm > 0 ? `${mm}:${String(ss).padStart(2,'0')}` : `${ss}s`;
  $('durSub').textContent = style.summary(set, P);
  $('imgCount').textContent = set.length;
}

/* ---------------- file loading ---------------- */
function loadFiles(fileList){
  const files = [...fileList].filter(f => f.type.startsWith('image/'));
  if (!files.length) return;
  $('drop').querySelector('strong').textContent = `Loading ${files.length} photo${files.length!==1?'s':''}…`;
  let pending = files.length;
  const loaded = new Array(files.length);
  const done = () => { if (--pending === 0) applyImages(loaded.filter(Boolean)); };
  files.forEach(async (f,i) => {
    // when it was taken: the camera's own date if the file carries one, else the file's date
    let time = f.lastModified || 0;
    try { time = exifTime(await f.slice(0, 262144).arrayBuffer()) ?? time; } catch (e) { /* keep the file date */ }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result;
      const img = new Image();
      img.onload  = () => { loaded[i] = { src:dataUrl, w:img.naturalWidth||1200,  h:img.naturalHeight||800,  imgEl:img, time, sig: colourSignature(img), level: 0 }; done(); };
      img.onerror = () => { loaded[i] = { src:dataUrl, w:1200, h:800, imgEl:img, time, level: 0 }; done(); };
      img.src = dataUrl;
    };
    reader.onerror = done;
    reader.readAsDataURL(f);
  });
}

function applyImages(loaded){
  images = loaded;
  arrange();
  sim.rebuildOrder();
  sim.reset();
  renderThumbs();
  updateDuration();
  const d = $('drop');
  d.querySelector('strong').textContent = `${images.length} photo${images.length!==1?'s':''} loaded ✓`;
  d.querySelector('span').textContent = 'click to replace';
}

/* ---------------- thumbnails + drag reorder ---------------- */
let dragIdx = null;
const LEVEL_MARK = ['★', '★', '½', '▣'];
function renderThumbs(){
  $('thumbsWrap').hidden = images.length === 0;
  const host = $('thumbs');
  host.innerHTML = '';
  const levels = style.levels;                           // what this style offers, e.g. biggest / half / full
  $('levelNote').textContent = levels.length > 1
    ? 'Click a photo\'s ★ to step through: ' + levels.map(l => l.replace(/^\S+ /, '')).join(', then ') + ', then off.'
    : 'Click a photo\'s ★ to feature it: ' + levels[0].replace(/^\S+ /, '') + '.';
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
      im.level = ((Math.min(im.level || 0, levels.length)) + 1) % (levels.length + 1);
      im.featured = im.level > 0;
      sim.refresh();
      updateDuration();
      renderThumbs();
      redrawIfPaused();
    });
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
  redrawIfPaused();
}
$('orderSeg').addEventListener('click', e => {
  const btn = e.target.closest('button'); if (btn) setOrder(btn.dataset.order);
});
function redrawIfPaused(){ if (!playing){ sim.draw(ctx); $('liveStatus').innerHTML = sim.status(); } }

/* ---------------- music ---------------- */
// The song is kept as bytes (for the export) and as an <audio> element (for the
// preview). Its beats go to every style's settings as `song`.
let song = null;                 // { name, bytes, ext, info }
const player = new Audio();
player.preload = 'auto';
function setSong(next){
  song = next;
  setShared('song', next ? next.info : null);
  $('songNone').hidden = !!next; $('songHave').hidden = !next;
  if (next){
    $('songName').textContent = next.name;
    $('songInfo').textContent = `${Math.round(next.info.bpm)} beats a minute · ${fmtTime(next.info.duration)}`;
  } else { player.pause(); player.removeAttribute('src'); }
  $('syncRows').hidden = !next || style.id !== 'magazine';
  if (sim){ sim.onParam('song'); sim.reset(); updateDuration(); syncPlayer(true); redrawIfPaused(); }
}
const fmtTime = secs => { const mm = Math.floor(secs/60), ss = Math.round(secs%60); return mm > 0 ? `${mm}:${String(ss).padStart(2,'0')}` : `${ss}s`; };
$('songBtn').addEventListener('click', () => $('songInput').click());
$('songInput').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  $('songBtn').disabled = true; $('songBtn').textContent = 'Finding the beat…';
  try {
    const buf = await f.arrayBuffer();
    const info = await analyseSong(buf);
    player.src = URL.createObjectURL(f);
    setSong({ name: f.name.replace(/\.[^.]+$/, ''), bytes: new Uint8Array(buf), ext: (/\.([a-z0-9]+)$/i.exec(f.name) || [0, 'mp3'])[1].toLowerCase(), info });
  } catch (err){ console.error(err); alert('That file could not be read as audio.'); }
  $('songBtn').disabled = false; $('songBtn').textContent = 'Add a song';
});
$('songRemove').addEventListener('click', () => setSong(null));
for (const [id, key] of [['beatSync','beatSync'], ['fitSong','fitSong'], ['songInFile','songInFile']]){
  $(id).addEventListener('change', e => { setShared(key, e.target.checked); sim.onParam(key); updateDuration(); redrawIfPaused(); });
}
// Keep the preview's sound in step with the picture. Magazine has a clock (sim.t);
// Drift has none, so there the song simply plays alongside.
function syncPlayer(jump){
  if (!song) return;
  const want = playing && !rendering;
  if (typeof sim.t === 'number' && (jump || Math.abs(player.currentTime - sim.t) > 0.3)) player.currentTime = Math.min(sim.t, Math.max(0, song.info.duration - 0.05));
  else if (jump) player.currentTime = 0;
  if (want && player.paused) player.play().catch(() => {});
  if (!want && !player.paused) player.pause();
}

/* ---------------- transport ---------------- */
$('playBtn').addEventListener('click', () => {
  playing = !playing;
  $('playIcon').innerHTML = playing
    ? '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>'
    : '<path d="M8 5v14l11-7z"/>';
  if (playing) lastT = 0;
  syncPlayer(false);
});
$('restartBtn').addEventListener('click', () => { sim.rebuildOrder(); sim.reset(); sim.draw(ctx); syncPlayer(true); });
$('presentBtn').addEventListener('click', () => $('app').classList.toggle('present'));
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') $('app').classList.remove('present');
  if (e.code === 'Space' && !['INPUT','BUTTON'].includes(e.target.tagName)){ e.preventDefault(); $('playBtn').click(); }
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
  player.pause();
  try {
    const name = `photodrift-${style.id}.mp4`;
    const blob = await renderMP4(style, { ...P }, getSet, setProgress, song && P.songInFile ? song : null);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    dlLink.href = url; dlLink.download = name; dlLink.hidden = false;
  } catch (err){
    if (err && err.message === 'cancelled'){ /* user cancelled */ }
    else { roLabel.textContent = 'Export failed'; console.error(err); alert('Export failed: ' + (err?.message || err)); }
  } finally {
    rendering = false;
    renderBtn.disabled = false;
    overlay.hidden = true;
    lastT = 0;
    syncPlayer(true);
  }
});
$('roCancel').addEventListener('click', () => cancelRender());

/* ---------------- init ---------------- */
// ?style=magazine opens on that style (also handy for a launcher shortcut)
startStyle(new URLSearchParams(location.search).get('style') || STYLES[0].id);
// the title is drawn on the canvas, so its font has to be loaded before it is used
if (document.fonts && document.fonts.load){
  document.fonts.load('800 80px "Bricolage Grotesque"').then(() => sim.draw(ctx)).catch(() => {});
}
requestAnimationFrame(loop);

// for checks from the console and automated tests
window.photodrift = { get images(){ return images; }, get song(){ return song; }, setOrder, setSong, applyImages, analyseSong, renderThumbs,
  get sim(){ return sim; }, get style(){ return style; }, get params(){ return P; }, startStyle, ctx,
  setPlaying(v){ playing = v; }, redraw(){ sim.draw(ctx); } };
