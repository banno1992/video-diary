// "Best moments": finds up to 3 seconds in a video worth keeping, weighting
// smiles and laughter highest, and remembers them so the day editor can show
// them straight away. The same pass saves the filmstrip stills, so the
// scrubber is ready instantly too. The scan runs in a worker
// (moments.worker.js); videos are scanned in the background on import.
import * as db from './db.js';

const VERSION = 4; // bump when the scoring changes, so old results are re-scanned
const key = (id) => `moments:${id}`;
const stripKey = (id) => `strip:${id}`;
const ready = new Set(); // ids with saved results (this session)
const announce = (id, state) => window.dispatchEvent(new CustomEvent('vd-moments', { detail: { id, state } }));

// How many moments to look for: under 20 s → 1, 20–30 s → 2, 30 s and over → 3.
export const momentCount = (duration) => (duration >= 30 ? 3 : duration >= 20 ? 2 : 1);

export async function getMoments(id) {
  const m = id ? await db.get('kv', key(id)).catch(() => null) : null;
  if (m && m.v === VERSION) { ready.add(id); return m; }
  return null;
}
export function forgetMoments(id) {
  ready.delete(id);
  db.del('kv', stripKey(id)).catch(() => {});
  return db.del('kv', key(id)).catch(() => {});
}

/** Saved filmstrip stills for an inbox video: { aspect, frames: [{ t, bmp }] } or null. */
export async function loadStrip(id) {
  const s = id ? await db.get('kv', stripKey(id)).catch(() => null) : null;
  if (!s || s.v !== VERSION || !s.blobs?.length) return null;
  try {
    const bmps = await Promise.all(s.blobs.map((b) => createImageBitmap(b)));
    return { aspect: s.aspect, frames: bmps.map((bmp, i) => ({ t: s.times[i], bmp })) };
  } catch {
    return null;
  }
}

/** 'ready' | 'scanning' | 'queued' | null, for the inbox tiles. */
export function scanState(id) {
  if (ready.has(id)) return 'ready';
  if (running.has(id)) return 'scanning';
  if (queue.includes(id)) return 'queued';
  return null;
}

// ---------- the worker ----------
let worker = null;
const pending = new Map(); // id -> { resolve, reject, onProgress }

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./moments.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const { type, id } = e.data;
    const job = pending.get(id);
    if (!job) return;
    if (type === 'progress') job.onProgress(e.data.p, e.data.stage);
    else {
      pending.delete(id);
      if (type === 'done') job.resolve({ ...e.data.result, strip: e.data.strip });
      else job.reject(new Error(e.data.message));
    }
  };
  worker.onerror = (e) => {
    console.warn('Moments worker failed', e.message);
    for (const job of pending.values()) job.reject(new Error(e.message || 'Moments worker failed'));
    pending.clear();
    worker = null;
  };
  return worker;
}

function runInWorker(id, blob, duration, onProgress) {
  const smart = !navigator.connection?.saveData;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({
      id, blob, duration, smart,
      count: momentCount(duration),
      base: new URL('./mediapipe/', document.baseURI).href,
    });
  });
}

// ---------- one scan per video, shared by everyone who asks ----------
const running = new Map(); // id -> { promise, progress, stage, started, listeners:Set }
let batchTotal = 0;
let batchDone = 0;
let currentName = '';
let lastProgressEvent = 0;

function emitProgress(force = false) {
  const now = performance.now();
  if (!force && now - lastProgressEvent < 80) return;
  lastProgressEvent = now;
  window.dispatchEvent(new CustomEvent('vd-moments-progress', { detail: scanProgress() }));
}

export function scanProgress() {
  const activeJobs = [...running.values()];
  const activeCount = activeJobs.length;
  const queuedCount = queue.length;
  if (!activeCount && !queuedCount) {
    return {
      active: false, done: 0, total: 0, currentIndex: 0,
      fraction: 1, videoProgress: 0, stage: null, name: '',
    };
  }
  const cur = activeJobs[0] || null;
  const videoProgress = cur ? Math.max(0, Math.min(1, cur.progress || 0)) : 0;
  const stage = cur?.stage || null;
  const remaining = activeCount + queuedCount;
  const total = Math.max(batchTotal, batchDone + remaining);
  const done = Math.max(0, total - remaining);
  const fraction = total > 0 ? Math.max(0, Math.min(1, (done + videoProgress) / total)) : videoProgress;
  return {
    active: true,
    done,
    total,
    currentIndex: Math.min(total, done + 1),
    fraction,
    videoProgress,
    stage,
    name: currentName,
  };
}

