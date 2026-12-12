// What matters in a photo, so a crop never cuts it: the people (and animals) in it.
//
// findFocus(img) looks at one photo with two small models that run in the browser (vendor/mediapipe):
// an object detector for people and animals, and a face detector for close-ups. Nothing leaves the page.
// It answers { keep, must }, both boxes as [x0, y0, x1, y1] in 0..1 of the photo, or null:
//   keep = everyone, whole            a crop should hold all of it
//   must = their faces and heads      a crop may never cut into it
// A photo with nobody in it answers { keep: null, must: null }.
//
// The rest of the file is the arithmetic that uses those boxes: which shapes a photo may be cropped to
// (fitBox) and which part of it a crop shows (focusPan). A photo with no `focus` yet is treated exactly
// as before: cropped to fill, around its centre.

const HERE = new URL('../vendor/mediapipe/', import.meta.url).href;
const SUBJECTS = new Set(['person', 'dog', 'cat', 'horse', 'bird', 'cow', 'sheep', 'bear']);
// tuned on a real trip's photos (see docs/ARCHITECTURE.md, "What matters in a photo")
const PERSON_SCORE = 0.32, FACE_SCORE = 0.6, MIN_AREA = 0.0012;

let loading = null;
async function detectors(){
  if (!loading) loading = (async () => {
    const vision = await import(HERE + 'vision_bundle.mjs');
    const files = await vision.FilesetResolver.forVisionTasks(HERE + 'wasm');
    const make = async (Kind, model, extra) => {
      const options = delegate => ({ baseOptions: { modelAssetPath: HERE + model, delegate }, runningMode: 'IMAGE', ...extra });
      try { return await Kind.createFromOptions(files, options('GPU')); }
      catch (err){ return Kind.createFromOptions(files, options('CPU')); }
    };
    return {
      objects: await make(vision.ObjectDetector, 'efficientdet_lite2.tflite', { scoreThreshold: PERSON_SCORE, maxResults: 40 }),
      faces: await make(vision.FaceDetector, 'blaze_face_short_range.tflite', { minDetectionConfidence: FACE_SCORE }),
    };
  })();
  return loading;
}
export const focusAvailable = () => detectors().then(() => true, () => false);

const union = boxes => boxes.length ? boxes.reduce((u, b) => [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.max(u[2], b[2]), Math.max(u[3], b[3])]) : null;
const clamp01 = v => Math.max(0, Math.min(1, v));

// The whole photo, then four overlapping quarters of it: the models look at a small copy of what they are
// given, so people far away only show up when a part of the photo is looked at by itself.
const VIEWS = [[0, 0, 1, 1], [0, 0, 0.6, 0.6], [0.4, 0, 1, 0.6], [0, 0.4, 0.6, 1], [0.4, 0.4, 1, 1]];
const scratch = document.createElement('canvas');

export async function findFocus(img){
  const { objects, faces } = await detectors();
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const people = [], heads = [];
  for (const [vi, v] of VIEWS.entries()){
    const sw = (v[2] - v[0]) * iw, sh = (v[3] - v[1]) * ih, k = Math.min(1, 1024 / Math.max(sw, sh));
    scratch.width = Math.round(sw * k); scratch.height = Math.round(sh * k);
    scratch.getContext('2d').drawImage(img, v[0] * iw, v[1] * ih, sw, sh, 0, 0, scratch.width, scratch.height);
    // a box in this view, as a box in the whole photo
    const whole = b => [clamp01(v[0] + b.originX / scratch.width * (v[2] - v[0])), clamp01(v[1] + b.originY / scratch.height * (v[3] - v[1])),
      clamp01(v[0] + (b.originX + b.width) / scratch.width * (v[2] - v[0])), clamp01(v[1] + (b.originY + b.height) / scratch.height * (v[3] - v[1]))];
    for (const d of objects.detect(scratch).detections){
      const c = d.categories[0];
      if (!c || !SUBJECTS.has(c.categoryName) || !d.boundingBox) continue;
      const b = whole(d.boundingBox);
      if ((b[2] - b[0]) * (b[3] - b[1]) < MIN_AREA) continue;
      // a box that runs into the edge of a quarter is a person cut by the quarter, seen whole in another view
      if (vi && ((v[0] > 0 && b[0] - v[0] < 0.01) || (v[2] < 1 && v[2] - b[2] < 0.01) || (v[1] > 0 && b[1] - v[1] < 0.01) || (v[3] < 1 && v[3] - b[3] < 0.01))) continue;
      people.push(b);
      if (c.categoryName === 'person'){
        // the head: the top of the box, narrower than the shoulders. Only for someone standing (taller than wide).
        const w = b[2] - b[0], h = b[3] - b[1], tall = h * ih > w * iw * 1.15;
        heads.push(tall ? [b[0] + w * 0.15, b[1], b[2] - w * 0.15, b[1] + h * 0.24] : [b[0], b[1], b[2], b[1] + h * 0.5]);
      }
    }
    if (vi === 0) for (const d of faces.detect(scratch).detections){
      if (!d.boundingBox) continue;
      const b = whole(d.boundingBox), w = b[2] - b[0], h = b[3] - b[1];
      const face = [clamp01(b[0] - w * 0.15), clamp01(b[1] - h * 0.35), clamp01(b[2] + w * 0.15), clamp01(b[3] + h * 0.15)];   // with hair and chin
      heads.push(face); people.push(face);
    }
  }
  return { keep: union(people), must: union(heads) };
}

