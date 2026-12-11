import { LOGW, LOGH } from '../config.js';
import { mulberry32, clamp, roundRectPath, aspectOf, drawItem, shuffled, ease } from '../draw.js';
import { lookDistance } from '../photoinfo.js';

// The Magazine style: pages of photo collages on pale paper, modelled on the
// Magazine theme in Apple Photos' slideshows. Measured from screen recordings of
// that theme (macOS 12), at 1280x720:
//   - paper is rgb(236,238,235); a 16 px margin and 14-16 px gaps between photos
//   - each page holds 1 to 6 photos, cropped to fill fixed boxes, and does not move
//   - a page change: the old page fades to paper as a whole (~0.4 s) while the new
//     photos fade in one at a time in reading order, ~0.2 s apart, each with a soft
//     shadow under it while it appears
//   - a lone portrait photo sits at the left at full height with the rest left blank
//   - the title is bold white capitals, right-aligned at the bottom right of page one
// "Original" layouts reproduce that. "Fit photos" keeps the same page shapes but
// sizes the boxes from the photos' own proportions, so far less is cropped away.

// ---- page shapes ---------------------------------------------------------
// A shape is a tree: H = boxes side by side, V = boxes stacked; a number is the
// n-th photo of the page. `w` are the Original proportions of the children.
const H = (c, w) => ({ d: 'h', c, w });
const V = (c, w) => ({ d: 'v', c, w });
const SHAPES = {
  1: [0],
  2: [H([0,1],[1,1]), H([0,1],[0.38,0.62]), H([0,1],[0.62,0.38]), V([0,1],[1,1])],
  3: [H([0,V([1,2])],[0.62,0.38]), H([V([0,1]),2],[0.38,0.62]), H([0,1,2],[0.37,0.37,0.26]),
      V([0,H([1,2])],[0.58,0.42]), V([H([0,1]),2],[0.42,0.58])],
  4: [H([0,V([1,2,3])],[0.73,0.27]), H([0,V([H([1,2]),3])],[0.52,0.48]), H([V([0,1]),V([2,3])],[1,1]),
      V([H([0,1]),H([2,3])],[1,1]), H([V([0,1,2]),3],[0.27,0.73]), H([0,1,V([2,3])],[0.37,0.37,0.26]),
      V([0,H([1,2,3])],[0.62,0.38])],
  5: [V([H([0,1,2]),H([3,4])],[1,1]), H([0,V([H([1,2]),H([3,4])])],[0.5,0.5]), H([V([0,1]),2,V([3,4])],[0.27,0.46,0.27]),
      V([H([0,1]),H([2,3,4])],[1,1]), H([0,1,V([2,3,4])],[0.38,0.38,0.24]), H([V([0,1]),V([2,3,4])],[0.58,0.42]),
      V([0,H([1,2,3,4])],[0.64,0.36])],
  6: [V([H([0,1,2,3]),H([4,5])],[0.37,0.63]), V([H([0,1,2]),H([3,4,5])],[1,1]), H([V([0,1]),2,V([3,4,5])],[0.3,0.44,0.26]),
      V([H([0,1]),H([2,3,4,5])],[0.63,0.37]), H([V([0,1,2]),V([3,4,5])],[1,1]), H([0,V([H([1,2]),H([3,4]),5])],[0.5,0.5])],
};

// Proportion (width / height) a tree wants so that no photo is cropped.
function treeAspect(node, a){
  if (typeof node === 'number') return a[node];
  const parts = node.c.map(c => treeAspect(c, a));
  return node.d === 'h' ? parts.reduce((s,v) => s + v, 0) : 1 / parts.reduce((s,v) => s + 1/v, 0);
}

// Lay a tree out in a rectangle. fit = size children from the photos' proportions.
function layout(node, x, y, w, h, gap, a, fit, out){
  if (typeof node === 'number'){ out[node] = { x, y, w, h }; return; }
  const k = node.c.length;
  let share;
  if (fit){
    const parts = node.c.map(c => treeAspect(c, a));
    share = node.d === 'h' ? parts : parts.map(v => 1/v);
  } else share = node.w || node.c.map(() => 1);
  let sum = share.reduce((s,v) => s + v, 0);
  // nothing narrower than a sliver: keep every box at least 45% of an even split
  const floor = 0.45 / k;
  share = share.map(v => Math.max(v / sum, floor));
  sum = share.reduce((s,v) => s + v, 0);
  const room = (node.d === 'h' ? w : h) - gap * (k - 1);
  let at = node.d === 'h' ? x : y;
  node.c.forEach((c, i) => {
    const size = room * share[i] / sum;
    if (node.d === 'h') layout(c, at, y, size, h, gap, a, fit, out);
    else layout(c, x, at, w, size, gap, a, fit, out);
    at += size + gap;
  });
}

