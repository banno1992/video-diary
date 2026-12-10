import './styles.css';
import * as P from './project.js';
import * as db from './db.js';
import * as G from './google.js';
import * as S from './sync.js';
import * as M from './media.js';
import { loadFontStylesheet } from './compose.js';
import { appState } from './state.js';
import { queueUnscanned } from './moments.js';
import { h, fill, toast, errorToast, releaseUrls, backgroundProgress, keepAwake } from './ui.js';
import { logError } from './errors.js';
import { icon } from './icons.js';
import { calendarView } from './views/calendar.js';
import { inboxView } from './views/inbox.js';
import { dayView } from './views/day.js';
import { designView } from './views/design.js';
import { exportView } from './views/export.js';
import { settingsView } from './views/settings.js';

window.addEventListener('error', (e) => {
  logError(e.error || e.message || 'Uncaught error', {
    source: 'Uncaught Error',
    context: e.filename ? { file: e.filename, line: e.lineno, col: e.colno } : null,
  });
});
window.addEventListener('unhandledrejection', (e) => {
  logError(e.reason || 'Unhandled promise rejection', { source: 'Unhandled Promise' });
});

// ---------- shell (Sage header + hero band + curved cream sheet + nav) ----------
const app = document.getElementById('app');
const brandLabel = h('span', { class: 'brand-title' }, 'Video Diary');
const brandLink = h('a', { href: '#/', class: 'brand' },
  h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, '1s'),
  brandLabel,
);
const backToCalLink = h('a', { href: '#/', class: 'hdr-close', title: 'Back to calendar', 'aria-label': 'Back to calendar', hidden: true },
  icon('close', 18),
);

const navDefs = [
  ['#/', 'Calendar', 'calendar'],
  ['#/inbox', 'Inbox', 'inbox'],
  ['#/design', 'Date style', 'design'],
  ['#/export', 'Export', 'export'],
  ['#/settings', 'Settings', 'settings'],
];

const deskInboxBadge = h('span', { class: 'nav-badge' });
const mobInboxBadge = h('span', { class: 'nav-badge' });
appState.badges = [deskInboxBadge, mobInboxBadge];

const desktopNav = h('nav', { class: 'desknav', 'aria-label': 'Primary' },
  navDefs.map(([href, label, ico]) =>
    h('a', { href, 'data-route': href },
      icon(ico, 17),
      h('span', {}, label),
      href === '#/inbox' ? deskInboxBadge : null,
    )),
);

const syncIconSlot = h('span', { class: 'sync-ico' });
const syncText = h('span', { class: 'sync-text' }, 'Local only');
const syncPill = h('button', {
  class: 'sync-pill local',
  title: 'Google Drive backup status',
  onclick: () => runSync(true),
}, syncIconSlot, syncText);

const header = h('header', { class: 'topbar' },
  h('div', { class: 'topbar-left' }, backToCalLink, brandLink),
  desktopNav,
  syncPill,
);

const heroBand = h('section', { class: 'sage-hero', id: 'hero' });
const main = h('main', { id: 'view', class: 'sheet-body' });
const sheet = h('div', { class: 'sheet', id: 'sheet' },
  h('div', { class: 'sheet-handle', 'aria-hidden': 'true' }),
  main,
);

const bottomNav = h('nav', { class: 'bottomnav', 'aria-label': 'Primary' },
  navDefs.map(([href, label, ico]) =>
    h('a', { href, 'data-route': href },
      h('span', { class: 'nav-pill' }, icon(ico, 20)),
      h('span', { class: 'nav-label' }, label),
      href === '#/inbox' ? mobInboxBadge : null,
    )),
);

app.append(header, heroBand, sheet, bottomNav);

appState.setHero = (...children) => {
  fill(heroBand, ...children);
  heroBand.hidden = !heroBand.childNodes.length;
};
appState.setBrandTitle = (title) => {
  const t = (title || '').trim() || 'Video Diary';
  brandLabel.textContent = t;
  document.title = t;
};

// Capture Android Chrome PWA install prompt when available.
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  appState.installPrompt = e;
});

// ---------- routing (with unsaved-edit guard) ----------
let cleanup = null;
let currentHash = location.hash || '#/';
let suppressHash = false;
let routeSeq = 0;