/* ---------------- using it ---------------- */
const CENTRE = [0.27, 0.27, 0.73, 0.73];      // a photo with nobody in it: the middle of it is what must stay
const pad = (b, m) => [clamp01(b[0] - m), clamp01(b[1] - m), clamp01(b[2] + m), clamp01(b[3] + m)];
const shapeOf = im => im.placeholder ? im.aspect : im.w / im.h;

// the narrowest and widest shape a crop of a photo can have and still hold a box of it
const shapes = (a, b) => [a * (b[2] - b[0]), a / (b[3] - b[1])];

// The box a photo should be drawn in, given the slot a page layout gave it. Usually the slot itself: the
// photo is cropped to fill it. But when filling it would cut into what matters, the box takes the nearest
// shape that does not, inside the slot, and the page's paper shows beside it.
//   - keeping everyone whole is preferred;
//   - if that would leave the box much smaller than its slot, bodies may be cut but never heads or faces.
export function fitBox(slot, im){
  const f = im.focus;
  if (!f) return slot;
  const a = shapeOf(im), r = slot.w / slot.h;
  const within = ([lo, hi]) => Math.min(hi, Math.max(lo, r));
  const whole = shapes(a, pad(f.keep || CENTRE, 0.025));
  let want = within(whole);
  if (f.must && (want > r ? r / want : want / r) < 0.72) want = within(shapes(a, pad(f.must, 0.035)));
  if (Math.abs(want - r) < 0.012) return slot;
  const w = want < r ? slot.h * want : slot.w, h = want < r ? slot.h : slot.w / want;
  return { x: slot.x + (slot.w - w) / 2, y: slot.y + (slot.h - h) / 2, w, h };
}
// how much of its slot a photo would leave as paper (0 = fills it), for choosing between layouts
export function paperLeft(slot, im){
  const b = fitBox(slot, im);
  return b === slot ? 0 : 1 - (b.w * b.h) / (slot.w * slot.h);
}

// Which part of a photo a crop shows: panX, panY in -1..1 as drawCover takes them (0 = the middle).
// The window is put around the people, never cutting into heads if it can hold them, and as much of
// everyone as fits. `shape` is the box's width / height, `zoom` >= 1 as in drawCover.
export function focusPan(im, shape, zoom = 1){
  const f = im.focus;
  if (!f || !f.keep) return null;
  const a = shapeOf(im);
  const lw = (a > shape ? shape / a : 1) / zoom, lh = (a > shape ? 1 : a / shape) / zoom;      // the window, as a share of the photo
  const along = (len, k0, k1, m0, m1) => {
    if (len >= 1) return 0;
    let s = (k0 + k1) / 2 - len / 2;                        // around everyone
    if (k1 - k0 <= len) s = Math.max(k1 - len, Math.min(k0, s));            // all of them fit: hold them all
    if (m1 - m0 <= len) s = Math.max(m1 - len, Math.min(m0, s));            // heads fit: never cut them
    else s = (m0 + m1) / 2 - len / 2;
    s = Math.max(0, Math.min(1 - len, s));
    return s / ((1 - len) / 2) - 1;
  };
  const m = f.must || f.keep;
  return [along(lw, f.keep[0], f.keep[2], m[0], m[2]), along(lh, f.keep[1], f.keep[3], m[1], m[3])];
}
