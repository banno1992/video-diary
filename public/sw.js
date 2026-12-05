// Service worker: makes the app work offline and receives files shared
// from other apps (e.g. Google Photos > Share > Video Diary).
const CACHE = 'video-diary-v2';
const DB_NAME = 'video-diary'; // keep in sync with src/db.js
const DB_VERSION = 1;
const STORES = ['kv', 'inbox', 'assets', 'shared'];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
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
  await new Promise((resolve, reject) => {
    const t = db.transaction('shared', 'readwrite');
    t.objectStore('shared').put({ files, at: Date.now() }, `${Date.now()}-${Math.random()}`);
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith((async () => {
      try {
        const form = await req.formData();
        const files = form.getAll('media').filter((f) => f && typeof f !== 'string');
        if (files.length) await storeShared(files);
      } catch (err) {
        console.error('share failed', err);
      }
      return Response.redirect(new URL('./?shared=1#/inbox', self.registration.scope).href, 303);
    })());
    return;
  }

  if (req.method !== 'GET') return;
  const sameOrigin = url.origin === self.location.origin;
  const isFont = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  if (!sameOrigin && !isFont) return; // Google APIs etc. go straight to the network

  // Pages: network first so updates arrive; everything else: cache first.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        const c = await caches.open(CACHE);
        c.put('./', res.clone());
        return res;
      } catch {
        return (await caches.match('./')) || Response.error();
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
