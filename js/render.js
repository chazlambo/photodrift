import { LOGW, LOGH } from './config.js';

// Two ways to make the MP4, tried in this order:
//   1. WebCodecs: the browser's own H.264 encoder (usually the graphics card) and a small muxer.
//      Many times faster, nothing to download, frames never pile up in memory.
//   2. ffmpeg.wasm: works everywhere, slow. Used when the browser has no H.264 or AAC encoder.
// Both draw the same frames from the same engine, so the picture is the same either way.

// Single-thread core: no SharedArrayBuffer / cross-origin-isolation needed,
// so this works on plain static hosting (GitHub Pages). The ~30 MB core stays on
// a CDN (jsdelivr → unpkg fallback). The worker that imports it is vendored
// locally (see below), so it's same-origin and can importScripts these CDN URLs
// over CORS (jsdelivr/unpkg both send Access-Control-Allow-Origin: *).
const CORE_BASES = [
  'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd',
  'https://unpkg.com/@ffmpeg/core@0.12.10/dist/umd',
];

let ffmpeg = null;
let cancelFlag = false;

export function cancelRender(){ cancelFlag = true; }

// vendor/ffmpeg/ffmpeg.js (loaded by index.html) sets window.FFmpegWASM.
// We host @ffmpeg/ffmpeg's tiny shim + worker chunk ourselves on purpose:
//  - the FFmpeg class spawns its worker (814.ffmpeg.js) relative to where ffmpeg.js
//    loaded from; from a CDN that's a cross-origin Worker, which browsers forbid.
//    Vendored, the worker is same-origin and Just Works — no blob/classWorkerURL.
//  - we also avoid @ffmpeg/util entirely: its UMD bundle is mis-built (runs a
//    CommonJS require()/exports factory in the browser branch and throws), so it
//    never sets window.FFmpegUtil.
async function waitForGlobals(timeoutMs = 8000){
  const start = performance.now();
  while (!window.FFmpegWASM){
    if (performance.now() - start > timeoutMs){
      throw new Error('ffmpeg.wasm didn\'t load: window.FFmpegWASM missing (vendor/ffmpeg/ffmpeg.js failed to load).');
    }
    await new Promise(r => setTimeout(r, 100));
  }
}

function canvasToJpeg(canvas, quality){
  return new Promise((resolve,reject)=>{
    canvas.toBlob(b => b ? resolve(b) : reject(new Error('toBlob failed')), 'image/jpeg', quality);
  });
}

async function loadFFmpeg(onLog){
  if (ffmpeg && ffmpeg.loaded) return ffmpeg;
  await waitForGlobals();
  const { FFmpeg } = window.FFmpegWASM;

  // Try each CDN base in turn. A fresh FFmpeg instance per attempt so a failed
  // load doesn't leave a half-dead worker behind.
  let lastErr;
  for (const base of CORE_BASES){
    const inst = new FFmpeg();
    if (onLog) inst.on('log', ({ message }) => onLog(message));
    try {
      await inst.load({
        coreURL: `${base}/ffmpeg-core.js`,
        wasmURL: `${base}/ffmpeg-core.wasm`,
      });
      ffmpeg = inst;
      return ffmpeg;
    } catch (e){
      lastErr = e;
      try { inst.terminate?.(); } catch { /* ignore */ }
    }
  }
  throw new Error(`Couldn't load the ffmpeg core from any CDN: ${lastErr?.message || lastErr}`);
}

// A pause that lets the page repaint. setTimeout is slowed to once a second in a tab that is not in
// front, which would stretch an export to hours; a message channel is not.
const chan = new MessageChannel();
const waiting = [];
chan.port1.onmessage = () => { const r = waiting.shift(); if (r) r(); };
const breathe = () => new Promise(r => { waiting.push(r); chan.port2.postMessage(0); });

/**
 * Render an MP4 entirely in-browser.
 * @param {object} style  the slideshow style (js/styles/), which makes the engine
 * @param {object} params  snapshot of the look settings
 * @param {function} getSet  returns the current image set
 * @param {function} onProgress  (0..1, phaseLabel)
 * @param {object|object[]} [song]  { bytes: Uint8Array, ext, use } or a list of them, played one after
 *   another under the video and faded out at the end; `use` = seconds of that song to play (all of it if not given)
 * @returns {Promise<Blob>} an MP4 blob
 */
export async function renderMP4(style, params, getSet, onProgress, song){
  cancelFlag = false;
  const fps = params.fps || 30;
  const P = { ...params };
  // The frame loop stops when the engine says it is done; the style's cap is only
  // a safety net, so a larger one never wastes frames.
  const songs = !song ? [] : Array.isArray(song) ? song : [song];
  const job = { style, P, getSet, onProgress, song: songs, fps, maxFrames: Math.ceil(style.cap(getSet(), P) * fps) };
  const fast = !params.slowExport && await fastConfig(fps, songs.length > 0);
  if (fast){
    try { return await renderFast(job, fast); }
    catch (err){
      if (err && err.message === 'cancelled') throw err;
      console.warn('The fast export failed; using ffmpeg instead.', err);
    }
  }
  return renderSlow(job);
}

