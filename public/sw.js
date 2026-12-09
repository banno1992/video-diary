// Service worker: makes the app work offline and receives files shared
// from other apps (e.g. Google Photos > Share > Video Diary).
const CACHE = 'video-diary-v12';
// Smile/laugh models and their WebAssembly (~45 MB): kept across app updates.
const MODEL_CACHE = 'video-diary-models-v1';
const DB_NAME = 'video-diary'; // keep in sync with src/db.js
const DB_VERSION = 1;
const STORES = ['kv', 'inbox', 'assets', 'shared'];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE && k !== MODEL_CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeShared(files) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction('shared', 'readwrite');
      t.objectStore('shared').put({ files, at: Date.now() }, `${Date.now()}-${Math.random()}`);
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function setShareStatus(id, status) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction('kv', 'readwrite');
      t.objectStore('kv').put({ ...status, at: Date.now() }, `share:${id}`);
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function broadcast(msg) {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const c of all) c.postMessage(msg);
}

// Reads the shared files after the app has already opened, sending
// progress messages so the app can show a "Receiving…" bar.
async function receiveShare(req, id) {
  const total = Number(req.headers.get('content-length')) || 0;
  try {
    await setShareStatus(id, { state: 'receiving', total });
    let form;
    if (req.body && typeof TransformStream !== 'undefined') {
      let received = 0, last = 0;
      const counter = new TransformStream({
        transform(chunk, ctrl) {
          received += chunk.byteLength;
          const now = Date.now();
          if (now - last > 150) { last = now; broadcast({ type: 'share-progress', id, received, total }); }
          ctrl.enqueue(chunk);
        },
      });
      form = await new Response(req.body.pipeThrough(counter), {
        headers: { 'content-type': req.headers.get('content-type') || '' },
      }).formData();
    } else {
      form = await req.formData();
    }
    const files = form.getAll('media').filter((f) => f && typeof f !== 'string');
    broadcast({ type: 'share-progress', id, received: total, total, storing: true });
    if (files.length) await storeShared(files);
    await setShareStatus(id, { state: 'done', count: files.length });
    broadcast({ type: 'share-done', id, count: files.length });
  } catch (err) {
    console.error('share failed', err);
    await setShareStatus(id, { state: 'failed', error: String(err && err.message || err) }).catch(() => {});
    broadcast({ type: 'share-failed', id, error: String(err && err.message || err) });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    // Open the app straight away; the files are read in the background.
    const id = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    event.respondWith(Response.redirect(new URL(`./?shared=${id}#/inbox`, self.registration.scope).href, 303));
    event.waitUntil(receiveShare(req, id));
    return;
  }

  if (req.method !== 'GET') return;
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  const isModel = (url.host === 'storage.googleapis.com' && url.pathname.startsWith('/mediapipe-models/')) ||
    (sameOrigin && url.pathname.includes('/mediapipe/'));
  if (!sameOrigin && !isFont && !isModel) return; // Google APIs etc. go straight to the network

  if (isModel) {
    event.respondWith((async () => {
      const c = await caches.open(MODEL_CACHE);
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone());
      return res;
    })());
    return;
  }

  // Pages & webmanifest: network first so app and icon updates arrive immediately.
  const isManifest = sameOrigin && url.pathname.endsWith('.webmanifest');
  if (req.mode === 'navigate' || isManifest) {
    const cacheKey = req.mode === 'navigate' ? './' : req;
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) {
          const c = await caches.open(CACHE);
          c.put(cacheKey, res.clone());
        }
        return res;
      } catch {
        return (await caches.match(cacheKey)) || Response.error();
      }
    })());
    return;
  }
  event.respondWith((async () => {
    const hit = await caches.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') (await caches.open(CACHE)).put(req, res.clone());
    return res;
  })());
});
