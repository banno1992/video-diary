// Persistent, privacy-safe diagnostic error log stored in localStorage so it
// survives reloads and remains readable even if IndexedDB fails.
const STORAGE_KEY = 'vd_error_log';
const MAX_ENTRIES = 60;

let memoryFallback = [];

export function redact(input) {
  if (!input) return '';
  return String(input)
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/\bya29\.[A-Za-z0-9._-]+/g, '[REDACTED_TOKEN]')
    .replace(/https?:\/\/([a-z0-9.-]*googleusercontent\.com)\/[^\s)'"=]+(=[a-z0-9-]+)?/gi, (_, host, param = '') => `https://${host}/[redacted-media-url]${param}`)
    .replace(/https?%3A%2F%2F([a-z0-9.-]*googleusercontent\.com)%2F[^\s&)'"]+/gi, (_, host) => `https://${host}/[redacted-media-url]`)
    .replace(/upload_id=[^\s&)'"]+/gi, 'upload_id=[redacted]');
}

function readRaw() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return memoryFallback;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return memoryFallback;
  }
}

function writeRaw(list) {
  memoryFallback = list;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // localStorage quota exceeded or unavailable; memoryFallback keeps session entries.
  }
}

export function getErrorLog() {
  return readRaw();
}

export function clearErrorLog() {
  memoryFallback = [];
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('vd-error-log'));
}

function buildDetail(errOrMsg, context) {
  const lines = [];
  if (context && typeof context === 'object') {
    const pairs = Object.entries(context)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}: ${redact(typeof v === 'object' ? JSON.stringify(v) : v)}`);
    if (pairs.length) lines.push(pairs.join(' · '));
  }
  if (errOrMsg && typeof errOrMsg === 'object') {
    if (errOrMsg.endpoint && !context?.endpoint) lines.push(`endpoint: ${redact(errOrMsg.endpoint)}`);
    if (errOrMsg.status && !context?.httpStatus) lines.push(`httpStatus: ${errOrMsg.status}`);
    if (errOrMsg.name && errOrMsg.name !== 'Error') lines.push(`type: ${errOrMsg.name}`);
    if (errOrMsg.cause) lines.push(`cause: ${redact(errOrMsg.cause?.message || errOrMsg.cause)}`);
    if (errOrMsg.stack) {
      const stackLines = redact(errOrMsg.stack).split('\n').slice(0, 7).join('\n');
      lines.push(stackLines);
    }
  }
  return lines.join('\n').trim();
}

export function logError(errOrMsg, { source = 'App', context = null } = {}) {
  if (!errOrMsg) return null;
  if (errOrMsg?.name === 'AbortError') return null;

  const list = readRaw();

  // Avoid duplicate entries when an error is logged at catch-site and then passed to errorToast().
  if (typeof errOrMsg === 'object' && errOrMsg._vdLogId) {
    const existing = list.find((e) => e.id === errOrMsg._vdLogId);
    if (existing) {
      if (source && source !== 'App' && (existing.source === 'App' || existing.source === 'Toast')) {
        existing.source = source;
      }
      if (context) {
        const extra = buildDetail(null, context);
        if (extra && !existing.detail.includes(extra)) {
          existing.detail = [extra, existing.detail].filter(Boolean).join('\n');
        }
      }
      writeRaw(list);
      window.dispatchEvent(new CustomEvent('vd-error-log', { detail: existing }));
      return existing;
    }
  }

  const now = new Date();
  const message = redact(errOrMsg?.message || String(errOrMsg)).trim() || 'Unknown error';
  const detail = buildDetail(errOrMsg, context);
  const entry = {
    id: `${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    at: now.getTime(),
    iso: now.toISOString(),
    source: String(source || 'App'),
    route: (typeof location !== 'undefined' && location.hash) ? location.hash : '#/',
    message,
    detail,
  };

  if (typeof errOrMsg === 'object') {
    try { errOrMsg._vdLogId = entry.id; } catch { /* frozen object */ }
  }

  const updated = [entry, ...list].slice(0, MAX_ENTRIES);
  writeRaw(updated);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('vd-error-log', { detail: entry }));
  }
  return entry;
}

export function formatErrorLog(entries = getErrorLog()) {
  const standalone = typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator?.standalone === true);
  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';

  const header = [
    `Video Diary Error Log (${entries.length} ${entries.length === 1 ? 'entry' : 'entries'})`,
    `Exported: ${new Date().toISOString()}`,
    `Environment: ${standalone ? 'PWA standalone' : 'Browser tab'} · ${online ? 'Online' : 'Offline'}`,
    `User-Agent: ${ua}`,
    '---',
  ];

  if (!entries.length) {
    return `${header.join('\n')}\nNo errors recorded.`;
  }

  const body = entries.map((e, idx) => {
    const head = `${idx + 1}. [${e.iso}] [${e.source}] (${e.route || '#/'}) ${e.message}`;
    if (!e.detail) return head;
    const indented = e.detail.split('\n').map((l) => `   ${l}`).join('\n');
    return `${head}\n${indented}`;
  });

  return [header.join('\n'), ...body].join('\n\n');
}
