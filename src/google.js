// Google sign-in, Drive backup/sync and the Google Photos Picker.
// Uses the browser-only token flow from Google Identity Services: there is
// no server, and the token lives in memory for about an hour.
import { clientId, photosProxyUrl } from './config.js';
import * as db from './db.js';
import { logError } from './errors.js';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.file', // only files this app creates
  'https://www.googleapis.com/auth/photospicker.mediaitems.readonly',
].join(' ');

const FOLDER_NAME = 'Video Diary';
const MEDIA_FOLDER = 'media';

let token = null; // { access_token, expiresAt }
let tokenClient = null;
let gisLoading = null;

function abortError(msg) {
  const e = new Error(msg);
  e.name = 'AbortError';
  return e;
}

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (!gisLoading) {
    gisLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load Google sign-in. Are you online?'));
      document.head.appendChild(s);
    });
  }
  return gisLoading;
}

export function isConfigured() {
  return !!clientId();
}

export function isSignedIn() {
  return !!token && token.expiresAt > Date.now() + 60_000;
}

export function wasSignedIn() {
  return localStorage.getItem('googleSignedIn') === '1';
}

// interactive=false tries to refresh without showing a popup.
export async function signIn({ interactive = true } = {}) {
  if (!isConfigured()) throw new Error('Add your Google Client ID in Settings first.');
  await loadGis();
  return new Promise((resolve, reject) => {
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId(),
      scope: SCOPES,
      callback: (resp) => {
        if (resp.error) {
          if (resp.error === 'access_denied') return reject(abortError('Sign-in cancelled'));
          return reject(new Error(resp.error_description || resp.error));
        }
        token = { access_token: resp.access_token, expiresAt: Date.now() + resp.expires_in * 1000 };
        localStorage.setItem('googleSignedIn', '1');
        resolve(token);
      },
      error_callback: (err) => {
        const msg = err?.message || err?.type || 'Sign-in cancelled';
        if (err?.type === 'popup_closed' || /popup_closed|Popup window closed/i.test(msg)) {
          return reject(abortError('Sign-in popup closed'));
        }
        reject(new Error(msg));
      },
    });
    tokenClient.requestAccessToken({ prompt: interactive ? '' : 'none' });
  });
}

export function signOut() {
  if (token && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(token.access_token, () => {});
  }
  token = null;
  localStorage.removeItem('googleSignedIn');
}

async function authToken({ interactive = true } = {}) {
  if (!isSignedIn()) {
    if (!interactive) {
      await signIn({ interactive: false });
    } else {
      await signIn({ interactive: false }).catch(() => signIn());
    }
  }
  return token.access_token;
}

function safeEndpointLabel(url, method = 'GET') {
  try {
    const u = new URL(url);
    const suffix = url.endsWith('=dv') ? '=dv' : url.endsWith('=d') ? '=d' : '';
    const isMediaHost = u.host.endsWith('googleusercontent.com');
    const path = isMediaHost ? '/[media]' : u.pathname;
    return `${method} ${u.host}${path}${suffix}`;
  } catch {
    return `${method} (url)`;
  }
}

async function gfetch(url, opts = {}, retry = true) {
  const { endpointLabel, interactive = true, ...fetchOpts } = opts;
  const endpoint = endpointLabel || safeEndpointLabel(url, fetchOpts.method || 'GET');
  let res;
  try {
    res = await fetch(url, {
      ...fetchOpts,
      headers: { ...(fetchOpts.headers || {}), Authorization: `Bearer ${await authToken({ interactive })}` },
    });
  } catch (err) {
    if (err && typeof err === 'object') err.endpoint = endpoint;
    throw err;
  }
  if (res.status === 401 && retry) {
    token = null;
    return gfetch(url, opts, false);
  }
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      msg = j.error?.message || msg;
    } catch { /* not JSON */ }
    const err = new Error(`Google: ${msg}`);
    err.status = res.status;
    err.endpoint = endpoint;
    throw err;
  }
  return res;
}

// ---------- Drive ----------

const DRIVE = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';

const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

async function findFile(name, parentId, folder = false) {
  const parts = [`name = '${q(name)}'`, 'trashed = false'];
  if (parentId) parts.push(`'${parentId}' in parents`);
  if (folder) parts.push("mimeType = 'application/vnd.google-apps.folder'");
  const url = `${DRIVE}/files?q=${encodeURIComponent(parts.join(' and '))}&fields=files(id,name,modifiedTime)&spaces=drive`;
  const res = await gfetch(url);
  return (await res.json()).files[0] || null;
}

