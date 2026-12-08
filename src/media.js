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
import { queueMoments, forgetMoments } from './moments.js';

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const isVideo = (file) =>
  (file.type || '').startsWith('video/') || /\.(mp4|mov|m4v|3gp|webm|mkv)$/i.test(file.name || '');

// ---------- capture dates ----------

// Phone file names often contain the date, e.g. PXL_20250131_143012.mp4
function dateFromName(name = '') {
  const m = name.match(/(20\d\d)[-_.]?([01]\d)[-_.]?([0-3]\d)[-_ ]?(?:([0-2]\d)[-_.]?([0-5]\d)[-_.]?([0-5]\d))?/);
  if (!m) return null;
  const [, y, mo, d, h = '12', mi = '00', s = '00'] = m;
  const date = new Date(+y, +mo - 1, +d, +h, +mi, +s);
  return isNaN(date) || date.getMonth() !== +mo - 1 ? null : date;
}

// For files you've named yourself ("20250131.mp4", "20250131_02.jpg"): the date
// from the name, with the number after it kept as seconds past noon so any
// number of files from one day stay in order.
export function dateFromOwnName(name = '') {
  const date = dateFromName(name);
  if (!date) return null;
  const seq = name.match(/20\d\d[-_.]?[01]\d[-_.]?[0-3]\d[-_ .(]+(\d{1,3})\)?(?:\.[^.]+)?$/);
  if (seq && date.getHours() === 12 && date.getMinutes() === 0 && date.getSeconds() === 0) {
    date.setSeconds(Number(seq[1]));
  }
  return date;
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

// ---------- iPhone photos (HEIC) ----------

export const isHeicFile = (file) =>
  /image\/hei[cf]/i.test(file.type || '') || /\.(heic|heif)$/i.test(file.name || '');

// What the file really is, from its first bytes. Google Photos sometimes hands
// over a JPEG that still has the iPhone's .HEIC name, so the name can't be trusted.
async function sniffImageType(file) {
  const b = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (/^avi[fs]$/i.test(brand)) return 'image/avif';
    if (/^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/i.test(brand)) return 'image/heic';
  }
  return null;
}

// Makes sure a photo is something the browser can open. Real HEIC is converted
// to JPEG; anything else just gets its true type (and extension) back.
async function readablePhoto(file) {
  const type = await sniffImageType(file).catch(() => null);
  if (type === 'image/heic' || (!type && isHeicFile(file))) return heicToJpeg(file);
  if (!type || type === file.type) return file;
  const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/avif': '.avif' }[type];
  const name = isHeicFile(file) ? (file.name || 'photo').replace(/\.(heic|heif)$/i, '') + ext : file.name || 'photo' + ext;
  return new File([file], name, { type, lastModified: file.lastModified });
}

// Chrome can't open HEIC, so convert it to JPEG (decoder loads only when needed).
async function heicToJpeg(file) {
  const { heicTo } = await import('heic-to');
  const blob = await heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 });
  return new File([blob], (file.name || 'photo').replace(/\.(heic|heif)$/i, '') + '.jpg', {
    type: 'image/jpeg', lastModified: file.lastModified,
  });
}

// ---------- Live / Motion Photos ----------
// Android "Motion Photos" (and iPhone Live Photos once Google Photos has
// turned them into one) keep a short video inside the photo file, at the end.
// https://developer.android.com/media/platform/motion-photo-format

function findBytes(buf, pattern, from = 0) {
  outer: for (let i = from; i <= buf.length - pattern.length; i++) {
    for (let j = 0; j < pattern.length; j++) if (buf[i + j] !== pattern[j]) continue outer;
    return i;
  }
  return -1;
}

