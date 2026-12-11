import { LOGW, LOGH } from '../config.js';
import { mulberry32, clamp, roundRectPath, drawItem } from '../draw.js';

// The Drift style: photos float down the frame at different depths.

// Placement avoids letting any photo stay covered by more than this fraction of
// its area for much of its time on screen. Lower = stricter (photos kept clearer),
// but with big photos + high density there may be no fully-clear spot to find.
const COVER_HEAVY = 0.6;

// When no clear spot exists, a photo may spawn at a slightly different speed so it
// drifts apart from a same-speed neighbour instead of riding on top of it. These
// are the speed multipliers tried during placement; 1 (unchanged) is preferred
// unless a nudge measurably reduces coverage.
const SPEED_NUDGES = [1, 0.85, 1.18];

// "Featured" photos: drawn above everything, at the top of the size range, and
// deliberately slow so they linger as hero shots. FEATURE_SLOW > 1 = longer on screen.
const FEATURE_SLOW = 1.6;

class DriftEngine {
  // params: live params object (preview) or a snapshot (export)
  // getSet: () => array of image descriptors {placeholder|imgEl,w,h,aspect,...}
  // finite: true for export (each photo shown once, then ends)
  constructor({ params, getSet, finite = false, seed = 1 }){
    this.P = params;
    this.getSet = getSet;
    this.finite = finite;
    this.rng = mulberry32(seed);
    this._grain = null;
    this.reset();
  }

  reset(){
    const set = this.getSet();
    const order = this.P.order === 'shuffle'
      ? this._shuffle(set.map((_,i)=>i))
      : set.map((_,i)=>i);
    this.order = order;
    this.queue = order.slice();   // finite: consumed; infinite: refilled
    this.seqPtr = 0;
    this.particles = [];
    const n = Math.max(1, Math.round(this.P.density));
    const interval = this.P.timeOn / n;            // steady-state entry cadence
    for (let i=0;i<n;i++){
      const p = {};
      this.particles.push(p);
      // Live preview (infinite) seeds photos already mid-screen so it isn't
      // blank on load. Export (finite) opens on black and lets the first photos
      // DROP IN from above — staggered so they enter in turn and each gets its
      // full time on screen, instead of starting half-way down.
      this._spawn(p, !this.finite);
      if (this.finite) p.y -= p.speed * interval * i;
    }
  }