async function route() {
  if (suppressHash) {
    suppressHash = false;
    return;
  }
  const nextHash = location.hash || '#/';
  if (appState.beforeRoute && nextHash !== currentHash) {
    const ok = await appState.beforeRoute(nextHash);
    if (!ok) {
      suppressHash = true;
      location.hash = currentHash;
      return;
    }
  }
  const seq = ++routeSeq;
  currentHash = nextHash;
  appState.beforeRoute = null;

  const [path, query = ''] = nextHash.slice(1).split('?');
  const params = new URLSearchParams(query);
  const parts = path.split('/').filter(Boolean);

  cleanup?.();
  cleanup = null;
  releaseUrls();
  // Remove any floating action buttons attached to the sheet by the previous view.
  for (const fab of sheet.querySelectorAll('.sheet-fab, .import-fab')) fab.remove();
  main.replaceChildren();
  appState.setHero();
  window.scrollTo(0, 0);

  const isWelcome = !P.isSetUp() && parts[0] !== 'settings';
  const isDay = !isWelcome && parts[0] === 'day';
  app.classList.toggle('is-welcome', isWelcome);
  backToCalLink.hidden = !isDay;
  brandLink.hidden = isDay;

  for (const navEl of [desktopNav, bottomNav]) {
    for (const a of navEl.querySelectorAll('a')) {
      const r = a.dataset.route;
      a.classList.toggle('active', r === '#/' ? parts.length === 0 || parts[0] === 'day' : nextHash.startsWith(r));
    }
  }

  try {
    let view;
    if (isWelcome) view = await calendarView(params);
    else if (parts[0] === 'day') view = await dayView(parts[1], params);
    else if (parts[0] === 'inbox') view = await inboxView(params);
    else if (parts[0] === 'design') view = await designView(params);
    else if (parts[0] === 'export') view = await exportView(params);
    else if (parts[0] === 'settings') view = await settingsView(params);
    else view = await calendarView(params);

    if (seq !== routeSeq) {
      view?.cleanup?.();
      return;
    }
    main.append(view.el || view);
    if (view.fab) sheet.append(...[].concat(view.fab));
    cleanup = view.cleanup || null;
  } catch (err) {
    if (seq !== routeSeq) return;
    errorToast(err);
    main.append(h('div', { class: 'card' },
      h('p', {}, 'Something went wrong.'),
      h('a', { class: 'btn primary', href: '#/' }, 'Back to calendar'),
    ));
  }
}
window.addEventListener('hashchange', route);

// ---------- sync ----------
let syncTimer = null;
let syncing = false;

async function updateSyncStatus() {
  if (syncing) {
    syncPill.className = 'sync-pill syncing';
    fill(syncIconSlot, icon('sync', 14, 'spin'));
    syncText.textContent = 'Syncing…';
    syncPill.title = 'Syncing with Google Drive';
    return;
  }
  if (!G.isConfigured()) {
    syncPill.className = 'sync-pill local';
    fill(syncIconSlot, icon('cloudOff', 14));
    syncText.textContent = 'Local only';
    syncPill.title = 'Stored on this device. Set up Google Drive in Settings to back up.';
    return;
  }
  const dirty = await S.isDirty();
  const hasEverSynced = !!S.lastSync();
  if (dirty || !hasEverSynced) {
    syncPill.className = 'sync-pill dirty';
    fill(syncIconSlot, icon('cloudUp', 14));
    syncText.textContent = 'Unsaved';
    syncPill.title = 'Changes not backed up yet — tap to sync';
  } else {
    syncPill.className = 'sync-pill clean';
    fill(syncIconSlot, icon('cloudCheck', 14));
    syncText.textContent = 'Backed up';
    syncPill.title = 'Backed up to Google Drive';
  }
}

async function runSync(interactive = false) {
  if (!G.isConfigured()) {
    if (interactive) {
      toast('Set up Google Drive backup in Settings when ready.');
      location.hash = '#/settings';
    }
    return;
  }
  if (!G.isSignedIn() && !interactive) return;
  if (!interactive && !(await S.isDirty())) return;
  clearTimeout(syncTimer);
  syncing = true;
  updateSyncStatus();
  let ok = false;
  try {
    if (!G.isSignedIn()) await G.signIn();
    await S.sync({ onStatus: (s) => { if (s) syncPill.title = s; } });
    ok = true;
    if (interactive) toast('Synced with Google Drive ✓');
  } catch (err) {
    if (interactive) errorToast(err, { source: 'Drive Sync' });
    else {
      console.warn('Background sync failed', err);
      logError(err, { source: 'Background Sync' });
    }
  } finally {
    syncing = false;
    await updateSyncStatus();
    // If new edits arrived while this sync was running, pick them up shortly.
    if (ok && G.isSignedIn() && localStorage.getItem('autoSync') !== '0' && (await S.isDirty())) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => runSync(false), 8000);
    }
  }
}

appState.syncNow = runSync;

P.onChange((proj, info = {}) => {
  appState.setBrandTitle(proj?.settings?.title);
  appState.refreshInboxCount();
  updateSyncStatus();
  if (!info.fromSync) {
    clearTimeout(syncTimer);
    if (localStorage.getItem('autoSync') !== '0') syncTimer = setTimeout(() => runSync(false), 8000);
  }
});
window.addEventListener('vd-jobs', () => appState.refreshInboxCount());