async function createFolder(name, parentId) {
  const res = await gfetch(`${DRIVE}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  return (await res.json()).id;
}

let folders = null;
async function ensureFolders() {
  if (folders) return folders;
  const root = (await findFile(FOLDER_NAME, 'root', true))?.id || (await createFolder(FOLDER_NAME));
  const media = (await findFile(MEDIA_FOLDER, root, true))?.id || (await createFolder(MEDIA_FOLDER, root));
  folders = { root, media };
  return folders;
}

// Upload (or overwrite when fileId is given). Resumable, so big files work.
export async function uploadFile(blob, name, parentId, fileId) {
  const meta = fileId ? { name } : { name, parents: [parentId] };
  const start = await gfetch(
    `${UPLOAD}/files${fileId ? '/' + fileId : ''}?uploadType=resumable&fields=id`,
    {
      method: fileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': blob.type || 'application/octet-stream',
      },
      body: JSON.stringify(meta),
    },
  );
  const location = start.headers.get('Location');
  const res = await fetch(location, { method: 'PUT', body: blob });
  if (!res.ok) throw new Error(`Upload failed: ${res.status}`);
  return (await res.json()).id;
}

export async function downloadFile(fileId, { interactive = true } = {}) {
  const res = await gfetch(`${DRIVE}/files/${fileId}?alt=media`, { interactive });
  return res.blob();
}

export async function deleteFile(fileId) {
  await gfetch(`${DRIVE}/files/${fileId}`, { method: 'DELETE' }).catch(() => {});
}

export async function driveFolders() {
  return ensureFolders();
}

export async function readRemoteProject() {
  const { root } = await ensureFolders();
  const f = await findFile('project.json', root);
  if (!f) return { project: null, fileId: null };
  const res = await gfetch(`${DRIVE}/files/${f.id}?alt=media`);
  return { project: await res.json(), fileId: f.id };
}

export async function writeRemoteProject(project, fileId) {
  const { root } = await ensureFolders();
  const blob = new Blob([JSON.stringify(project)], { type: 'application/json' });
  return uploadFile(blob, 'project.json', root, fileId);
}

export async function uploadMedia(blob, name) {
  const { media } = await ensureFolders();
  return uploadFile(blob, name, media);
}

export async function uploadExport(blob, name) {
  const { root } = await ensureFolders();
  return uploadFile(blob, name, root);
}

// ---------- Google Photos Picker ----------
// https://developers.google.com/photos/picker
const PICKER = 'https://photospicker.googleapis.com/v1';

// Let the user pick in Google Photos and return the picked items' details
// (file name, type, capture time) without downloading anything.
export async function pickGooglePhotosItems({ onStatus, signal } = {}) {
  const res = await gfetch(`${PICKER}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pickingConfig: { maxItemCount: '200' } }),
  });
  const session = await res.json();
  // '/autoclose' closes Google Photos once you tap Done.
  window.open(`${session.pickerUri}/autoclose`, '_blank');
  onStatus?.('Choose photos and videos in Google Photos, then tap Done.');

  let s = session;
  const deadline = Date.now() + 30 * 60_000;
  while (!s.mediaItemsSet) {
    if (signal?.aborted || Date.now() > deadline) {
      await gfetch(`${PICKER}/sessions/${session.id}`, { method: 'DELETE' }).catch(() => {});
      throw signal?.aborted
        ? abortError('Google Photos picking was cancelled.')
        : new Error('Google Photos picking timed out.');
    }
    const wait = parseFloat(s.pollingConfig?.pollInterval || '3s') * 1000 || 3000;
    await new Promise((r) => setTimeout(r, Math.max(2000, wait)));
    s = await (await gfetch(`${PICKER}/sessions/${session.id}`)).json();
  }

  const list = async () => {
    const out = [];
    let pageToken = '';
    do {
      const url = `${PICKER}/mediaItems?sessionId=${session.id}&pageSize=100${pageToken ? '&pageToken=' + pageToken : ''}`;
      const page = await (await gfetch(url)).json();
      out.push(...(page.mediaItems || []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  };
  const items = await list();

  await rememberGoogleDates(items);

  // Call close() once done with the items (their download links need the session).
  const close = () => gfetch(`${PICKER}/sessions/${session.id}`, { method: 'DELETE' }).catch(() => {});
  // Download links (baseUrl) expire after 60 minutes; listing again gives fresh ones.
  const refresh = list;
  return { items, close, refresh };
}

export const pickedName = (it) => it.mediaFile?.filename || '';
export const pickedTime = (it) => (it.createTime ? new Date(it.createTime) : null);

const stem = (name = '') => name.toLowerCase().replace(/\.[^.]+$/, '').replace(/\s*\(\d+\)$/, '');

async function rememberGoogleDates(items) {
  try {
    const existing = (await db.get('kv', 'googleDates')) || {};
    let changed = false;
    for (const it of items) {
      const s = stem(pickedName(it));
      const t = pickedTime(it);
      if (s && t) {
        existing[s] = t.getTime();
        changed = true;
      }
    }
    if (changed) await db.put('kv', 'googleDates', existing);
  } catch { /* non-fatal */ }
}

export async function testPhotosProxy(rawUrl) {
  const url = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!url) throw new Error('Paste your Cloudflare Worker URL first.');
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('That does not look like a valid URL.');
  }
  if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') {
    throw new Error('Proxy URL must start with https://');
  }
  const res = await fetch(url, { method: 'GET' });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new Error(`Proxy check failed (HTTP ${res.status})`);
  }
  return url;
}

