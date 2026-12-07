// "Best moments": finds up to 3 lively seconds in a video and remembers them,
// so the day editor can show them straight away. Videos are scanned in the
// background as soon as they are imported, one at a time.
import { Input, BlobSource, ALL_FORMATS, CanvasSink } from 'mediabunny';
import * as db from './db.js';
import { analyseFrames, audioLevels, norm, pickMoments } from './suggest.js';

const VERSION = 2;
const SMALL = 64; // longest side of the frames used for scoring, px
const key = (id) => `moments:${id}`;

// How many moments to look for: under 20 s → 1, 20–30 s → 2, 30 s and over → 3.
export const momentCount = (duration) => (duration >= 30 ? 3 : duration >= 20 ? 2 : 1);

export async function getMoments(id) {
  const m = id ? await db.get('kv', key(id)).catch(() => null) : null;
  return m && m.v === VERSION ? m : null;
}
export const forgetMoments = (id) => db.del('kv', key(id)).catch(() => {});

// Decodes small frames (every 0.2 s, fewer for long videos) for scoring.
async function decodeSmallFrames(blob, duration, onProgress) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const frames = [];
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return frames;
    const w = await track.getDisplayWidth();
    const h = await track.getDisplayHeight();
    const s = SMALL / Math.max(w, h);
    const sink = new CanvasSink(track, { width: Math.max(8, Math.round(w * s)), height: Math.max(8, Math.round(h * s)), fit: 'fill' });
    const first = await track.getFirstTimestamp();
    const every = Math.max(0.2, duration / 400);
    const times = [];
    for (let t = 0; t < duration; t += every) times.push(first + t);
    let n = 0;
    for await (const wc of sink.canvasesAtTimestamps(times)) {
      if (wc) frames.push({ t: wc.timestamp - first, bmp: await createImageBitmap(wc.canvas) });
      if (++n % 5 === 0) onProgress?.(n / times.length);
    }
    return frames;
  } finally {
    input.dispose?.();
  }
}

// Scores the video. `frames` (from the filmstrip) skips decoding when given.
async function analyse(blob, duration, { frames, onProgress } = {}) {
  let own = null;
  if (!frames) {
    own = await decodeSmallFrames(blob, duration, (p) => onProgress?.(p * 0.85));
    frames = own;
  }
  try {
    const scored = analyseFrames(frames);
    onProgress?.(0.88);
    const levels = await audioLevels(blob, duration);
    const loud = levels ? norm(levels).map((x) => Math.round(x * 100) / 100) : null;
    onProgress?.(1);
    const moments = pickMoments(scored, loud, duration, momentCount(duration));
    return { v: VERSION, duration, moments, audio: loud };
  } finally {
    for (const f of own || []) f.bmp.close();
  }
}

// ---------- one scan per video, shared by everyone who asks ----------
const running = new Map(); // id -> { promise, progress, listeners:Set }

function scan(id, blob, duration, opts = {}) {
  let job = running.get(id);
  if (!job) {
    job = { progress: 0, listeners: new Set(), started: performance.now() };
    const report = (p) => {
      job.progress = p;
      for (const fn of job.listeners) fn(p, job.started);
    };
    job.promise = analyse(blob, duration, { frames: opts.frames, onProgress: report })
      .then(async (m) => {
        await db.put('kv', key(id), m).catch(() => {});
        return m;
      })
      .finally(() => running.delete(id));
    running.set(id, job);
  }
  return job;
}

/**
 * The moments for an inbox video: saved ones straight away, otherwise scans it
 * (or joins a scan already running). onProgress(fraction, startedAt).
 */
export async function momentsFor(item, { frames, onProgress } = {}) {
  const saved = await getMoments(item.id);
  if (saved) return saved;
  const job = scan(item.id, item.blob, item.duration, { frames });
  if (onProgress) {
    job.listeners.add(onProgress);
    onProgress(job.progress, job.started);
  }
  try {
    return await job.promise;
  } finally {
    if (onProgress) job.listeners.delete(onProgress);
  }
}
export const isScanning = (id) => running.has(id);

// ---------- background queue ----------
const queue = [];
let busy = false;

export function queueMoments(items) {
  for (const it of items) {
    if (it && it.kind === 'video' && it.id && !queue.includes(it.id)) queue.push(it.id);
  }
  pump();
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      // Let the screen settle first; scanning is the lowest priority.
      await new Promise((r) => setTimeout(r, 400));
      const id = queue.shift();
      if (await getMoments(id)) continue;
      const item = await db.get('inbox', id).catch(() => null);
      if (!item?.blob || item.kind !== 'video') continue;
      await momentsFor(item).catch((err) => console.warn('Moments scan failed', item.name, err));
    }
  } finally {
    busy = false;
  }
}

// On start-up, scan any inbox videos that haven't been scanned yet.
export async function queueUnscanned() {
  const items = await db.values('inbox').catch(() => []);
  const todo = [];
  for (const it of items) if (it.kind === 'video' && !(await getMoments(it.id))) todo.push(it);
  todo.sort((a, b) => b.addedAt - a.addedAt);
  queueMoments(todo);
}