function scan(id, blob, duration, save) {
  let job = running.get(id);
  if (!job) {
    const startedOnline = navigator.onLine && !navigator.connection?.saveData;
    job = { progress: 0, stage: null, listeners: new Set(), started: performance.now() };
    const report = (p, stage) => {
      // The first scan downloads the models; don't count that in the time estimate.
      if (job.stage === 'models' && stage !== 'models') job.started = performance.now();
      const stageChanged = job.stage !== (stage || null);
      job.progress = p;
      job.stage = stage || null;
      for (const fn of job.listeners) fn(p, job.started, job.stage);
      emitProgress(stageChanged);
    };
    job.promise = runInWorker(id, blob, duration, report)
      .then(async ({ strip, ...rest }) => {
        const m = { v: VERSION, triedOnline: startedOnline, ...rest };
        if (save) {
          if (strip?.blobs?.length) await db.put('kv', stripKey(id), { v: VERSION, ...strip }).catch(() => {});
          await db.put('kv', key(id), m).catch(() => {});
          ready.add(id);
        }
        return m;
      })
      .finally(() => {
        running.delete(id);
        announce(id, ready.has(id) ? 'ready' : null);
        emitProgress(true);
      });
    running.set(id, job);
    announce(id, 'scanning');
    emitProgress(true);
  }
  return job;
}

/**
 * The moments for a video: saved ones straight away, otherwise scans it (or
 * joins a scan already running). onProgress(fraction, startedAt, stage), where
 * stage is 'models' while the smile/laugh models load for the first time.
 * Pass save:false for a video that isn't in the inbox.
 */
export async function momentsFor(item, { onProgress, save = true } = {}) {
  const saved = save ? await getMoments(item.id) : null;
  if (saved) return saved;
  const job = scan(item.id, item.blob, item.duration, save);
  if (onProgress) {
    job.listeners.add(onProgress);
    onProgress(job.progress, job.started, job.stage);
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
  let added = 0;
  for (const it of items) {
    if (it && it.kind === 'video' && it.id && !ready.has(it.id) && !running.has(it.id) && !queue.includes(it.id)) {
      queue.push(it.id);
      added++;
      announce(it.id, 'queued');
    }
  }
  if (added) {
    batchTotal += added;
    emitProgress(true);
  }
  pump();
}

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      await new Promise((r) => setTimeout(r, 400)); // let the screen settle first
      const id = queue.shift();
      if (await getMoments(id)) {
        batchDone++;
        emitProgress(true);
        continue;
      }
      const item = await db.get('inbox', id).catch(() => null);
      if (!item?.blob || item.kind !== 'video') {
        batchDone++;
        emitProgress(true);
        continue;
      }
      currentName = item.name || '';
      emitProgress(true);
      await momentsFor(item).catch((err) => console.warn('Moments scan failed', item.name, err));
      batchDone++;
      emitProgress(true);
    }
  } finally {
    busy = false;
    if (!queue.length && !running.size) {
      batchTotal = 0;
      batchDone = 0;
      currentName = '';
      emitProgress(true);
    }
  }
}

// On start-up, scan inbox videos that haven't been scanned yet (or were only
// scanned without the smile/laugh models because the device was offline).
export async function queueUnscanned() {
  const items = await db.values('inbox').catch(() => []);
  const canUpgradeSmart = navigator.onLine && !navigator.connection?.saveData;
  const todo = [];
  for (const it of items) {
    if (it.kind !== 'video') continue;
    const m = await getMoments(it.id);
    if (!m) todo.push(it);
    else if (!m.smart && !m.triedOnline && canUpgradeSmart) { await forgetMoments(it.id); todo.push(it); }
  }
  todo.sort((a, b) => b.addedAt - a.addedAt);
  queueMoments(todo);
}
