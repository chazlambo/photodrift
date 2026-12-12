import { focusPan } from './focus.js';
// Drawing helpers shared by every style.

// Small seedable RNG so a preview or export is reproducible.
export function mulberry32(a){
  return function(){
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export function clamp(v,a,b){ return v < a ? a : v > b ? b : v; }

export function roundRectPath(ctx,x,y,w,h,r){
  r = Math.max(0, Math.min(r, w/2, h/2));
  if (ctx.roundRect){ ctx.beginPath(); ctx.roundRect(x,y,w,h,r); return; }
  ctx.beginPath();
  ctx.moveTo(x+r,y);
  ctx.arcTo(x+w,y,x+w,y+h,r);
  ctx.arcTo(x+w,y+h,x,y+h,r);
  ctx.arcTo(x,y+h,x,y,r);
  ctx.arcTo(x,y,x+w,y,r);
  ctx.closePath();
}

// Width / height of a photo or placeholder.
export function aspectOf(item){
  return item.placeholder ? item.aspect : (item.w / item.h) || 1.5;
}

// Draw an image with object-fit: cover into (dx,dy,dw,dh). `zoom` >= 1 magnifies
// the picture inside the box; panX / panY (-1..1) choose which part stays in view.
export function drawCover(ctx,img,dx,dy,dw,dh,zoom = 1,panX = 0,panY = 0){
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const ir = iw/ih, dr = dw/dh;
  let sw,sh;
  if (ir > dr){ sh = ih; sw = ih*dr; } else { sw = iw; sh = iw/dr; }
  sw /= zoom; sh /= zoom;
  const sx = (iw-sw)/2 * (1 + clamp(panX,-1,1));
  const sy = (ih-sh)/2 * (1 + clamp(panY,-1,1));
  ctx.drawImage(img, sx,sy,sw,sh, dx,dy,dw,dh);
}

// Paint a photo (or its numbered placeholder tile) filling the box. The caller
// sets the clip, alpha and any transform.
export function drawItem(ctx,item,x,y,w,h,zoom = 1,panX = 0,panY = 0){
  if (item.placeholder){
    const grad = ctx.createLinearGradient(x,y,x+w,y+h);
    grad.addColorStop(0, item.c[0]); grad.addColorStop(1, item.c[1]);
    ctx.fillStyle = grad;
    ctx.fillRect(x,y,w,h);
    ctx.save();
    ctx.globalAlpha *= 0.5;
    ctx.fillStyle = '#fff';
    ctx.font = `${Math.round(Math.min(w,h)*0.2)}px "DM Mono", monospace`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(item.n).padStart(2,'0'), x + w/2, y + h/2);
    ctx.restore();
  } else if (item.imgEl){
    // a photo that has been looked at (js/focus.js) is cropped around its people, not its middle
    const pan = focusPan(item, w / h, zoom);
    drawCover(ctx, item.imgEl, x,y,w,h, zoom, pan ? pan[0] : panX, pan ? pan[1] : panY);
  }
}

export function shuffled(arr, rng){
  const a = arr.slice();
  for (let i=a.length-1;i>0;i--){ const j = Math.floor(rng()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; }
  return a;
}

// Standard easing curves, t in 0..1.
export const ease = {
  inOut: t => t < 0.5 ? 2*t*t : 1 - Math.pow(-2*t + 2, 2)/2,
  out:   t => 1 - Math.pow(1 - t, 3),
  in:    t => t*t*t,
};