// How much of each photo a set of boxes cuts away (0 = nothing, 1 = everything).
function cropLoss(cells, a){
  let total = 0, worst = 0;
  cells.forEach((c, i) => {
    const r = (c.w / c.h) / a[i];
    const loss = 1 - Math.min(r, 1/r);
    total += loss; if (loss > worst) worst = loss;
  });
  return total / cells.length * 0.6 + worst * 0.4;
}

class MagazineEngine {
  // params: live params object (preview) or a snapshot (export)
  // getSet: () => array of photos; finite: true for export (plays once, then ends)
  constructor({ params, getSet, finite = false, seed = 1 }){
    this.P = params;
    this.getSet = getSet;
    this.finite = finite;
    this.seed = seed;
    this.t = 0;
    this.build();
  }

  reset(){ this.t = 0; this.build(); }
  rebuildOrder(){ this.build(); }
  refresh(){ this.build(); }
  onParam(key){ if (LAYOUT_KEYS.has(key)) this.build(); }

  // ---- pages: which photos go together, and where each sits ----
  build(){
    const P = this.P, set = this.getSet();
    // the same seed gives the same pages, so nudging the gap does not reshuffle everything
    const rng = mulberry32((this.seed + Math.round(P.variation || 0) * 7919) | 0);
    let ids = set.map((_, i) => i);
    if (P.order === 'shuffle') ids = shuffled(ids, rng);

    const lo = clamp(Math.round(Math.min(P.minPer, P.maxPer)), 1, 6);
    const hi = clamp(Math.round(Math.max(P.minPer, P.maxPer)), lo, 6);
    const mixed = P.order === 'shuffle';                 // neighbours mean nothing when shuffled
    const lvl = k => set[ids[k]].level || 0;             // 0 plain, 1 biggest spot, 2 half page, 3 full page

    // How good a place to turn the page is the gap after photo k? Best between two
    // moments, then between two scenes, then where the look changes most.
    const breakScore = k => {
      if (k + 1 >= ids.length) return 3;
      const A = set[ids[k]], B = set[ids[k + 1]];
      if (mixed) return 0;
      if (A.moment != null && B.moment != null && A.moment !== B.moment) return 4;
      let v = lookDistance(A, B) * 1.2;
      if (A.scene != null && B.scene != null && A.scene !== B.scene) v += 1.8;      // between two scenes
      if (A.time && B.time) v += Math.min(0.6, Math.abs(B.time - A.time) / 1000000);
      return v;
    };
    // what it costs to put photos k and k+1 on the same page
    const together = k => {
      const A = set[ids[k]], B = set[ids[k + 1]];
      if (mixed || A.moment == null || B.moment == null) return 0;
      if (A.moment !== B.moment) return 2;
      return A.scene !== B.scene ? 0.25 + lookDistance(A, B) * 0.5 : 0;
    };

    // groups: {ids, kind} where kind is 'full', 'half' or 'page'
    const groups = [];
    let i = 0, last = 0;
    while (i < ids.length){
      if (lvl(i) === 3){ groups.push({ ids: [ids[i]], kind: 'full' }); i++; last = 1; continue; }
      if (lvl(i) === 2){
        // a half-page photo shares its page with up to three plain ones that follow it
        let room = 0;
        while (room < Math.min(3, hi - 1) && i + 1 + room < ids.length && lvl(i + 1 + room) < 2) room++;
        let take = room ? 1 : 0, top = -1e9;
        for (let c = 1; c <= room; c++){
          const v = breakScore(i + c) + rng() * 0.8;
          if (v > top){ top = v; take = c; }
        }
        groups.push({ ids: ids.slice(i, i + 1 + take), kind: take ? 'half' : 'full' });
        i += 1 + take; last = 1 + take; continue;
      }
      // plain photos up to the next half- or full-page one
      let run = 0; while (i + run < ids.length && lvl(i + run) < 2) run++;
      let n;
      if (run <= hi && (run <= lo || run - lo < lo)) n = Math.min(run, hi);
      else {
        let top = -1e9; n = Math.min(hi, run);
        for (let c = lo; c <= Math.min(hi, run); c++){
          if (run - c !== 0 && run - c < lo) continue;            // never strand fewer than `lo`
          let v = breakScore(i + c - 1) + rng() * (mixed ? 1 : 0.7);
          if (c === last) v -= 0.6;                               // not the same count twice running
          for (let k = i; k < i + c - 1; k++) v -= together(k);  // keep a page to one moment, and to like photos
          if (v > top){ top = v; n = c; }
        }
      }
      groups.push({ ids: ids.slice(i, i + n), kind: 'page' });
      i += n; last = n;
    }

    const m = P.margin, g = P.gap;
    const area = { x: m, y: m, w: LOGW - 2*m, h: LOGH - 2*m };
    const fit = P.layouts === 'fit';
    let prevShape = -1, halves = 0;
    // try every shape (and, when fitting, a few orders of the photos) and keep the best
    const arrange = (items, rect) => {
      const a = items.map(aspectOf), n = items.length;
      if (n === 1) return { items, cells: [{ ...rect }] };
      let best = null;
      SHAPES[n].forEach((shape, si) => {
        const orders = [items.map((_, k) => k)];
        if (fit) for (let r = 1; r < n; r++) orders.push(orders[0].map(k => (k + r) % n));
        for (const order of orders){
          const aa = order.map(k => a[k]);
          const cells = []; layout(shape, rect.x, rect.y, rect.w, rect.h, g, aa, fit, cells);
          let cost = fit ? cropLoss(cells, aa) : cropLoss(cells, aa) * 0.5;
          if (si === prevShape) cost += 0.12;                       // variety from page to page
          if (order[0] !== 0) cost += 0.03;                         // prefer the given order
          const areas = cells.map(c => c.w * c.h), big = Math.max(...areas);
          const least = Math.min(...areas) / (rect.w * rect.h);     // no postage stamps
          if (least < 0.07) cost += (0.07 - least) * 6;
          order.forEach((k, pos) => {                               // a starred photo gets the biggest box
            if (items[k].level === 1 && areas[pos] < big * 0.98) cost += 0.5;
          });
          cost += rng() * (fit ? 0.03 : 0.25);
          if (!best || cost < best.cost) best = { cost, cells, order, si };
        }
      });
      prevShape = best.si;
      return { items: best.order.map(k => items[k]), cells: best.cells };
    };
    this.pages = groups.map((group, pi) => {
      const items = group.ids.map(id => set[id]);
      if (group.kind === 'full' && items[0].level >= 2) return { items, cells: [{ ...area }], n: pi };
      if (items.length === 1) return { items, cells: [this.single(area, aspectOf(items[0]), fit)], n: pi };
      if (group.kind === 'half'){
        // the chosen photo fills one half; a very wide one takes the top or bottom half
        const wide = aspectOf(items[0]) > 2.3, first = halves++ % 2 === 0;
        const half = wide ? { w: area.w, h: (area.h - g) / 2 } : { w: (area.w - g) / 2, h: area.h };
        const mine = { x: area.x + (!wide && !first ? half.w + g : 0), y: area.y + (wide && !first ? half.h + g : 0), ...half };
        const rest = { x: area.x + (!wide && first ? half.w + g : 0), y: area.y + (wide && first ? half.h + g : 0), ...half };
        const others = arrange(items.slice(1), rest);
        return { items: [items[0], ...others.items], cells: [mine, ...others.cells], n: pi };
      }
      return { ...arrange(items, area), n: pi };
    });

    // reveal order = reading order: rows from the top, each from the left
    for (const page of this.pages){
      const idx = page.cells.map((_, k) => k).sort((p, q) => {
        const A = page.cells[p], B = page.cells[q];
        return Math.abs(A.y - B.y) > 40 ? A.y - B.y : A.x - B.x;
      });
      page.rank = []; idx.forEach((k, r) => { page.rank[k] = r; });
      // slow zoom: alternate in and out, drifting toward a corner
      page.move = page.cells.map((_, k) => ({ zin: (k + page.n) % 2 === 0, px: rng()*2 - 1, py: rng()*2 - 1 }));
    }
    this.schedule();
  }

