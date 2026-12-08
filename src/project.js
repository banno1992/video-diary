// The project is one JSON object. It lives in IndexedDB and is synced to
// Google Drive as project.json. Media blobs live separately (see media.js).
import * as db from './db.js';

export const FONTS = [
  // [family, weights available, Google Fonts CSS family spec]
  ['Playfair Display', [400, 700, 900]],
  ['DM Serif Display', [400]],
  ['Lora', [400, 700]],
  ['Fraunces', [400, 700, 900]],
  ['Inter', [400, 700, 900]],
  ['Montserrat', [400, 700, 900]],
  ['Poppins', [400, 700, 900]],
  ['Bebas Neue', [400]],
  ['Oswald', [400, 700]],
  ['Space Mono', [400, 700]],
  ['Caveat', [400, 700]],
  ['Pacifico', [400]],
  ['Dancing Script', [400, 700]],
  ['Amatic SC', [400, 700]],
  ['Patrick Hand', [400]],
  ['Shadows Into Light', [400]],
];

export function defaultProject() {
  const now = Date.now();
  return {
    version: 1,
    settings: {
      updatedAt: now,
      title: 'Video Diary',
      startDate: null,
      length: 365,
      fps: 30,
      width: 1080,
      height: 1920,
      kenBurns: 0.08,
      skipEmpty: true,
      audio: true,
    },
    overlay: {
      updatedAt: now,
      template: '{Do} {MMMM} {YYYY}',
      font: 'Playfair Display',
      weight: 700,
      size: 0.045, // fraction of video height
      x: 0.5, // 0..1 across
      y: 0.9, // 0..1 down (text baseline centre)
      align: 'center',
      color: '#ffffff',
      shadow: true,
      backdrop: false,
      uppercase: false,
      letterSpacing: 0, // fraction of font size
      lineHeight: 1.15,
      visible: true,
    },
    days: {}, // 'YYYY-MM-DD' -> day entry
    media: {}, // id -> { id, kind: 'clip'|'photo', name, mime, width, height, duration, driveId }
  };
}

let project = null;
let rev = 0; // goes up on every save, so sync can tell if anything changed meanwhile
const listeners = new Set();

export const revision = () => rev;

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function load() {
  project = (await db.get('kv', 'project')) || defaultProject();
  // fill in fields added in later versions
  const d = defaultProject();
  project.settings = { ...d.settings, ...project.settings };
  project.overlay = { ...d.overlay, ...project.overlay };
  return project;
}

export function get() {
  return project;
}

export async function save({ dirty = true, fromSync = false, contentChanged = true } = {}) {
  rev++;
  await db.put('kv', 'project', project);
  if (dirty) await db.put('kv', 'dirty', true);
  for (const fn of listeners) fn(project, { dirty, fromSync, contentChanged });
}

export async function replace(next, opts) {
  project = next;
  await save(opts);
}

export function updateSettings(patch) {
  Object.assign(project.settings, patch, { updatedAt: Date.now() });
  return save();
}

export function updateOverlay(patch) {
  Object.assign(project.overlay, patch, { updatedAt: Date.now() });
  return save();
}

export function setDay(key, entry) {
  project.days[key] = { ...entry, updatedAt: Date.now() };
  return save();
}

export function clearDay(key) {
  // keep a tombstone so the deletion syncs to other devices
  project.days[key] = { deleted: true, updatedAt: Date.now() };
  return save();
}

export function getDay(key) {
  const d = project.days[key];
  return d && !d.deleted ? d : null;
}

export function addMedia(meta) {
  project.media[meta.id] = meta;
}

// Record where a clip/photo was backed up in Drive. Returns false if the item
// was removed (e.g. its day was re-edited) while it was uploading.
export async function setMediaDriveId(id, driveId) {
  const m = project.media[id];
  if (!m || !usedMediaIds().has(id)) return false;
  m.driveId = driveId;
  await save({ dirty: false, fromSync: true, contentChanged: false });
  return true;
}

// Media ids that are still used by at least one day.
export function usedMediaIds(p = project) {
  const used = new Set();
  for (const day of Object.values(p.days)) {
    if (day.deleted) continue;
    if (day.clip) used.add(day.clip.mediaId);
    for (const ph of day.photos || []) used.add(ph.mediaId);
  }
  return used;
}

// Merge two copies of the project (local and from Drive). Newest wins per
// day, and per settings/overlay section. Media lists are combined.
export function merge(local, remote) {
  const out = structuredClone(local);
  for (const sec of ['settings', 'overlay']) {
    if ((remote[sec]?.updatedAt || 0) > (local[sec]?.updatedAt || 0)) out[sec] = remote[sec];
  }
  for (const [k, rd] of Object.entries(remote.days || {})) {
    const ld = local.days[k];
    if (!ld || (rd.updatedAt || 0) > (ld.updatedAt || 0)) out.days[k] = rd;
  }
  for (const [id, rm] of Object.entries(remote.media || {})) {
    const lm = out.media[id];
    out.media[id] = lm ? { ...rm, ...lm, driveId: lm.driveId || rm.driveId } : rm;
  }
  return out;
}

export function isSetUp() {
  return !!project?.settings.startDate;
}
