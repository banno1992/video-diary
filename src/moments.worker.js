// Scans a video for its best moments, off the main thread so the app stays smooth.
//  - Pictures: movement, sharpness, and faces. A face model (MediaPipe Face
//    Landmarker) reads how much each face is smiling.
//  - Sound: loudness, and a sound model (YAMNet) that recognises laughter
//    (and crying, which counts against a moment).
// Everything runs on the device; only the model files are downloaded, once.
import { Input, BlobSource, ALL_FORMATS, CanvasSink, AudioSampleSink } from 'mediabunny';
import { FilesetResolver as VisionFiles, FaceLandmarker } from '@mediapipe/tasks-vision';
import { FilesetResolver as AudioFiles, AudioClassifier } from '@mediapipe/tasks-audio';

const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const SOUND_MODEL = 'https://storage.googleapis.com/mediapipe-models/audio_classifier/yamnet/float32/1/yamnet.tflite';
const LAUGH = /laugh|giggle|chuckle|chortle|snicker/i;
const CRY = /cry|sob|whimper|wail/i; // not screams: happy shrieks are common
const FRAME = 480; // longest side of frames given to the face model, px
const SMALL = 48; // size used for movement/sharpness, px
const STRIP = 240; // longest side of the filmstrip stills saved for the day editor, px

let base = './mediapipe/';
let faces = null, sounds = null; // promises, loaded once

async function faceModel() {
  faces ||= (async () => {
    const files = await VisionFiles.forVisionTasks(base + 'vision', true);
    const opts = { runningMode: 'IMAGE', numFaces: 3, outputFaceBlendshapes: true, minFaceDetectionConfidence: 0.4 };
    try {
      return await FaceLandmarker.createFromOptions(files, { ...opts, baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'GPU' } });
    } catch {
      return await FaceLandmarker.createFromOptions(files, { ...opts, baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' } });
    }
  })().catch((err) => { faces = null; throw err; });
  return faces;
}
async function soundModel() {
  sounds ||= (async () => {
    const files = await AudioFiles.forAudioTasks(base + 'audio', true);
    return AudioClassifier.createFromOptions(files, { baseOptions: { modelAssetPath: SOUND_MODEL }, maxResults: -1 });
  })().catch((err) => { sounds = null; throw err; });
  return sounds;
}

// ---------- pictures ----------
const small = new OffscreenCanvas(SMALL, SMALL);
const sctx = small.getContext('2d', { willReadFrequently: true });
let prevGrey = null;

function motionAndSharpness(src, w, h) {
  const sh = Math.max(8, Math.round((SMALL * h) / w));
  if (small.height !== sh) small.height = sh;
  sctx.drawImage(src, 0, 0, SMALL, sh);
  const d = sctx.getImageData(0, 0, SMALL, sh).data;
  const g = new Float32Array(SMALL * sh);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  let motion = 0;
  if (prevGrey && prevGrey.length === g.length) {
    for (let i = 0; i < g.length; i++) motion += Math.abs(g[i] - prevGrey[i]);
    motion /= g.length;
  }
  let sharp = 0;
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < SMALL - 1; x++) {
      const i = y * SMALL + x;
      sharp += Math.abs(4 * g[i] - g[i - 1] - g[i + 1] - g[i - SMALL] - g[i + SMALL]);
    }
  }
  prevGrey = g;
  return { motion, sharp: sharp / g.length };
}

// How much the happiest face is smiling (0–1), and how big the biggest face is.
function smileOf(result) {
  let smile = 0, face = 0;
  (result.faceBlendshapes || []).forEach((bs, i) => {
    const score = (name) => bs.categories.find((c) => c.categoryName === name)?.score || 0;
    smile = Math.max(smile, (score('mouthSmileLeft') + score('mouthSmileRight')) / 2);
    const pts = result.faceLandmarks?.[i] || [];
    let lo = 1, hi = 0;
    for (const p of pts) { lo = Math.min(lo, p.x); hi = Math.max(hi, p.x); }
    face = Math.max(face, Math.max(0, hi - lo));
  });
  return { smile, face };
}