  // One photo on a page. Original: full height at its own shape, at the left, the
  // rest of the page left as paper. Fit: the same, but centred.
  single(area, a, fit){
    let w = area.h * a, h = area.h;
    if (w > area.w){ w = area.w; h = Math.min(area.h, fit ? w / a : area.h); }
    const x = fit ? area.x + (area.w - w)/2 : area.x;
    return { x, y: area.y + (area.h - h)/2, w, h };
  }

  // ---- time ----
  // When each page begins. Without a song every page lasts `pageTime`. With one,
  // pages can change on its beats and the show can be stretched to its length.
  schedule(){
    const P = this.P, n = this.pages.length;
    const song = P.song && P.song.beats && P.song.beats.length > 8 ? P.song : null;
    let T = Math.max(1.5, P.pageTime);
    if (P.song && P.fitSong && n) T = Math.max(1.5, (P.song.duration - this.endFade) / n);
    this.stagger = 0;
    this.starts = [];
    if (song && P.beatSync && n > 1){
      const per = song.period;
      let step = Math.max(1, Math.round(T / per));                  // beats per page
      if (step >= 7) step = Math.round(step / 4) * 4; else if (step >= 3) step = Math.round(step / 2) * 2;
      // beat k of the song, carried on at the same spacing once the detected beats run out
      const beat = k => k < song.beats.length ? song.beats[k] : song.beats[song.beats.length - 1] + (k - song.beats.length + 1) * per;
      // the first change: the first bar line at least most of a page in
      let k = song.bar || 0;
      while (beat(k) < Math.max(2, step * per * 0.7)) k += step >= 4 ? 4 : 1;
      // a photo is half faded in 0.4 s after its page begins, so begin that much before the beat
      this.starts.push(0);
      for (let pg = 1; pg < n; pg++, k += step) this.starts.push(beat(k) - 0.4);
      this.endAt = beat(k) - 0.4;
      // photos land on half beats (quarter beats when the song is slow)
      this.stagger = per / 2 > 0.4 ? per / 4 : per / 2 < 0.13 ? per : per / 2;
    } else {
      for (let pg = 0; pg < n; pg++) this.starts.push(pg * T);
      this.endAt = n * T;
    }
    if (P.song && P.fitSong && n) this.endAt = Math.max(this.endAt, P.song.duration - this.endFade);
  }
  get endFade(){ return 1.2; }
  duration(){ return this.endAt + (this.finite ? this.endFade : 0); }
  pageAt(t){
    let i = 0;
    while (i + 1 < this.starts.length && this.starts[i + 1] <= t) i++;
    return i;
  }
  lengthOf(i){ return (i + 1 < this.starts.length ? this.starts[i + 1] : this.endAt) - this.starts[i]; }
  step(dt){
    this.t += dt;
    if (!this.finite && this.endAt > 0) this.t %= this.endAt;
  }
  allDone(){ return this.finite && this.t >= this.duration(); }
  status(){
    const n = this.pages.length;
    return `page <b>${n ? this.pageAt(this.t) + 1 : 0}</b> of ${n}`;
  }