// ---------- files shared from Google Photos ----------
async function receiveShared() {
  const prog = backgroundProgress('Adding');
  const release = await keepAwake();
  try {
    const added = await M.takeSharedFiles({
      onProgress: (i, n) => prog.update(n ? i / n : 1, n ? `${Math.min(i + 1, n)}/${n}` : ''),
    });
    const sum = M.importSummary(added);
    if (sum.text) toast(sum.text, sum.error ? { error: true, ms: 10000, log: false } : {});
    await appState.refreshInboxCount();
    // Skipped duplicates still count for jumping to their day.
    window.dispatchEvent(new CustomEvent('vd-inbox-changed'));
    return [...sum.ok, ...sum.skipped];
  } finally {
    release();
    prog.close();
  }
}

// ---------- start ----------
async function start() {
  const proj = await P.load();
  // Lazy-load only the active overlay font on startup (all 16 load when opening Date style).
  loadFontStylesheet(proj.overlay.font);
  appState.setBrandTitle(proj.settings.title);
  navigator.storage?.persist?.().catch(() => {});
  await appState.refreshInboxCount();
  updateSyncStatus();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW failed', e));
  }

  const params = new URLSearchParams(location.search);
  const shareId = params.get('shared');
  if (shareId) history.replaceState(null, '', location.pathname + (location.hash || '#/inbox'));
  route();
  if (shareId) handleShare(shareId).catch((err) => errorToast(err, { source: 'Share Target' }));
  // Scan older inbox videos for their best moments once things have settled.
  setTimeout(() => queueUnscanned().catch(() => {}), 4000);
  // Look again for dates in items imported before date checks got stricter.
  setTimeout(async () => {
    const n = await M.redateInbox().catch(() => 0);
    if (!n) return;
    await appState.refreshInboxCount();
    window.dispatchEvent(new CustomEvent('vd-inbox-changed'));
    const undated = (await M.inboxItems()).filter((i) => i.undated).length;
    if (undated) toast(`${undated} inbox item${undated === 1 ? ' has' : 's have'} no date saved in ${undated === 1 ? 'it' : 'them'}. See "No date found" in the Inbox.`, { ms: 8000 });
  }, 1500);
}

// Shared files arrive in the background (see public/sw.js). Show how much
// has come through, then read them into the inbox.
async function waitForShare(id) {
  if (id === '1') return; // older app version: files were stored before opening
  const prog = backgroundProgress('Receiving');
  prog.update(0, '');
  const mb = (n) => (n / 1e6).toFixed(n > 1e8 ? 0 : 1);
  let lastNews = Date.now();
  let finished = null;
  const done = new Promise((resolve, reject) => { finished = { resolve, reject }; });
  const onMsg = (e) => {
    const m = e.data || {};
    if (m.id !== id) return;
    lastNews = Date.now();
    if (m.type === 'share-progress') {
      if (m.storing) prog.update(1, '· saving');
      else if (m.total) prog.update(m.received / m.total, `${mb(m.received)}/${mb(m.total)} MB`);
      else prog.update(null, `${mb(m.received)} MB`);
    } else if (m.type === 'share-done') finished.resolve();
    else if (m.type === 'share-failed') finished.reject(new Error(m.error || 'Sharing failed'));
  };
  navigator.serviceWorker?.addEventListener('message', onMsg);
  navigator.serviceWorker?.startMessages?.();
  // Also check the saved status, in case a message was missed.
  const poll = setInterval(async () => {
    const st = await db.get('kv', `share:${id}`).catch(() => null);
    if (st?.state === 'done') finished.resolve();
    else if (st?.state === 'failed') finished.reject(new Error(st.error || 'Sharing failed'));
    else if (Date.now() - lastNews > (st ? 120000 : 20000)) finished.reject(new Error('The shared files never arrived. Try sharing again.'));
  }, 1000);
  try {
    await done;
  } finally {
    clearInterval(poll);
    navigator.serviceWorker?.removeEventListener('message', onMsg);
    db.del('kv', `share:${id}`).catch(() => {});
    prog.close();
  }
}

async function handleShare(id) {
  const openedOn = location.hash;
  await waitForShare(id);
  const ok = await receiveShared();
  // Moved on to something else while the files came in? Don't pull them away.
  if (ok.length && location.hash !== openedOn) {
    toast(`${ok.length} shared item${ok.length === 1 ? '' : 's'} added to the inbox`);
    return;
  }
  if (ok.length) {
    const daysShared = [...new Set(ok.map((i) => i.dayKey))];
    const target = daysShared.length === 1 && P.isSetUp() ? `#/day/${daysShared[0]}` : '#/inbox';
    // Already showing the inbox (opened straight away while files arrived)? Redraw it.
    if (location.hash === target) route();
    else location.hash = target;
  }
}

start().catch(errorToast);
