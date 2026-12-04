import './styles.css';
import * as P from './project.js';
import * as G from './google.js';
import * as S from './sync.js';
import * as M from './media.js';
import { FONTS } from './project.js';
import { appState } from './state.js';
import { h, toast, errorToast, releaseUrls, progressDialog } from './ui.js';
import { calendarView } from './views/calendar.js';
import { inboxView } from './views/inbox.js';
import { dayView } from './views/day.js';
import { designView } from './views/design.js';
import { exportView } from './views/export.js';
import { settingsView } from './views/settings.js';

// ---------- fonts for the date overlay ----------
function loadGoogleFonts() {
  const fam = FONTS.map(([name, weights]) =>
    `family=${name.replace(/ /g, '+')}:wght@${weights.join(';')}`).join('&');
  document.head.append(h('link', { rel: 'stylesheet', href: `https://fonts.googleapis.com/css2?${fam}&display=swap` }));
}

// ---------- shell ----------
const app = document.getElementById('app');
const main = h('main', { id: 'view' });
const syncBtn = h('button', { class: 'icon-btn', title: 'Sync with Google Drive', onclick: () => runSync(true) }, '⟳');
const syncDot = h('span', { class: 'sync-dot' });
const header = h('header', { class: 'topbar' },
  h('a', { href: '#/', class: 'brand' }, 'Video Diary'),
  h('div', { class: 'sync' }, syncDot, syncBtn),
);
const navItems = [
  ['#/', 'Calendar', '▦'],
  ['#/inbox', 'Inbox', '⇩'],
  ['#/design', 'Date style', 'Aa'],
  ['#/export', 'Export', '▶'],
  ['#/settings', 'Settings', '⚙'],
];
const inboxBadge = h('span', { class: 'badge' });
const nav = h('nav', { class: 'bottomnav' },
  navItems.map(([href, label, icon]) =>
    h('a', { href, 'data-route': href }, h('span', { class: 'nav-icon' }, icon),
      h('span', {}, label), href === '#/inbox' ? inboxBadge : null)),
);
app.append(header, main, nav);

appState.badge = inboxBadge;

// ---------- routing ----------
let cleanup = null;
async function route() {
  const hash = location.hash || '#/';
  const [path, query = ''] = hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  const parts = path.split('/').filter(Boolean);
  cleanup?.();
  cleanup = null;
  releaseUrls();
  main.replaceChildren();
  window.scrollTo(0, 0);
  for (const a of nav.querySelectorAll('a')) {
    const r = a.dataset.route;
    a.classList.toggle('active', r === '#/' ? parts.length === 0 || parts[0] === 'day' : hash.startsWith(r));
  }
  try {
    let view;
    if (!P.isSetUp() && parts[0] !== 'settings') view = await calendarView(params);
    else if (parts[0] === 'day') view = await dayView(parts[1], params);
    else if (parts[0] === 'inbox') view = await inboxView(params);
    else if (parts[0] === 'design') view = await designView(params);
    else if (parts[0] === 'export') view = await exportView(params);
    else if (parts[0] === 'settings') view = await settingsView(params);
    else view = await calendarView(params);
    main.append(view.el || view);
    cleanup = view.cleanup || null;
  } catch (err) {
    errorToast(err);
    main.append(h('p', { class: 'pad' }, 'Something went wrong. ', h('a', { href: '#/' }, 'Back to calendar')));
  }
}
window.addEventListener('hashchange', route);

// ---------- sync ----------
let syncTimer = null;
async function updateSyncDot() {
  const dirty = await S.isDirty();
  syncDot.className = `sync-dot ${dirty ? 'dirty' : 'clean'}`;
  syncDot.title = dirty ? 'Changes not backed up yet' : 'Backed up';
}

async function runSync(interactive = false) {
  if (!G.isConfigured()) {
    if (interactive) {
      toast('Set up Google in Settings first.');
      location.hash = '#/settings';
    }
    return;
  }
  if (!G.isSignedIn() && !interactive) return;
  syncBtn.classList.add('spin');
  try {
    if (!G.isSignedIn()) await G.signIn();
    await S.sync({ onStatus: (s) => (syncBtn.title = s || 'Sync with Google Drive') });
    if (interactive) toast('Synced with Google Drive');
  } catch (err) {
    if (interactive) errorToast(err);
    else console.warn('Background sync failed', err);
  } finally {
    syncBtn.classList.remove('spin');
    updateSyncDot();
  }
}

appState.syncNow = runSync;

P.onChange(() => {
  updateSyncDot();
  clearTimeout(syncTimer);
  if (localStorage.getItem('autoSync') !== '0') syncTimer = setTimeout(() => runSync(false), 8000);
});

// ---------- files shared from Google Photos ----------
async function receiveShared() {
  const prog = progressDialog('Adding shared files');
  try {
    const added = await M.takeSharedFiles({
      onProgress: (i, n, name) => prog.update(n ? i / n : 1, name ? `Reading ${name}` : ''),
    });
    const ok = added.filter((a) => !a.error);
    const bad = added.filter((a) => a.error);
    if (ok.length) toast(`Added ${ok.length} item${ok.length === 1 ? '' : 's'} to your inbox`);
    if (bad.length) toast(`Couldn't read ${bad.length}: ${bad[0].error}`, { error: true, ms: 7000 });
    await appState.refreshInboxCount();
    return ok;
  } finally {
    prog.close();
  }
}

// ---------- start ----------
async function start() {
  loadGoogleFonts();
  await P.load();
  navigator.storage?.persist?.().catch(() => {});
  await appState.refreshInboxCount();
  updateSyncDot();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW failed', e));
  }

  const params = new URLSearchParams(location.search);
  if (params.has('shared')) {
    history.replaceState(null, '', location.pathname + (location.hash || '#/inbox'));
    const ok = await receiveShared();
    if (ok.length) {
      // one shared day? go straight to it
      const daysShared = [...new Set(ok.map((i) => i.dayKey))];
      location.hash = daysShared.length === 1 && P.isSetUp() ? `#/day/${daysShared[0]}` : '#/inbox';
    }
  }
  route();
}

start().catch(errorToast);
