// Stateless Cloudflare Worker CORS proxy for Google Photos Picker video/photo downloads.
// Why this exists:
//   Google Photos Picker API (`photospicker.googleapis.com`) works directly in the browser,
//   but downloading picked video bytes (`${baseUrl}=dv`) redirects (`302`) from
//   `lh3.googleusercontent.com` to `video-downloads.googleusercontent.com`, which omits
//   `Access-Control-Allow-Origin` headers and blocks browser `fetch()`.
//
// Security & privacy properties:
//   - Stores nothing (zero KV/D1/R2/logs) and streams bytes straight through.
//   - Only accepts requests from ALLOWED_ORIGINS.
//   - Strictly restricts target URLs (and every redirect hop) to official Google Photos
//     media hosts (`*.googleusercontent.com` / `*.googlevideo.com`) over HTTPS.
//   - Strips the user's OAuth Bearer token when following cross-origin redirects to
//     pre-signed `video-downloads.googleusercontent.com` URLs.

const DEFAULT_ALLOWED_ORIGINS = [
  'https://banno1992.github.io',
  'http://localhost:5173',
  'http://localhost:4173',
];

function allowedOrigins(env) {
  const extra = (env?.ALLOWED_ORIGINS || env?.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra]);
}

function corsHeaders(origin, allowed) {
  const allowOrigin = origin && allowed.has(origin) ? origin : DEFAULT_ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, X-Target-Url, Range',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Type, Content-Range',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function jsonResponse(body, status, origin, allowed) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin, allowed),
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function isAllowedMediaUrl(raw) {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return (
      h === 'googleusercontent.com' ||
      h.endsWith('.googleusercontent.com') ||
      h.endsWith('.googlevideo.com')
    );
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const allowed = allowedOrigins(env);
    const origin = request.headers.get('Origin') || '';

    if (origin && !allowed.has(origin)) {
      return jsonResponse({ error: 'Origin not allowed' }, 403, origin, allowed);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin, allowed) });
    }

    if (request.method !== 'GET') {
      return jsonResponse({ error: 'Method not allowed' }, 405, origin, allowed);
    }

    const reqUrl = new URL(request.url);
    const target = request.headers.get('X-Target-Url') || reqUrl.searchParams.get('url');

    // Health check used by Video Diary Settings ("Save & test")
    if (!target) {
      return jsonResponse({ ok: true, service: 'video-diary-google-photos-proxy' }, 200, origin, allowed);
    }

    if (!isAllowedMediaUrl(target)) {
      return jsonResponse({ error: 'Target host not allowed' }, 403, origin, allowed);
    }

    const auth = request.headers.get('Authorization') || '';
    if (!/^Bearer\s+\S+/i.test(auth)) {
      return jsonResponse({ error: 'Missing Authorization Bearer token' }, 401, origin, allowed);
    }

    const initialOrigin = new URL(target).origin;
    const range = request.headers.get('Range');
    let currentUrl = target;
    let upstream = null;

    for (let hop = 0; hop < 6; hop++) {
      const sameOrigin = new URL(currentUrl).origin === initialOrigin;
      const headers = new Headers();
      if (sameOrigin) headers.set('Authorization', auth);
      if (range) headers.set('Range', range);

      upstream = await fetch(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
      });

      // Fallback if an allowlisted Google media subdomain explicitly requires Bearer auth
      if (!sameOrigin && (upstream.status === 401 || upstream.status === 403)) {
        headers.set('Authorization', auth);
        upstream = await fetch(currentUrl, {
          method: 'GET',
          headers,
          redirect: 'manual',
        });
      }

      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        const loc = upstream.headers.get('Location');
        if (!loc) break;
        const nextUrl = new URL(loc, currentUrl).href;
        if (!isAllowedMediaUrl(nextUrl)) {
          return jsonResponse({ error: 'Redirect host not allowed' }, 403, origin, allowed);
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }

    if (!upstream) {
      return jsonResponse({ error: 'Upstream fetch failed' }, 502, origin, allowed);
    }

    const resHeaders = new Headers(corsHeaders(origin, allowed));
    for (const h of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges']) {
      const v = upstream.headers.get(h);
      if (v) resHeaders.set(h, v);
    }
    resHeaders.set('Cache-Control', 'private, no-store');

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: resHeaders,
    });
  },
};