export async function extractMotionVideo(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder('latin1').decode(buf.subarray(0, Math.min(buf.length, 1 << 20)));
  let start = -1;

  // 1. Current format: an XMP item with Semantic="MotionPhoto" and its Length.
  const tag = text.match(/<[^<>]*Semantic="MotionPhoto"[^<>]*>/);
  const len = tag && tag[0].match(/Length="(\d+)"/);
  if (len) start = buf.length - Number(len[1]);
  // 2. Older Google cameras: MicroVideoOffset = bytes from the end.
  if (start < 0) {
    const off = text.match(/MicroVideoOffset="(\d+)"/);
    if (off) start = buf.length - Number(off[1]);
  }
  // 3. Samsung: video follows a "MotionPhoto_Data" marker.
  if (start < 0) {
    const marker = new TextEncoder().encode('MotionPhoto_Data');
    const i = findBytes(buf, marker, buf.length > 8e6 ? buf.length - 8e6 : 0);
    if (i >= 0) start = i + marker.length;
  }
  // 4. Last resort: an MP4 header ('ftyp') after the picture data.
  if (start < 0) {
    const ftyp = new TextEncoder().encode('ftyp');
    let i = findBytes(buf, ftyp, 64);
    if (i >= 4) start = i - 4;
  }
  if (start <= 0 || start >= buf.length - 1000) return null;

  const video = new Blob([buf.subarray(start)], { type: 'video/mp4' });
  // Check it really is a playable video before using it.
  const input = new Input({ source: new BlobSource(video), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    const base = (file.name || 'photo').replace(/\.[^.]+$/, '');
    return new File([video], `${base}_motion.mp4`, { type: 'video/mp4', lastModified: file.lastModified });
  } catch {
    return null;
  } finally {
    input.dispose?.();
  }
}

// ---------- inbox ----------

// A cheap "same file?" check: size plus a hash of the start and end of the file.
// Sharing the same photo or video twice gives the same bytes, so the same value.
async function fingerprint(file) {
  const size = file.size;
  const head = await file.slice(0, 256 * 1024).arrayBuffer();
  const tail = size > 320 * 1024 ? await file.slice(size - 64 * 1024).arrayBuffer() : new ArrayBuffer(0);
  const both = new Uint8Array(head.byteLength + tail.byteLength);
  both.set(new Uint8Array(head), 0);
  both.set(new Uint8Array(tail), head.byteLength);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', both));
  return size + ':' + [...hash.subarray(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Fingerprints of everything already in the inbox (older items get one added).
async function inboxFingerprints() {
  const map = new Map();
  for (const item of await db.values('inbox')) {
    if (!item.fp && item.blob) {
      item.fp = await fingerprint(item.blob).catch(() => null);
      if (item.fp) await db.put('inbox', item.id, item);
    }
    if (item.fp) map.set(item.fp, item);
  }
  return map;
}

// One line for the toast after an import.
export function importSummary(added) {
  const ok = added.filter((a) => !a.error && !a.skipped);
  const skipped = added.filter((a) => a.skipped);
  const bad = added.filter((a) => a.error);
  const parts = [];
  if (ok.length) parts.push(`Added ${ok.length} item${ok.length === 1 ? '' : 's'}`);
  if (skipped.length) parts.push(`${ok.length ? 'skipped' : 'Skipped'} ${skipped.length} already in your inbox`);
  if (bad.length) parts.push(`${parts.length ? 'couldn\'t' : 'Couldn\'t'} read ${bad.length}: ${bad[0].error}`);
  return { ok, skipped, bad, text: parts.join(', '), error: bad.length > 0 };
}

// Adds files to the inbox. Returns the new inbox items.
// nameFirst: trust a date in the file name over the file's own metadata
// (for files that were renamed by date before importing).
export async function importFiles(files, { onProgress, nameFirst = false } = {}) {
  const added = [];
  // Photo names in this batch, so an iPhone Live Photo's .MOV can be marked as "live".
  const base = (n) => (n || '').replace(/\.[^.]+$/, '').toLowerCase();
  const photoNames = new Set([...files].filter((f) => !isVideo(f)).map((f) => base(f.name)));
  // Photos first, so a Live Photo's video can borrow the photo's date.
  const queue = [...files].sort((a, b) => isVideo(a) - isVideo(b));
  const photoDates = new Map();
  const known = await inboxFingerprints().catch(() => new Map());
  let i = 0;
  while (queue.length) {
    let file = queue.shift();
    onProgress?.(i++, i + queue.length, file.name);
    try {
      // Already in the inbox (or twice in this batch)? Skip it.
      const fp = await fingerprint(file).catch(() => null);
      const dupe = fp && known.get(fp);
      if (dupe) {
        if (!isVideo(file)) photoDates.set(base(file.name), new Date(dupe.takenAt));
        added.push({ skipped: true, id: dupe.id, name: file.name, dayKey: dupe.dayKey });
        continue;
      }
      const video = isVideo(file);
      const live = !!file.isMotion || (video && photoNames.has(base(file.name)));
      let date = file.takenAtHint ? new Date(file.takenAtHint) : null;
      let dateFrom = date ? 'photo' : null;
      if (!date && nameFirst) { date = dateFromOwnName(file.name); if (date) dateFrom = 'name'; }
      if (!video) {
        if (!date) { date = await photoDate(file); if (date) dateFrom = 'metadata'; }
        // Pull out the moving part of a Motion / Live Photo as its own item.
        const motion = await extractMotionVideo(file).catch(() => null);
        if (motion) {
          motion.isMotion = true;
          motion.takenAtHint = (date || new Date(file.lastModified || Date.now())).getTime();
          queue.unshift(motion);
        }
        file = await readablePhoto(file);
      }
      const info = video ? await videoInfo(file) : await photoInfo(file);
      if (!date && video && (info.date || photoDates.get(base(file.name)))) {
        date = info.date || photoDates.get(base(file.name));
        dateFrom = 'metadata';
      }
      if (!date) { date = dateFromName(file.name); if (date) dateFrom = 'name'; }
      if (!date) { date = file.lastModified ? new Date(file.lastModified) : new Date(); dateFrom = 'file'; }
      if (!video) photoDates.set(base(file.name), date);
      const item = {
        live,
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
        fp,
        dateFrom,
        addedAt: Date.now(),
      };
      if (fp) known.set(fp, item);
      await db.put('inbox', item.id, item);
      added.push(item);
    } catch (err) {
      console.warn('Could not import', file.name, err);
      added.push({ error: `${file.name}: ${err.message || err}` });
    }
  }
  onProgress?.(files.length, files.length, '');
  // Look for each new video's best moments in the background.
  queueMoments(added.filter((a) => a.kind === 'video'));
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
export const removeInbox = (id) => { forgetMoments(id); return db.del('inbox', id); };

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
  const total = await input.computeDuration();
  start = Math.max(0, Math.min(start, total - 0.05));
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
    trim: { start, end: Math.min(start + duration, total) },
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