  // ---- drawing ----
  draw(ctx){
    const P = this.P, pages = this.pages;
    ctx.globalAlpha = 1;
    ctx.fillStyle = P.paper;
    ctx.fillRect(0, 0, LOGW, LOGH);
    if (!pages.length) return;

    const i = this.pageAt(this.t);
    const local = this.t - this.starts[i];              // seconds into this page
    const OUT = 0.45;                                   // old page leaving
    const pi = i > 0 ? i - 1 : (this.finite ? -1 : pages.length - 1);
    if (pi >= 0 && local < OUT && pages.length > 1) this.drawPage(ctx, pages[pi], this.lengthOf(pi) + local, local / OUT);
    this.drawPage(ctx, pages[i], local, -1);

    if (this.finite){                                   // close on black
      const left = this.duration() - this.t;
      if (left < this.endFade){
        ctx.globalAlpha = clamp(1 - left / this.endFade, 0, 1);
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, LOGW, LOGH);
        ctx.globalAlpha = 1;
      }
    }
  }

  // age: seconds since this page began. leaving: -1 while it is the current page,
  // else 0..1 through its exit.
  drawPage(ctx, page, age, leaving){
    const P = this.P, n = page.cells.length, T = this.lengthOf(page.n);
    const stagger = this.stagger || Math.min(0.22, 1.3 / n), each = 0.55, first = 0.18;
    const dir = page.n % 2 ? -1 : 1;
    let pageAlpha = 1, shiftX = 0, shiftY = 0;
    if (leaving >= 0){
      const e = ease.inOut(clamp(leaving, 0, 1));
      if (P.change === 'slide'){ shiftX = -dir * e * LOGW * 0.25; pageAlpha = 1 - e; }
      else if (P.change === 'rise'){ shiftY = -e * 30; pageAlpha = 1 - e; }
      else pageAlpha = 1 - e;
    }
    for (let k = 0; k < n; k++){
      const c = page.cells[k];
      const p = clamp((age - first - page.rank[k] * stagger) / each, 0, 1);   // 0..1 arrival
      if (p <= 0) continue;
      let alpha = ease.inOut(p) * pageAlpha, x = c.x + shiftX, y = c.y + shiftY;
      if (leaving < 0 && p < 1){
        const e = ease.out(p);
        if (P.change === 'slide') x += dir * (1 - e) * 220;
        else if (P.change === 'rise') y += (1 - e) * 46;
      }
      if (alpha <= 0.002) continue;

      // the soft shadow a photo has under it while it lands
      if (leaving < 0 && p < 1){
        ctx.save();
        ctx.globalAlpha = Math.sin(Math.PI * p) * 0.5;
        ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 34; ctx.shadowOffsetY = 12;
        roundRectPath(ctx, x, y, c.w, c.h, P.radius);
        ctx.fillStyle = P.paper; ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      roundRectPath(ctx, x, y, c.w, c.h, P.radius);
      ctx.clip();
      let zoom = 1, px = 0, py = 0;
      if (P.zoom > 0){
        const life = clamp(age / (T + 0.45), 0, 1), mv = page.move[k], amt = P.zoom / 100;
        zoom = 1 + amt * (mv.zin ? life : 1 - life);
        px = mv.px; py = mv.py;
      }
      drawItem(ctx, page.items[k], x, y, c.w, c.h, zoom, px, py);
      ctx.restore();
    }
    if (page.n === 0 && P.title.trim()) this.drawTitle(ctx, page, age, pageAlpha, shiftX, shiftY);
  }

  // Bold capitals at the bottom right of the first page's biggest photo.
  drawTitle(ctx, page, age, pageAlpha, shiftX, shiftY){
    const P = this.P, n = page.cells.length;
    const appear = clamp((age - 0.18 - (this.stagger || Math.min(0.22, 1.3 / n)) * n - 0.2) / 0.7, 0, 1);
    if (appear <= 0) return;
    let host = page.cells[0];
    for (const c of page.cells){
      if (c.w * c.h > host.w * host.h * 1.02 || (Math.abs(c.w * c.h - host.w * host.h) < host.w * host.h * 0.02 && c.x + c.y > host.x + host.y)) host = c;
    }
    let size = LOGH * P.titleSize / 100;
    const pad = size * 0.42, maxW = host.w - pad * 2;
    const words = P.title.trim().toUpperCase().split(/\s+/);
    const setFont = () => { ctx.font = `800 ${size}px "Bricolage Grotesque", "Avenir Next", "Helvetica Neue", Arial, sans-serif`; };
    let lines;
    for (let tries = 0; tries < 8; tries++){
      setFont();
      lines = []; let line = '';
      for (const w of words){
        const next = line ? line + ' ' + w : w;
        if (line && ctx.measureText(next).width > maxW){ lines.push(line); line = w; } else line = next;
      }
      lines.push(line);
      const widest = Math.max(...lines.map(l => ctx.measureText(l).width));
      if (widest <= maxW && lines.length * size <= host.h * 0.6) break;
      size *= 0.86;
    }
    ctx.save();
    setFont();
    ctx.globalAlpha = ease.inOut(appear) * pageAlpha;
    ctx.textAlign = P.titleSide === 'left' ? 'left' : 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.38)'; ctx.shadowBlur = size * 0.35; ctx.shadowOffsetY = size * 0.04;
    const tx = (P.titleSide === 'left' ? host.x + pad : host.x + host.w - pad) + shiftX;
    lines.forEach((l, li) => {
      ctx.fillText(l, tx, host.y + host.h - pad * 0.9 - (lines.length - 1 - li) * size * 0.98 + shiftY);
    });
    ctx.restore();
  }
}

