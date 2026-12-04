// Importing, reading dates, thumbnails, cutting 1-second clips and storing
// pictures. Originals stay on this device in the "inbox"; only the 1s clips
// and the chosen photos are backed up to Drive.
import {
  Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat,
  ALL_FORMATS, CanvasSink, QUALITY_HIGH, canEncodeAudio,
} from 'mediabunny';
import exifr from 'exifr';
import * as db from './db.js';
import { toKey } from './dates.js';

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const isVideo = (file) =>
  (file.type || '').startsWith('video/') || /\.(mp4|mov|m4v|3gp|webm|mkv)$/i.test(file.name || '');

// ---------- capture dates ----------

// Phone file names often contain the date, e.g. PXL_20260207_143012.mp4
function dateFromName(name = '') {
  const m = name.match(/(20\d\d)[-_]?([01]\d)[-_]?([0-3]\d)[-_ ]?(?:([0-2]\d)[-_.]?([0-5]\d)[-_.]?([0-5]\d))?/);
  if (!m) return null;
  const [, y, mo, d, h = '12', mi = '00', s = '00'] = m;
  const date = new Date(+y, +mo - 1, +d, +h, +mi, +s);
  return isNaN(date) || date.getMonth() !== +mo - 1 ? null : date;
}

async function photoDate(file) {
  try {
    const exif = await exifr.parse(file, ['DateTimeOriginal', 'CreateDate', 'ModifyDate']);
    const d = exif?.DateTimeOriginal || exif?.CreateDate || exif?.ModifyDate;
    if (d instanceof Date && !isNaN(d)) return d;
  } catch { /* no EXIF */ }
  return null;
}

async function videoInfo(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('No video track found');
    const tags = await input.getMetadataTags().catch(() => ({}));
    const duration = await input.computeDuration();
    const width = await track.getDisplayWidth();
    const height = await track.getDisplayHeight();
    const sink = new CanvasSink(track, { ...thumbSize(width, height, 240), fit: 'fill' });
    const first = await track.getFirstTimestamp();
    const frame = await sink.getCanvas(first + Math.min(0.5, duration / 2));
    const thumb = frame ? await canvasToBlob(frame.canvas, 0.7) : null;
    const date = tags.creationTime || tags.date || null;
    return { duration, width, height, thumb, date: date && date.getTime() > 0 ? date : null };
  } finally {
    input.dispose?.();
  }
}

function thumbSize(w, h, max) {
  const s = max / Math.max(w, h);
  return { width: Math.max(2, Math.round(w * s)), height: Math.max(2, Math.round(h * s)) };
}

export function canvasToBlob(canvas, quality = 0.85, type = 'image/jpeg') {
  if (canvas.convertToBlob) return canvas.convertToBlob({ type, quality });
  return new Promise((res) => canvas.toBlob(res, type, quality));
}

export async function loadBitmap(blob) {
  return createImageBitmap(blob, { imageOrientation: 'from-image' });
}

async function photoInfo(file) {
  const bmp = await loadBitmap(file);
  const { width, height } = thumbSize(bmp.width, bmp.height, 240);
  const c = new OffscreenCanvas(width, height);
  c.getContext('2d').drawImage(bmp, 0, 0, width, height);
  const info = { width: bmp.width, height: bmp.height, thumb: await canvasToBlob(c, 0.7) };
  bmp.close();
  return info;
}

// ---------- inbox ----------

