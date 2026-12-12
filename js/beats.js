// Find the beat of a song, in the browser. Returns { bpm, period, beats, bar },
// where beats are times in seconds and beats[bar], beats[bar+4], ... are the best
// guess at the first beat of each bar.
//
// Method (a small version of Ellis' 2007 beat tracker): turn the audio into an
// "onset strength" curve (how much the loudness just rose, bass weighted more),
// find the tempo as the lag at which that curve best repeats, then pick the
// sequence of beats that lands on strong onsets while keeping that spacing.

const HOP = 512;

export async function analyseSong(arrayBuffer){
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  let audio;
  try { audio = await ac.decodeAudioData(arrayBuffer.slice(0)); }
  finally { ac.close(); }
  const sr = audio.sampleRate, n = audio.length;
  const mono = new Float32Array(n);
  for (let c = 0; c < audio.numberOfChannels; c++){
    const d = audio.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += d[i] / audio.numberOfChannels;
  }
  const fps = sr / HOP;
  const { onset, low } = onsetCurve(mono, sr);
  const period = tempo(onset, fps);                       // frames per beat
  const frames = track(onset, period);
  const beats = frames.map(f => f / fps);
  // bar phase: which of the four beat positions carries the most bass
  let bar = 0, best = -1;
  for (let ph = 0; ph < 4; ph++){
    let s = 0, c = 0;
    for (let i = ph; i < frames.length; i += 4){ s += low[frames[i]] || 0; c++; }
    if (c && s / c > best){ best = s / c; bar = ph; }
  }
  // where the sound really stops: a file often ends in a second or two of silence, which would be a hole
  // before the next song
  let last = n - 1;
  while (last > 0 && Math.abs(mono[last]) < 0.004) last--;
  const end = Math.min(audio.duration, last / sr + 0.25);
  return { duration: audio.duration, end, bpm: 60 * fps / period, period: period / fps, beats, bar };
}

// Loudness per hop for the whole signal and for the bass (one-pole low-pass at
// ~150 Hz), then the positive part of the change in log loudness.
function onsetCurve(x, sr){
  const frames = Math.floor(x.length / HOP);
  const full = new Float32Array(frames), bass = new Float32Array(frames);
  const k = 1 - Math.exp(-2 * Math.PI * 150 / sr);
  let lp = 0;
  for (let f = 0; f < frames; f++){
    let a = 0, b = 0;
    for (let i = f * HOP, end = i + HOP; i < end; i++){
      lp += k * (x[i] - lp);
      a += x[i] * x[i]; b += lp * lp;
    }
    full[f] = Math.log(1e-7 + a / HOP); bass[f] = Math.log(1e-7 + b / HOP);
  }
  const onset = new Float32Array(frames), low = new Float32Array(frames);
  for (let f = 1; f < frames; f++){
    low[f] = Math.max(0, bass[f] - bass[f-1]);
    onset[f] = low[f] + 0.6 * Math.max(0, full[f] - full[f-1]);
  }
  // remove the slow-moving average so loud passages do not swamp quiet ones
  const win = 43; let run = 0;
  const flat = new Float32Array(frames);
  for (let f = 0; f < frames; f++){
    run += onset[f]; if (f >= win) run -= onset[f - win];
    flat[f] = Math.max(0, onset[f] - run / Math.min(f + 1, win));
  }
  return { onset: flat, low };
}

// Frames per beat: the lag where the onset curve best matches itself, favouring
// tempos near 120 BPM (as listeners do) and looking between 60 and 200 BPM.
function tempo(onset, fps){
  const lo = Math.round(fps * 60 / 200), hi = Math.round(fps * 60 / 60);
  const n = onset.length;
  let best = lo, bestScore = -1;
  for (let lag = lo; lag <= hi; lag++){
    let s = 0;
    for (let i = lag; i < n; i++) s += onset[i] * onset[i - lag];
    // also reward the half and double lags, which a true beat period shares
    let s2 = 0, s3 = 0;
    for (let i = lag * 2; i < n; i++) s2 += onset[i] * onset[i - lag * 2];
    const half = Math.round(lag / 2);
    for (let i = half; i < n; i++) s3 += onset[i] * onset[i - half];
    const bpm = 60 * fps / lag;
    const weight = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const score = (s + 0.5 * s2 + 0.25 * s3) * weight / n;
    if (score > bestScore){ bestScore = score; best = lag; }
  }
  return best;
}

// Dynamic programming: each frame's score is its onset strength plus the best
// earlier beat's score, less a penalty for a spacing that differs from `period`.
function track(onset, period){
  const n = onset.length, tight = 60;          // a beat 10% early or late costs about half a strong onset
  let peak = 0; for (let i = 0; i < n; i++) if (onset[i] > peak) peak = onset[i];
  const score = new Float32Array(n), from = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++){
    let best = 0, arg = -1;
    const a = Math.max(0, t - Math.round(period * 2)), b = t - Math.round(period / 2);
    for (let p = a; p <= b; p++){
      const dev = Math.log((t - p) / period);
      const v = score[p] - tight * dev * dev * peak;
      if (arg < 0 || v > best){ best = v; arg = p; }
    }
    score[t] = onset[t] + (arg >= 0 ? Math.max(best, 0) : 0);
    from[t] = arg >= 0 && best > 0 ? arg : -1;
  }
  // start from the best-scoring frame in the last beat and walk back
  let end = n - 1, top = -1;
  for (let t = Math.max(0, n - Math.round(period)); t < n; t++) if (score[t] > top){ top = score[t]; end = t; }
  const out = [];
  for (let t = end; t >= 0; t = from[t]){ out.push(t); if (from[t] < 0) break; }
  out.reverse();
  // extend back to the start of the song at the same spacing (quiet intros have no onsets)
  while (out.length && out[0] - period > 0) out.unshift(Math.round(out[0] - period));
  return out;
}