// params that change which photos share a page or where the boxes are
const LAYOUT_KEYS = new Set(['minPer','maxPer','layouts','margin','gap','variation','pageTime','song','beatSync','fitSong']);

function measure(set, P){
  const e = new MagazineEngine({ params: P, getSet: () => set, finite: true, seed: 1 });
  return { pages: e.pages.length, seconds: e.duration() };
}

export const magazine = {
  id: 'magazine',
  name: 'Magazine',
  blurb: 'collage pages',
  seed: 1,                // fixed, so the export has the same pages as the preview; 'variation' re-rolls
  defaults: {
    minPer: 2,            // fewest photos on a page
    maxPer: 6,            // most photos on a page
    pageTime: 5.5,        // seconds per page, page change included
    layouts: 'fit',       // 'original' = the theme's fixed boxes | 'fit' = sized to the photos
    variation: 1,         // re-rolls the choice of layouts
    change: 'fade',       // 'fade' (the original) | 'slide' | 'rise'
    zoom: 0,              // slow zoom inside each photo, % (0 = still, as in the original)
    title: '',            // shown on the first page
    titleSize: 8,         // % of frame height
    titleSide: 'right',
    paper: '#eceeeb',     // page colour
    margin: 24,           // edge of the page to the photos (px in logical space)
    gap: 22,              // between photos
    radius: 0,            // corner radius
  },
  controls: [
    { group: 'Pages' },
    { key: 'minPer',   label: 'Fewest photos on a page', min: 1, max: 6, step: 1, fmt: v => v, notAbove: 'maxPer' },
    { key: 'maxPer',   label: 'Most photos on a page',   min: 1, max: 6, step: 1, fmt: v => v, notBelow: 'minPer' },
    { key: 'pageTime', label: 'Time per page',           min: 2, max: 12, step: 0.25, fmt: v => v.toFixed(2).replace(/0$/, '') + 's' },
    { key: 'layouts',  label: 'Layouts', type: 'seg', options: [['original','Original'],['fit','Fit photos']] },
    { key: 'variation', label: 'Layout variation', min: 1, max: 30, step: 1, fmt: v => '#' + v },

    { group: 'Motion' },
    { key: 'change', label: 'Page change', type: 'seg', options: [['fade','Fade'],['slide','Slide'],['rise','Rise']] },
    { key: 'zoom',   label: 'Slow zoom inside photos', min: 0, max: 15, step: 1, fmt: v => v ? Math.round(v) + '%' : 'off' },

    { group: 'Title' },
    { key: 'title',     label: 'Title on the first page', type: 'text', placeholder: 'e.g. OPUS 2026' },
    { key: 'titleSize', label: 'Title size', min: 4, max: 16, step: 0.5, fmt: v => v + '%' },
    { key: 'titleSide', label: 'Title side', type: 'seg', options: [['left','Left'],['right','Right']] },

    { group: 'Paper' },
    { key: 'paper',  label: 'Paper colour', type: 'color' },
    { key: 'margin', label: 'Page margin',   min: 0, max: 80, step: 1, fmt: v => Math.round(v) + 'px' },
    { key: 'gap',    label: 'Gap between photos', min: 0, max: 60, step: 1, fmt: v => Math.round(v) + 'px' },
    { key: 'radius', label: 'Corner radius', min: 0, max: 40, step: 1, fmt: v => Math.round(v) + 'px' },
  ],
  // what the ★ on a photo cycles through (level 1, 2, 3)
  levels: ['★ biggest spot on its page', '½ half the page', '▣ the whole page'],
  create: opts => new MagazineEngine(opts),
  estimate: (set, P) => measure(set, P).seconds,
  summary: (set, P) => { const m = measure(set, P); return `${set.length} photo${set.length!==1?'s':''} on ${m.pages} page${m.pages!==1?'s':''} · about ${(m.seconds / Math.max(1, m.pages)).toFixed(1)}s each`; },
  cap: (set, P) => measure(set, P).seconds + 2,
};