// Adds files to the inbox. Returns the new inbox items.
export async function importFiles(files, { onProgress } = {}) {
  const added = [];
  let i = 0;
  for (const file of files) {
    onProgress?.(i++, files.length, file.name);
    try {
      const video = isVideo(file);
      const info = video ? await videoInfo(file) : await photoInfo(file);
      const date =
        (file.takenAtHint ? new Date(file.takenAtHint) : null) ||
        (video ? info.date : await photoDate(file)) ||
        dateFromName(file.name) ||
        (file.lastModified ? new Date(file.lastModified) : new Date());
      const item = {
        id: uid(),
        kind: video ? 'video' : 'photo',
        name: file.name || (video ? 'video.mp4' : 'photo.jpg'),
        mime: file.type || (video ? 'video/mp4' : 'image/jpeg'),
        takenAt: date.getTime(),
        dayKey: toKey(date),
        width: info.width,
        height: info.height,
        duration: info.duration || 0,
        thumb: info.thumb,
        blob: file,
        addedAt: Date.now(),
      };
      await db.put('inbox', item.id, item);
      added.push(item);
    } catch (err) {
      console.warn('Could not import', file.name, err);
      added.push({ error: `${file.name}: ${err.message || err}` });
    }
  }
  onProgress?.(files.length, files.length, '');
  return added;
}

// Files shared into the app from Google Photos land in the 'shared' store
// (written by the service worker). Move them into the inbox.
export async function takeSharedFiles(opts) {
  const shared = await db.entries('shared');
  if (!shared.length) return [];
  const files = shared.flatMap(([, v]) => v.files || []);
  const added = await importFiles(files, opts);
  for (const [k] of shared) await db.del('shared', k);
  return added;
}

export async function inboxItems() {
  const items = await db.values('inbox');
  return items.sort((a, b) => b.takenAt - a.takenAt);
}

export const getInbox = (id) => db.get('inbox', id);
export const removeInbox = (id) => db.del('inbox', id);

// ---------- assets (what the diary actually uses) ----------

export const getAssetBlob = (id) => db.get('assets', id);
export const putAssetBlob = (id, blob) => db.put('assets', id, blob);
export const removeAssetBlob = (id) => db.del('assets', id);

// Cut the chosen second out of a video, ready for the diary.
// Rotation is baked in and location/metadata tags are dropped.
export async function cutClip(blob, start, { duration = 1, outW = 1080, outH = 1920, onProgress } = {}) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  const w = await track.getDisplayWidth();
  const h = await track.getDisplayHeight();
  // Keep enough resolution to zoom in 1.25x without going soft.
  const cover = Math.max(outW / w, outH / h);
  const s = Math.min(1, cover * 1.25);
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const aacOk = await canEncodeAudio('aac').catch(() => false);
  const conversion = await Conversion.init({
    input,
    output,
    trim: { start, end: start + duration },
    video: {
      width: even(w * s),
      height: even(h * s),
      fit: 'fill',
      frameRate: 30,
      codec: 'avc',
      quality: QUALITY_HIGH,
      allowTransformationMetadata: false,
      forceTranscode: true,
    },
    audio: aacOk ? { codec: 'aac', numberOfChannels: 2, sampleRate: 48000 } : { codec: 'aac' },
    tags: () => ({ creationTime: null }),
    showWarnings: false,
  });
  if (!conversion.isValid) {
    throw new Error('This video cannot be converted on this device: ' +
      conversion.discardedTracks.map((d) => d.reason).join(', '));
  }
  if (onProgress) conversion.onProgress = onProgress;
  await conversion.execute();
  const audioKept = conversion.utilizedTracks.some((t) => t.type === 'audio');
  return {
    blob: new Blob([target.buffer], { type: 'video/mp4' }),
    width: even(w * s),
    height: even(h * s),
    hasAudio: audioKept,
  };
}

// Re-save a photo as a clean JPEG: orientation applied, EXIF (including
// location) removed, and limited to a sensible size.
export async function preparePhoto(blob, maxSide = 3200) {
  const bmp = await loadBitmap(blob);
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s);
  const h = Math.round(bmp.height * s);
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return { blob: await canvasToBlob(c, 0.9), width: w, height: h };
}

export async function makeDayThumb(drawFn) {
  const c = new OffscreenCanvas(90, 160);
  drawFn(c.getContext('2d'), 90, 160);
  const blob = await canvasToBlob(c, 0.6);
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.readAsDataURL(blob);
  });
}