async function fetchPhotosMedia(mediaUrl) {
  const proxy = photosProxyUrl();
  if (proxy) {
    return gfetch(proxy, {
      headers: { 'X-Target-Url': mediaUrl },
      endpointLabel: `GET [photos-proxy] -> ${safeEndpointLabel(mediaUrl, 'GET').slice(4)}`,
    });
  }
  return gfetch(mediaUrl);
}

// Downloads the picked items one by one. Long batches used to fail after an
// hour (download links expire) or on a dropped connection, so:
//  - links are refreshed every 45 minutes, and straight away on a 401/403;
//  - network errors are retried twice, with a pause;
//  - with `onFile`, each file is handed over as soon as it arrives (and not
//    kept in memory), so a big batch doesn't pile up on the phone.
// `onPicked(count)` fires once picking is done and downloading starts.
export async function pickFromGooglePhotos({ onStatus, signal, skip, onFile, onPicked } = {}) {
  const { items: all, close, refresh } = await pickGooglePhotosItems({ onStatus, signal });
  // `skip(item)` lets the caller handle some picks without downloading them.
  const items = skip ? all.filter((it) => !skip(it)) : all;
  onPicked?.(items.length);
  let listedAt = Date.now();
  const fresh = new Map(items.map((it) => [it.id, it]));
  const relist = async () => {
    for (const it of await refresh()) fresh.set(it.id, it);
    listedAt = Date.now();
  };
  const download = async (it, video) => {
    let relisted = false;
    for (let attempt = 0; ; attempt++) {
      if (Date.now() - listedAt > 45 * 60_000) await relist();
      const mf = (fresh.get(it.id) || it).mediaFile || {};
      try {
        const r = await fetchPhotosMedia(`${mf.baseUrl}=${video ? 'dv' : 'd'}`);
        return await r.blob();
      } catch (err) {
        if ((err?.status === 403 || err?.status === 401) && !relisted) {
          relisted = true;
          await relist().catch(() => {});
          continue;
        }
        const network = !err?.status && /Failed to fetch|NetworkError|network|aborted/i.test(err?.message || '');
        if (network && attempt < 2) {
          onStatus?.(`Connection dropped, retrying ${mf.filename || 'item'}…`);
          await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
  };
  const files = [];
  const failed = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const mf = it.mediaFile || {};
    const video = it.type === 'VIDEO';
    const procStatus = mf.mediaFileMetadata?.videoMetadata?.processingStatus;
    onStatus?.(`Downloading ${i + 1} of ${items.length}…`, i / items.length);
    try {
      if (video && procStatus && procStatus !== 'READY') {
        throw new Error(`still processing in Google Photos (${procStatus})`);
      }
      const blob = await download(it, video);
      const file = new File([blob], mf.filename || (video ? 'video.mp4' : 'photo.jpg'), {
        type: mf.mimeType || blob.type,
        lastModified: it.createTime ? Date.parse(it.createTime) : Date.now(),
      });
      if (it.createTime) file.takenAtHint = Date.parse(it.createTime);
      if (onFile) await onFile(file);
      else files.push(file);
    } catch (err) {
      const hasProxy = !!photosProxyUrl();
      const isCors = /Failed to fetch|NetworkError|CORS/i.test(err?.message || '');
      logError(err, {
        source: 'Google Photos Picker',
        context: {
          file: mf.filename || '(unnamed)',
          itemType: it.type || 'unknown',
          mime: mf.mimeType || 'unknown',
          processingStatus: procStatus || undefined,
          proxyConfigured: hasProxy ? 'yes' : 'no',
          endpoint: err?.endpoint,
          httpStatus: err?.status,
          note: isCors
            ? (hasProxy ? 'Network or CORS error reaching configured proxy' : 'Browser video download blocked without Google Photos proxy')
            : undefined,
        },
      });
      const reason = isCors
        ? (hasProxy
          ? 'The connection dropped while downloading (tried 3 times). Try this one again.'
          : 'Needs the Google Photos video proxy (set up in Settings → Google Photos video proxy)')
        : (err?.message || String(err));
      failed.push(`${mf.filename || 'item'}: ${reason}`);
    }
  }
  close();
  return { files, failed, skipped: all.length - items.length };
}