async function scanPictures(blob, duration, progress, useFaces) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const out = [];
  prevGrey = null;
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return { frames: out, faces: false };
    const w = await track.getDisplayWidth(), h = await track.getDisplayHeight();
    const s = Math.min(1, FRAME / Math.max(w, h));
    const fw = Math.round(w * s), fh = Math.round(h * s);
    const sink = new CanvasSink(track, { width: fw, height: fh, fit: 'fill' });
    const model = useFaces ? await faceModel().catch((err) => { console.warn('Face model unavailable', err); return null; }) : null;
    const first = await track.getFirstTimestamp();
    // Same spacing as the filmstrip (0.2 s, fewer for long videos), so its stills
    // can be saved too. The face model looks at no more than ~200 of them.
    const every = Math.max(0.2, duration / 400);
    const faceEvery = Math.max(0.25, duration / 200);
    const times = [];
    for (let t = 0; t < duration; t += every) times.push(first + t);
    const ss = STRIP / Math.max(fw, fh);
    const sc = new OffscreenCanvas(Math.round(fw * ss), Math.round(fh * ss));
    const scx = sc.getContext('2d');
    const strip = { aspect: w / h, times: [], blobs: [] };
    let n = 0, nextFace = 0, last = { smile: 0, face: 0 };
    for await (const wc of sink.canvasesAtTimestamps(times)) {
      n++;
      if (!wc) continue;
      const t = wc.timestamp - first;
      const f = { t, ...motionAndSharpness(wc.canvas, fw, fh), ...last };
      if (model && t >= nextFace) {
        nextFace = t + faceEvery * 0.999;
        const bmp = await createImageBitmap(wc.canvas);
        try { last = smileOf(model.detect(bmp)); Object.assign(f, last); } catch { /* skip this frame */ }
        bmp.close();
      }
      out.push(f);
      scx.drawImage(wc.canvas, 0, 0, sc.width, sc.height);
      strip.times.push(t);
      strip.blobs.push(await sc.convertToBlob({ type: 'image/jpeg', quality: 0.6 }));
      if (n % 4 === 0) progress(n / times.length);
    }
    return { frames: out, faces: !!model, strip };
  } finally {
    input.dispose?.();
  }
}

// ---------- sound ----------
async function scanSound(blob, duration, useModel) {
  if (duration > 240) return null;
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    const first = await track.getFirstTimestamp();
    const RATE = 16000;
    const mono = new Float32Array(Math.ceil(duration * RATE) + RATE);
    const sum = new Float32Array(Math.ceil(duration / 0.2) + 1), cnt = new Float32Array(sum.length);
    for await (const smp of new AudioSampleSink(track).samples()) {
      const n = smp.numberOfFrames, ch = smp.numberOfChannels;
      const buf = new Float32Array(n);
      const mix = new Float32Array(n);
      for (let c = 0; c < ch; c++) {
        smp.copyTo(buf, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < n; i++) mix[i] += buf[i] / ch;
      }
      // average down to 16 kHz for the sound model, and collect loudness per 0.2 s
      const ratio = smp.sampleRate / RATE;
      const t0 = smp.timestamp - first;
      for (let j = 0, o = Math.round(t0 * RATE); j < n / ratio; j++, o++) {
        let a = 0, k = 0;
        for (let i = Math.floor(j * ratio); i < Math.min(n, Math.floor((j + 1) * ratio)); i++) { a += mix[i]; k++; }
        if (o >= 0 && o < mono.length && k) mono[o] = a / k;
      }
      for (let i = 0; i < n; i += 16) {
        const b = Math.floor((t0 + i / smp.sampleRate) / 0.2);
        if (b >= 0 && b < sum.length) { sum[b] += mix[i] * mix[i]; cnt[b]++; }
      }
      smp.close();
    }
    const loud = Array.from(sum, (v, i) => (cnt[i] ? Math.sqrt(v / cnt[i]) : 0));
    let laugh = null, cry = null, sounds = false;
    if (useModel) {
      const model = await soundModel().catch((err) => { console.warn('Sound model unavailable', err); return null; });
      if (model) {
        sounds = true;
        laugh = []; cry = [];
        for (const r of model.classify(mono.subarray(0, Math.ceil(duration * RATE)), RATE)) {
          const cats = r.classifications?.[0]?.categories || [];
          let l = 0, c = 0;
          for (const k of cats) {
            if (LAUGH.test(k.categoryName)) l = Math.max(l, k.score);
            else if (CRY.test(k.categoryName)) c = Math.max(c, k.score);
          }
          laugh.push({ t: (r.timestampMs || 0) / 1000, v: l });
          cry.push({ t: (r.timestampMs || 0) / 1000, v: c });
        }
      }
    }
    return { loud, laugh, cry, sounds };
  } catch (err) {
    console.warn('Sound scan failed', err);
    return null;
  } finally {
    input.dispose?.();
  }
}

