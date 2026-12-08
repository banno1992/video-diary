// Two-way sync with the "Video Diary" folder in Google Drive.
// 1. download project.json and merge it with this device's copy
// 2. upload clips/photos that Drive doesn't have yet
// 3. upload the merged project.json
import * as P from './project.js';
import * as G from './google.js';
import * as M from './media.js';
import * as db from './db.js';

let running = null;

export function lastSync() {
  return Number(localStorage.getItem('lastSync') || 0);
}

export async function isDirty() {
  return !!(await db.get('kv', 'dirty'));
}

export function sync(opts) {
  if (!running) running = doSync(opts).finally(() => (running = null));
  return running;
}

function sameContent(a, b) {
  return JSON.stringify({ s: a.settings, o: a.overlay, d: a.days }) ===
    JSON.stringify({ s: b.settings, o: b.overlay, d: b.days });
}

async function doSync({ onStatus } = {}) {
  onStatus?.('Checking Google Drive…');
  const { project: remote, fileId } = await G.readRemoteProject();
  // Merge Drive's copy into the live project. Never swap in a snapshot taken
  // earlier: days edited while a (long) sync runs must not be rolled back,
  // or they end up pointing at clips/photos that were deleted by the edit.
  if (remote) {
    const local = P.get();
    const merged = P.merge(local, remote);
    if (JSON.stringify(local) !== JSON.stringify(merged)) {
      const contentChanged = !sameContent(local, merged);
      const needsWriteBack = JSON.stringify(remote) !== JSON.stringify(merged);
      await P.replace(merged, { dirty: needsWriteBack, fromSync: true, contentChanged });
    }
  }

  // Upload media that only exists on this device.
  const used = P.usedMediaIds();
  const pending = Object.values(P.get().media).filter((m) => !m.driveId && used.has(m.id));
  let n = 0;
  for (const m of pending) {
    onStatus?.(`Backing up ${++n} of ${pending.length}…`);
    const blob = await M.getAssetBlob(m.id);
    if (!blob) continue; // removed meanwhile, or made on another device that hasn't synced yet
    const driveId = await G.uploadMedia(blob, m.name);
    // saved as we go so a dropped connection doesn't re-upload
    if (!(await P.setMediaDriveId(m.id, driveId))) G.deleteFile(driveId); // no longer needed
  }

  onStatus?.('Saving project to Drive…');
  const rev = P.revision();
  await G.writeRemoteProject(P.get(), fileId);
  // Only call it backed up if nothing changed while uploading project.json
  // and no locally present media is still waiting for upload.
  const used2 = P.usedMediaIds();
  let leftLocal = false;
  for (const m of Object.values(P.get().media)) {
    if (!m.driveId && used2.has(m.id) && (await M.getAssetBlob(m.id))) {
      leftLocal = true;
      break;
    }
  }
  if (P.revision() === rev && !leftLocal) await db.put('kv', 'dirty', false);
  localStorage.setItem('lastSync', String(Date.now()));
  onStatus?.('');
  return P.get();
}

// Get the blob for a clip/photo, downloading it from Drive if this device
// doesn't have it yet.
export async function assetBlob(id) {
  const local = await M.getAssetBlob(id);
  if (local) return local;
  const meta = P.get().media[id];
  if (!meta?.driveId) throw new Error('This item is on another device and hasn\'t been backed up yet. Sync on that device first.');
  const blob = await G.downloadFile(meta.driveId).catch((err) => {
    if (/not found/i.test(err.message)) throw new Error("A saved clip/photo is missing from Google Drive. Open that day and save it again from the original.");
    throw err;
  });
  const typed = new Blob([blob], { type: meta.mime });
  await M.putAssetBlob(id, typed);
  return typed;
}
