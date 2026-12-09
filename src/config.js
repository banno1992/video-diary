// Google OAuth "Web application" client ID. This is not a secret: it only
// works from the web addresses listed on the client in Google Cloud.
// It can also be pasted in the app's Settings screen.
export const GOOGLE_CLIENT_ID = '659427739300-9socdghd4plval58hn589t2bka15sk9c.apps.googleusercontent.com';

export function clientId() {
  return localStorage.getItem('googleClientId') || GOOGLE_CLIENT_ID;
}

// Optional Cloudflare Worker URL (see worker/google-photos-proxy.js) used to
// stream Google Photos Picker video downloads (=dv) with CORS headers.
// Can be pasted in Settings or set here permanently.
export const GOOGLE_PHOTOS_PROXY = 'https://small-dew-e99a.jordanpbannister.workers.dev';

export function photosProxyUrl() {
  const raw = (localStorage.getItem('googlePhotosProxy') || GOOGLE_PHOTOS_PROXY || '').trim();
  return raw.replace(/\/+$/, '');
}