// ---------- scoring ----------
const norm = (arr) => {
  const sorted = [...arr].sort((a, b) => a - b);
  const hi = sorted[Math.floor(sorted.length * 0.9)] || 1; // ignore the wildest 10%
  return arr.map((v) => Math.min(1, v / (hi || 1)));
};
// strongest value of a timed series ({t, v}, ~1 s windows) overlapping [a, b)
const peak = (series, a, b) => {
  let m = 0;
  for (const p of series || []) if (p.t < b && p.t + 0.96 > a) m = Math.max(m, p.v);
  return m;
};

// Score of each 1 s window. Smiles and laughs dominate; movement, sharpness
// and loudness break ties (and do all the work when there are no faces).
function pick(frames, sound, duration, count, len = 1) {
  if (!frames.length || duration <= len + 0.1) return [{ t: 0, score: 0 }];
  const motion = norm(frames.map((f) => f.motion));
  const sharp = norm(frames.map((f) => f.sharp));
  const loud = sound?.loud ? norm(sound.loud) : null;
  const windows = [];
  for (let i = 0; i < frames.length; i++) {
    const t0 = frames[i].t;
    if (t0 > duration - len) break;
    let m = 0, s = 0, l = 0, sm = 0, smMax = 0, fc = 0, n = 0;
    for (let j = i; j < frames.length && frames[j].t < t0 + len; j++) {
      m += motion[j]; s += sharp[j]; sm += frames[j].smile; fc += Math.min(1, frames[j].face * 3); n++;
      smMax = Math.max(smMax, frames[j].smile);
      if (loud) l += loud[Math.min(loud.length - 1, Math.round(frames[j].t / 0.2))];
    }
    if (!n) continue;
    m /= n; s /= n; l /= n; sm /= n; fc /= n;
    const laugh = peak(sound?.laugh, t0, t0 + len);
    const cry = peak(sound?.cry, t0, t0 + len);
    const edge = t0 < 0.4 || t0 > duration - len - 0.3 ? 0.25 : 0;
    const score = 1.2 * sm + 1.0 * laugh + 0.15 * fc + 0.15 * m + 0.1 * s + (loud ? 0.05 * l : 0) - 0.8 * cry - edge;
    windows.push({ t: t0, score, smile: smMax, laugh });
  }
  windows.sort((a, b) => b.score - a.score);
  const gap = Math.max(2.5, duration / (count * 2.5));
  const picks = [];
  for (const w of windows) {
    if (picks.length >= count) break;
    if (picks.every((p) => Math.abs(p.t - w.t) >= gap)) {
      picks.push({
        t: Math.round(w.t * 100) / 100,
        score: Math.round(w.score * 1000) / 1000,
        smile: w.smile > 0.45,
        laugh: w.laugh > 0.25,
      });
    }
  }
  return picks.length ? picks : [{ t: 0, score: 0 }];
}

self.onmessage = async (e) => {
  const { id, blob, duration, count, smart = true } = e.data;
  if (e.data.base) base = e.data.base;
  const progress = (p, stage) => self.postMessage({ type: 'progress', id, p, stage });
  try {
    if (smart && (!faces || !sounds)) progress(0, 'models');
    const pics = await scanPictures(blob, duration, (p) => progress(p * 0.85), smart);
    progress(0.87, 'sound');
    const sound = await scanSound(blob, duration, smart);
    const moments = pick(pics.frames || [], sound, duration, count);
    const audio = sound?.loud ? norm(sound.loud).map((x) => Math.round(x * 100) / 100) : null;
    self.postMessage({
      type: 'done', id,
      result: { duration, moments, audio, smart: !!(pics.faces && (sound ? sound.sounds : true)) },
      strip: pics.strip || null,
    });
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String(err?.message || err) });
  }
};
