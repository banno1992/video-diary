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

async function doSync({ onStatus } = {}) {
  onStatus?.('Checking Google Drive…');
  const { project: remote, fileId } = await G.readRemoteProject();
  let merged = P.get();
  if (remote) merged = P.merge(P.get(), remote);

  // Upload media that only exists on this device.
  const used = P.usedMediaIds(merged);
  const pending = Object.values(merged.media).filter((m) => !m.driveId && used.has(m.id));
  let n = 0;
  for (const m of pending) {
    onStatus?.(`Backing up ${++n} of ${pending.length}…`);
    const blob = await M.getAssetBlob(m.id);
    if (!blob) continue; // made on another device that hasn't synced yet
    merged.media[m.id] = { ...merged.media[m.id], driveId: await G.uploadMedia(blob, m.name) };
    // save progress as we go so a dropped connection doesn't re-upload
    await P.replace(merged, { dirty: true });
  }

  // Keep any edits made on this device while the sync was running.
  merged = P.merge(P.get(), merged);
  onStatus?.('Saving project to Drive…');
  await G.writeRemoteProject(merged, fileId);
  await P.replace(merged, { dirty: false });
  await db.put('kv', 'dirty', false);
  localStorage.setItem('lastSync', String(Date.now()));
  onStatus?.('');
  return merged;
}

// Get the blob for a clip/photo, downloading it from Drive if this device
// doesn't have it yet.
export async function assetBlob(id) {
  const local = await M.getAssetBlob(id);
  if (local) return local;
  const meta = P.get().media[id];
  if (!meta?.driveId) throw new Error('This item is on another device and hasn\'t been backed up yet. Sync on that device first.');
  const blob = await G.downloadFile(meta.driveId);
  const typed = new Blob([blob], { type: meta.mime });
  await M.putAssetBlob(id, typed);
  return typed;
}