// which export the next renderMP4 would use: 'fast' or 'slow' (for the note under the button)
export async function exportKind(fps = 30, withSong = false){ return (await fastConfig(fps, withSong)) ? 'fast' : 'slow'; }

// a style with a fixed seed (Magazine) exports exactly the pages the preview shows
const engineFor = job => job.style.create({ params: job.P, getSet: job.getSet, finite: true, seed: job.style.seed || (Date.now() & 0xffffff) || 1 });
function stage(){
  const canvas = document.createElement('canvas');
  canvas.width = LOGW; canvas.height = LOGH;
  return { canvas, ctx: canvas.getContext('2d') };
}

/* ---------------- 1. WebCodecs ---------------- */
const AUDIO = { codec: 'mp4a.40.2', numberOfChannels: 2, bitrate: 192000 };
async function fastConfig(fps, withSong){
  try {
    if (!('VideoEncoder' in window) || !('VideoFrame' in window)) return null;
    if (withSong && !('AudioEncoder' in window)) return null;
    // High, then Main, then Baseline, all at level 4.2 (1080p up to 60 fps)
    for (const codec of ['avc1.64002a', 'avc1.4d002a', 'avc1.42002a']){
      const cfg = { codec, width: LOGW, height: LOGH, framerate: fps, bitrate: 12e6, bitrateMode: 'variable', latencyMode: 'quality', avc: { format: 'avc' } };
      if ((await VideoEncoder.isConfigSupported(cfg)).supported) return cfg;
    }
  } catch (e){ /* no fast path */ }
  return null;
}

async function renderFast(job, config){
  const { onProgress, fps, maxFrames, song } = job;
  onProgress(0.01, 'Preparing…');
  const { Muxer, ArrayBufferTarget } = await import('../vendor/mp4-muxer/mp4-muxer.mjs');

  // the song first: if it cannot be decoded or encoded here, fail before any frame is drawn
  let pcm = null;
  if (song.length){
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = new AC(), parts = [];
    try {
      for (const s of song){                               // one context, so every song comes out at the same rate
        const buf = await ac.decodeAudioData(s.bytes.slice().buffer);
        parts.push({ buf, frames: Math.min(buf.length, s.use ? Math.round(s.use * buf.sampleRate) : buf.length) });
      }
    } finally { ac.close(); }
    pcm = joinPcm(parts);
    const ok = await AudioEncoder.isConfigSupported({ ...AUDIO, sampleRate: pcm.sampleRate });
    if (!ok.supported) throw new Error('no AAC encoder');
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, fastStart: 'in-memory',
    video: { codec: 'avc', width: LOGW, height: LOGH, frameRate: fps },
    ...(pcm ? { audio: { codec: 'aac', numberOfChannels: 2, sampleRate: pcm.sampleRate } } : {}) });

  let failed = null;
  const video = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: e => { failed = e; } });
  video.configure(config);
  const { canvas, ctx } = stage();
  const sim = engineFor(job);
  const drained = () => new Promise(r => video.addEventListener('dequeue', r, { once: true }));
  let f = 0;
  try {
    for (; f < maxFrames; f++){
      if (cancelFlag) throw new Error('cancelled');
      if (failed) throw failed;
      sim.draw(ctx);
      const frame = new VideoFrame(canvas, { timestamp: Math.round(f * 1e6 / fps), duration: Math.round(1e6 / fps) });
      video.encode(frame, { keyFrame: f % (fps * 2) === 0 });
      frame.close();
      sim.step(1/fps);
      while (video.encodeQueueSize > 6 && !failed) await drained();      // never run far ahead of the encoder
      if (f % 6 === 0){ onProgress(0.02 + (f / maxFrames) * 0.9, 'Making the video…'); await breathe(); }
      if (sim.allDone() && f > fps){ f++; break; }
    }
    await video.flush();
    if (failed) throw failed;
  } finally { try { video.close(); } catch (e){ /* already closed */ } }
  const seconds = f / fps;

  if (pcm){
    onProgress(0.94, 'Adding the song…');
    await encodeSong(pcm, seconds, muxer);
  }
  onProgress(0.99, 'Finishing…');
  muxer.finalize();
  onProgress(1, 'Done');
  return new Blob([target.buffer], { type: 'video/mp4' });
}

// Several decoded songs as one run of samples, without copying them into one big array.
function joinPcm(parts){
  const chan = (p, c) => p.buf.getChannelData(Math.min(c, p.buf.numberOfChannels - 1));
  return {
    sampleRate: parts[0].buf.sampleRate,
    length: parts.reduce((sum, p) => sum + p.frames, 0),
    // n samples of channel c from position `at`, written to out at `o`
    copy(c, at, n, out, o){
      let start = 0;
      for (const p of parts){
        const a = Math.max(at, start), b = Math.min(at + n, start + p.frames);
        if (b > a) out.set(chan(p, c).subarray(a - start, b - start), o + (a - at));
        start += p.frames;
      }
    },
  };
}