  _shuffle(arr){
    const a = arr.slice();
    for (let i=a.length-1;i>0;i--){ const j = Math.floor(this.rng()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; }
    return a;
  }

  _nextIndex(){
    if (this.finite){
      if (this.queue.length === 0) return -1;
      return this.queue.shift();
    }
    if (this.order.length === 0) return 0;
    const idx = this.order[this.seqPtr % this.order.length];
    this.seqPtr++;
    if (this.seqPtr % this.order.length === 0 && this.P.order === 'shuffle'){
      this.order = this._shuffle(this.order);
    }
    return idx;
  }

  _rand(a,b){ return a + this.rng()*(b-a); }

  // Fraction of a victim rectangle (vx,vy,vw,vh) hidden by the UNION of the given
  // movers that are drawn above it (m.z > minZ), at time t. Coarse point-sampled
  // grid — exact union area is overkill for a placement heuristic.
  _unionHiddenFrac(vx, vy, vw, vh, movers, t, minZ){
    const G = 12;                              // 12×12 = 144 sample cells
    const cw = vw / G, ch = vh / G;
    let covered = 0;
    for (let gy = 0; gy < G; gy++){
      const ccy = vy + (gy + 0.5) * ch;
      for (let gx = 0; gx < G; gx++){
        const ccx = vx + (gx + 0.5) * cw;
        for (let k = 0; k < movers.length; k++){
          const m = movers[k];
          if (m.z <= minZ) continue;           // only photos drawn on top can hide it
          const my = m.y0 + m.v * t;
          if (ccx >= m.x && ccx <= m.x + m.w && ccy >= my && ccy <= my + m.h){ covered++; break; }
        }
      }
    }
    return covered / (G * G);
  }

  // Effective draw order: featured photos sit above every non-featured one (and
  // keep slot order within each group), matching draw()'s two-pass render.
  _zOf(p, i){ return p.featured ? this.particles.length + i : i; }

  // How buried would things get if this candidate (at cx,cy, size w×h, moving at
  // vNew, occupying its own slot's z-order) joined the scene? Projects the whole
  // descent forward (motion is deterministic) and measures, per "victim" photo,
  // the fraction hidden by the UNION of everything drawn above it — so several
  // photos that each cover a slice add up instead of being judged individually.
  // Victims = the candidate itself (could be buried by photos above) plus any
  // lower photos it would newly cover. Returns a cost ~[0,1.3]; lower is clearer.
  _overlapCost(self, cx, cy, w, h, vNew){
    const SAMPLES = 14;
    const HEAVY = COVER_HEAVY;
    const parts = this.particles;
    const selfZ = self.featured ? parts.length + parts.indexOf(self) : parts.indexOf(self);
    const T = (LOGH + h) / Math.max(1, vNew);

    // Every live photo as a "mover" (x fixed, y0 + v·t over time), plus the
    // candidate itself in its own z slot — used as the pool of potential coverers.
    const movers = [];
    for (let i = 0; i < parts.length; i++){
      const o = parts[i];
      if (o === self || o.dead || o.w === undefined) continue;
      movers.push({ x:o.x, y0:o.y, w:o.w, h:o.h, v:o.speed, z:this._zOf(o, i) });
    }
    movers.push({ x:cx, y0:cy, w, h, v:vNew, z:selfZ });

    // Victims: the candidate, plus photos drawn below it that it horizontally
    // overlaps (the only existing photos whose coverage the candidate can worsen).
    const victims = [{ x:cx, y0:cy, w, h, v:vNew, z:selfZ }];
    for (let i = 0; i < parts.length; i++){
      const o = parts[i];
      if (o === self || o.dead || o.w === undefined) continue;
      if (this._zOf(o, i) >= selfZ) continue;
      if (Math.min(cx + w, o.x + o.w) - Math.max(cx, o.x) > 0){
        victims.push({ x:o.x, y0:o.y, w:o.w, h:o.h, v:o.speed, z:this._zOf(o, i) });
      }
    }

    let worst = 0;
    for (const vic of victims){
      let heavyHits = 0, sumFrac = 0;
      for (let s = 0; s < SAMPLES; s++){
        const t = T * s / (SAMPLES - 1);
        const vy = vic.y0 + vic.v * t;
        const frac = this._unionHiddenFrac(vic.x, vy, vic.w, vic.h, movers, t, vic.z);
        sumFrac += frac;
        if (frac > HEAVY) heavyHits++;
      }
      const cost = heavyHits / SAMPLES + 0.3 * (sumFrac / SAMPLES);
      if (cost > worst) worst = cost;
    }
    return worst;
  }

  // Set a particle's size + base speed from its depth and whether it's featured.
  // Featured photos ride at the top of the size range and move deliberately slowly.
  _sizeAndSpeed(p){
    const P = this.P, item = p.item;
    const aspect = item.placeholder ? item.aspect : (item.w/item.h);
    const lo = Math.min(P.minSize, P.maxSize), hi = Math.max(P.minSize, P.maxSize);
    p.featured = !!item.featured;
    const dEff = p.featured ? 1 : p.d;                      // featured = largest
    p.h = LOGH * ((lo + (hi-lo)*dEff) / 100);
    p.w = p.h * aspect;
    const travel = LOGH + p.h;
    p.speed = p.featured
      ? travel / (P.timeOn * FEATURE_SLOW)                  // slow hero drift, no parallax
      : (travel / P.timeOn) * (1 + (p.d-0.5)*1.6*P.depth);
  }

  // best-candidate placement: try several spots (and, for non-featured photos, a
  // few speeds), keep the combo that stays clearest of the other photos across its
  // whole travel — not just at spawn. Returns {x, y, speed}.
  _choosePos(self, randomY){
    const P = this.P, w = self.w, h = self.h, base = self.speed;
    const margin = LOGW*(1 - P.spread/100)/2;
    const xlo = Math.min(margin, LOGW - w - margin);
    const xhi = Math.max(margin, LOGW - w - margin);
    const mults = self.featured ? [1] : SPEED_NUDGES;       // hero speed is fixed
    let best = null, bestCost = Infinity, bestSpeed = base;
    for (let i=0;i<28;i++){
      const cx = this._rand(xlo, xhi);
      const cy = randomY ? this._rand(-h*0.5, LOGH - h*0.3) : -h - this._rand(0, h*0.4);
      for (const m of mults){
        const v = base * m;
        // random tiebreak for natural variety + a small bias back toward unchanged
        // speed, so we only nudge when it actually buys clearer placement.
        const cost = this._overlapCost(self, cx, cy, w, h, v)
                   + this._rand(0, 0.02) + 0.07*Math.abs(1 - m);
        if (cost < bestCost){ bestCost = cost; best = { x:cx, y:cy }; bestSpeed = v; }
      }
    }
    if (!best) return { x:this._rand(xlo,xhi), y: randomY ? this._rand(0,LOGH) : -h, speed: base };
    return { x:best.x, y:best.y, speed: bestSpeed };
  }

  _spawn(p, randomY){
    const set = this.getSet();
    const idx = this._nextIndex();
    if (idx < 0){ p.dead = true; return; }
    const P = this.P;
    p.item = set[idx]; p.idx = idx; p.d = this.rng(); p.dead = false; // 0 far .. 1 near
    this._sizeAndSpeed(p);                                  // sets w, h, featured, base speed
    const pos = this._choosePos(p, randomY);
    p.x = pos.x; p.y = pos.y; p.speed = pos.speed;          // speed may be nudged for placement
    p.opacityBase = P.imgOpacity / 100;
    p.tilt = P.tilt ? this._rand(-P.tilt, P.tilt) : 0;
  }

  step(dt){
    const P = this.P;
    const fadePx = LOGH * (P.fade/100);
    for (const p of this.particles){
      if (p.dead) continue;
      p.y += p.speed * dt;
      if (p.y > LOGH){
        if (this.finite && this.queue.length === 0){ p.dead = true; continue; }
        this._spawn(p, false);
        continue;
      }
      let op = this.P.imgOpacity / 100;
      if (fadePx > 0){
        if (p.y < 0) op *= clamp((p.y + p.h)/fadePx, 0, 1);
        const distBottom = LOGH - p.y;
        if (distBottom < fadePx) op *= clamp(distBottom/fadePx, 0, 1);
      }
      p.opacity = op;
    }
  }

  allDone(){
    return this.finite && this.queue.length === 0 && this.particles.every(p => p.dead);
  }

  // grow/shrink the live particle count to match density
  ensureCount(){
    const target = Math.max(1, Math.round(this.P.density));
    while (this.particles.length < target){ const p = {}; this.particles.push(p); this._spawn(p, true); }
    while (this.particles.length > target){ this.particles.pop(); }
  }

  // recompute geometry/speed of living particles from current params + featured
  // state (keeps depth + position). Used on slider changes and feature toggles.
  refresh(){
    const P = this.P;
    for (const p of this.particles){
      if (p.dead || !p.item) continue;
      this._sizeAndSpeed(p);                               // re-applies size, speed, featured
      const margin = LOGW*(1 - P.spread/100)/2;
      const xlo = Math.min(margin, LOGW - p.w - margin), xhi = Math.max(margin, LOGW - p.w - margin);
      p.x = clamp(p.x, xlo, xhi);
      if (P.tilt === 0) p.tilt = 0;
    }
  }

  // refresh the play order (e.g. after reordering or toggling shuffle)
  rebuildOrder(){
    const set = this.getSet();
    this.order = this.P.order === 'shuffle'
      ? this._shuffle(set.map((_,i)=>i))
      : set.map((_,i)=>i);
    this.seqPtr = 0;
  }

  onScreenCount(){
    let n = 0;
    for (const p of this.particles){
      if (!p.dead && p.y < LOGH && p.y + p.h > 0) n++;
    }
    return n;
  }

  _grainPattern(ctx){
    if (this._grain) return this._grain;
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const img = g.createImageData(128,128);
    for (let i=0;i<img.data.length;i+=4){
      const v = (Math.random()*255)|0;
      img.data[i]=img.data[i+1]=img.data[i+2]=v; img.data[i+3]=255;
    }
    g.putImageData(img,0,0);
    this._grain = ctx.createPattern(c,'repeat');
    return this._grain;
  }

  _drawParticle(ctx, p){
    if (p.dead || p.opacity <= 0) return;
    const P = this.P;
    ctx.save();
    ctx.globalAlpha = clamp(p.opacity, 0, 1);
    ctx.translate(p.x + p.w/2, p.y + p.h/2);
    if (p.tilt) ctx.rotate(p.tilt * Math.PI/180);

    if (P.shadow > 0){
      const sh = P.shadow/100;
      ctx.save();
      ctx.shadowColor = `rgba(0,0,0,${0.55*sh + 0.15})`;
      ctx.shadowBlur = 70*sh;
      ctx.shadowOffsetY = 28*sh;
      roundRectPath(ctx, -p.w/2, -p.h/2, p.w, p.h, P.radius);
      ctx.fillStyle = '#000';
      ctx.fill();
      ctx.restore();
    }

    roundRectPath(ctx, -p.w/2, -p.h/2, p.w, p.h, P.radius);
    ctx.clip();
    drawItem(ctx, p.item, -p.w/2, -p.h/2, p.w, p.h);
    ctx.restore();
  }

  draw(ctx){
    const P = this.P;
    ctx.fillStyle = P.bg;
    ctx.fillRect(0,0,LOGW,LOGH);

    // two passes so featured photos always render on top of the rest
    for (const p of this.particles) if (!p.featured) this._drawParticle(ctx, p);
    for (const p of this.particles) if (p.featured)  this._drawParticle(ctx, p);

    // subtle film grain
    ctx.save();
    ctx.globalAlpha = 0.04;
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = this._grainPattern(ctx);
    ctx.fillRect(0,0,LOGW,LOGH);
    ctx.restore();

    if (P.vignette){
      const g = ctx.createRadialGradient(LOGW/2,LOGH/2,LOGH*0.35, LOGW/2,LOGH/2,LOGH*0.95);
      g.addColorStop(0,'rgba(0,0,0,0)');
      g.addColorStop(1,'rgba(0,0,0,0.55)');
      ctx.fillStyle = g;
      ctx.fillRect(0,0,LOGW,LOGH);
    }
  }

  // ---- hooks the app calls on every style ----
  onParam(key){
    if (key === 'density') this.ensureCount();
    else if (GEOMETRY_KEYS.has(key)) this.refresh();
  }
  status(){ return `on screen <b>${this.onScreenCount()}</b>`; }
}

// which params change spawn geometry vs. are read live at draw time
const GEOMETRY_KEYS = new Set(['timeOn','depth','spread','minSize','maxSize','tilt']);

const seconds = (set, P) => (set.length / Math.max(1,P.density)) * P.timeOn + P.timeOn;

export const drift = {
  id: 'drift',
  name: 'Drift',
  blurb: 'photos float down',
  // Tuned defaults (matches the look dialed in during design).
  defaults: {
    density: 3,        // photos drifting at once
    timeOn: 15,        // avg seconds a photo is on screen
    depth: 0.6,        // parallax strength (near = faster, far = slower)
    spread: 100,       // % of width used horizontally
    minSize: 50,       // smallest photo, % of frame height
    maxSize: 80,       // largest photo, % of frame height
    imgOpacity: 100,   // flat photo opacity %
    radius: 10,        // corner radius (px in logical space)
    shadow: 60,        // drop-shadow strength %
    fade: 12,          // edge fade-in/out zone, % of height
    tilt: 0,           // max random tilt in degrees
    bg: '#070708',     // background colour
    vignette: false,   // darkened edges
  },
  // Control schema -> the panel sliders/toggles are generated from this.
  controls: [
    { group: 'Motion' },
    { key: 'density',    label: 'Photos on screen at once', min: 1,  max: 16,  step: 1,    fmt: v => v },
    { key: 'timeOn',     label: 'Avg time on screen',       min: 3,  max: 25,  step: 0.5,  fmt: v => v.toFixed(1) + 's' },
    { key: 'depth',      label: 'Parallax depth',           min: 0,  max: 1,   step: 0.05, fmt: v => v.toFixed(2) },
    { key: 'spread',     label: 'Horizontal spread',        min: 20, max: 100, step: 1,    fmt: v => Math.round(v) + '%' },

    { group: 'Size & Look' },
    { key: 'minSize',    label: 'Min size',   min: 6, max: 100, step: 1, fmt: v => Math.round(v) + '%', notAbove: 'maxSize' },
    { key: 'maxSize',    label: 'Max size',   min: 6, max: 100, step: 1, fmt: v => Math.round(v) + '%', notBelow: 'minSize' },
    { key: 'imgOpacity', label: 'Photo opacity', min: 40, max: 100, step: 1, fmt: v => Math.round(v) + '%' },
    { key: 'radius',     label: 'Corner radius', min: 0, max: 48, step: 1, fmt: v => Math.round(v) + 'px' },
    { key: 'shadow',     label: 'Shadow',        min: 0, max: 100, step: 1, fmt: v => Math.round(v) + '%' },
    { key: 'fade',       label: 'Edge fade',     min: 0, max: 35, step: 1, fmt: v => Math.round(v) + '%' },
    { key: 'tilt',       label: 'Subtle tilt',   min: 0, max: 8,  step: 0.5, fmt: v => v + '°' },

    { group: 'Background' },
    { key: 'bg',       label: 'Background colour', type: 'color' },
    { key: 'vignette', label: 'Vignette',          type: 'toggle' },
  ],
  // what the ★ on a photo cycles through
  levels: ['★ always on top, large & slow'],
  create: opts => new DriftEngine(opts),
  // length of the video in seconds, and the note under it
  estimate: seconds,
  summary: (set, P) => `${set.length} photo${set.length!==1?'s':''}, each shown once · ${Math.round(P.density)} at a time`,
  // Export stops when the engine says it is done; this is only the safety cap.
  // +timeOn covers the staggered black-screen lead-in (photos drop in over ~timeOn).
  cap: (set, P) => (seconds(set, P) + P.timeOn) * 1.5,
};
