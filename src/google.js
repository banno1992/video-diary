// Google sign-in, Drive backup/sync and the Google Photos Picker.
// Uses the browser-only token flow from Google Identity Services: there is
// no server, and the token lives in memory for about an hour.
import { clientId } from './config.js';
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
        if (resp.error) return reject(new Error(resp.error_description || resp.error));
        token = { access_token: resp.access_token, expiresAt: Date.now() + resp.expires_in * 1000 };
        localStorage.setItem('googleSignedIn', '1');
        resolve(token);
      },
      error_callback: (err) => reject(new Error(err.message || err.type || 'Sign-in cancelled')),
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

async function authToken() {
  if (!isSignedIn()) await signIn({ interactive: false }).catch(() => signIn());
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
  const endpoint = safeEndpointLabel(url, opts.method || 'GET');
  let res;
  try {
    res = await fetch(url, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: `Bearer ${await authToken()}` },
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

export async function downloadFile(fileId) {
  const res = await gfetch(`${DRIVE}/files/${fileId}?alt=media`);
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
      throw new Error('Google Photos picking was cancelled.');
    }
    const wait = parseFloat(s.pollingConfig?.pollInterval || '3s') * 1000 || 3000;
    await new Promise((r) => setTimeout(r, Math.max(2000, wait)));
    s = await (await gfetch(`${PICKER}/sessions/${session.id}`)).json();
  }

  const items = [];
  let pageToken = '';
  do {
    const url = `${PICKER}/mediaItems?sessionId=${session.id}&pageSize=100${pageToken ? '&pageToken=' + pageToken : ''}`;
    const page = await (await gfetch(url)).json();
    items.push(...(page.mediaItems || []));
    pageToken = page.nextPageToken;
  } while (pageToken);

  // Call close() once done with the items (their download links need the session).
  const close = () => gfetch(`${PICKER}/sessions/${session.id}`, { method: 'DELETE' }).catch(() => {});
  return { items, close };
}

export const pickedName = (it) => it.mediaFile?.filename || '';
export const pickedTime = (it) => (it.createTime ? new Date(it.createTime) : null);

export async function pickFromGooglePhotos({ onStatus, signal, skip } = {}) {
  const { items: all, close } = await pickGooglePhotosItems({ onStatus, signal });
  // `skip(item)` lets the caller handle some picks without downloading them.
  const items = skip ? all.filter((it) => !skip(it)) : all;
  const files = [];
  const failed = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const mf = it.mediaFile || {};
    const video = it.type === 'VIDEO';
    const procStatus = mf.mediaFileMetadata?.videoMetadata?.processingStatus;
    onStatus?.(`Downloading ${i + 1} of ${items.length}…`);
    try {
      if (video && procStatus && procStatus !== 'READY') {
        throw new Error(`still processing in Google Photos (${procStatus})`);
      }
      const r = await gfetch(`${mf.baseUrl}=${video ? 'dv' : 'd'}`);
      const blob = await r.blob();
      const file = new File([blob], mf.filename || (video ? 'video.mp4' : 'photo.jpg'), {
        type: mf.mimeType || blob.type,
        lastModified: it.createTime ? Date.parse(it.createTime) : Date.now(),
      });
      if (it.createTime) file.takenAtHint = Date.parse(it.createTime);
      files.push(file);
    } catch (err) {
      const isCors = /Failed to fetch|NetworkError|CORS/i.test(err?.message || '');
      logError(err, {
        source: 'Google Photos Picker',
        context: {
          file: mf.filename || '(unnamed)',
          itemType: it.type || 'unknown',
          mime: mf.mimeType || 'unknown',
          processingStatus: procStatus || undefined,
          endpoint: err?.endpoint,
          httpStatus: err?.status,
          note: isCors ? 'Browser download blocked (CORS on media baseUrl)' : undefined,
        },
      });
      const reason = isCors
        ? 'Google blocked browser download (use Share from the Google Photos app instead)'
        : (err?.message || String(err));
      failed.push(`${mf.filename || 'item'}: ${reason}`);
    }
  }
  close();
  return { files, failed, skipped: all.length - items.length };
}