// The music cut to the length of the video, with the same 1.5 s fade-out the ffmpeg export gives it.
async function encodeSong(pcm, seconds, muxer){
  const rate = pcm.sampleRate, total = Math.min(pcm.length, Math.round(seconds * rate));
  const fadeFrom = Math.max(0, Math.round((seconds - 1.5) * rate)), fadeLen = 1.5 * rate;
  let failed = null;
  const enc = new AudioEncoder({ output: (chunk, meta) => muxer.addAudioChunk(chunk, meta), error: e => { failed = e; } });
  enc.configure({ ...AUDIO, sampleRate: rate });
  const STEP = rate;                                                   // a second at a time
  try {
    for (let at = 0; at < total; at += STEP){
      if (cancelFlag) throw new Error('cancelled');
      if (failed) throw failed;
      const n = Math.min(STEP, total - at), data = new Float32Array(n * 2);
      for (let c = 0; c < 2; c++){
        pcm.copy(c, at, n, data, c * n);
        if (at + n > fadeFrom) for (let i = Math.max(0, fadeFrom - at); i < n; i++) data[c * n + i] *= Math.max(0, 1 - (at + i - fadeFrom) / fadeLen);
      }
      const chunk = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(at * 1e6 / rate), data });
      enc.encode(chunk); chunk.close();
      if (enc.encodeQueueSize > 8) await breathe();
    }
    await enc.flush();
    if (failed) throw failed;
  } finally { try { enc.close(); } catch (e){ /* already closed */ } }
}

/* ---------------- 2. ffmpeg.wasm ---------------- */
const frameName = i => `f${String(i).padStart(5,'0')}.jpg`;
async function renderSlow(job){
  const { onProgress, fps, maxFrames, song } = job;
  onProgress(0, 'Loading engine…');
  const ff = await loadFFmpeg();
  onProgress(0.02, 'Preparing…');
  const { canvas, ctx } = stage();
  const sim = engineFor(job);
  const onEncode = ({ progress }) => { if (progress >= 0 && progress <= 1) onProgress(0.6 + progress*0.38, 'Encoding MP4…'); };
  const songFiles = song.map((s, i) => `song${i}.${/^[a-z0-9]{1,5}$/.test(s.ext) ? s.ext : 'mp3'}`);
  let f = 0;
  try {
    // ---- phase 1: draw frames into ffmpeg's virtual filesystem ----
    for (; f < maxFrames; f++){
      if (cancelFlag) throw new Error('cancelled');
      sim.draw(ctx);
      const blob = await canvasToJpeg(canvas, 0.92);
      await ff.writeFile(frameName(f), new Uint8Array(await blob.arrayBuffer()));
      sim.step(1/fps);
      if (f % 3 === 0){ onProgress(0.02 + (f/maxFrames) * 0.58, 'Drawing frames…'); await breathe(); }
      if (sim.allDone() && f > fps) { f++; break; }
    }
    // ---- phase 2: encode with ffmpeg ----
    ff.on('progress', onEncode);
    const seconds = f / fps;
    // a copy, because handing bytes to the ffmpeg worker empties the array they came from
    for (let i = 0; i < song.length; i++) await ff.writeFile(songFiles[i], song[i].bytes.slice());
    const fade = `afade=t=out:st=${Math.max(0, seconds - 1.5).toFixed(2)}:d=1.5`;
    // several songs: each cut to the part of it that is used, brought to one format, then joined
    const joined = song.map((s, i) => `[${i + 1}:a]${s.use ? `atrim=0:${s.use.toFixed(3)},` : ''}aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`).join(';')
      + ';' + song.map((_, i) => `[a${i}]`).join('') + `concat=n=${song.length}:v=0:a=1,${fade}[a]`;
    await ff.exec([
      '-framerate', String(fps),
      '-i', 'f%05d.jpg',
      ...songFiles.flatMap(name => ['-i', name]),
      ...(song.length === 1 ? ['-map', '0:v', '-map', '1:a', '-af', fade] : song.length ? ['-filter_complex', joined, '-map', '0:v', '-map', '[a]'] : []),
      ...(song.length ? ['-c:a', 'aac', '-b:a', '192k', '-t', seconds.toFixed(3)] : []),
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-preset', 'veryfast',
      '-crf', '18',
      '-movflags', '+faststart',
      'out.mp4',
    ]);
    onProgress(0.99, 'Finishing…');
    const data = await ff.readFile('out.mp4');
    onProgress(1, 'Done');
    return new Blob([data.buffer], { type: 'video/mp4' });
  } finally {
    // also after a cancel or an error, so the next export starts with an empty disk
    try { ff.off('progress', onEncode); } catch (e) { /* older shim */ }
    for (let i = 0; i < f; i++){ try { await ff.deleteFile(frameName(i)); } catch (e) { /* not written */ } }
    for (const name of ['out.mp4', ...songFiles]){ try { await ff.deleteFile(name); } catch (e) { /* not there */ } }
  }
}
