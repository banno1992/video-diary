// Shared bits of app state the screens need.
import * as M from './media.js';
import * as P from './project.js';

export const appState = {
  inboxCount: 0,
  waitingCount: 0,
  badges: [], // badge elements in mobile + desktop nav (set by main.js)
  syncNow: null, // set by main.js: (interactive) => Promise
  setHero: null, // set by main.js: (...nodes) => void
  setBrandTitle: null, // set by main.js: (title) => void
  beforeRoute: null, // optional async () => boolean guard for unsaved edits
  lastEditedDay: null, // remembers the day you edited so Calendar scrolls back to it
  installPrompt: null, // captured beforeinstallprompt event for Android PWA install
  async refreshInboxCount() {
    const items = await M.inboxItems();
    const used = new Set();
    const days = P.get()?.days || {};
    for (const d of Object.values(days)) {
      if (d.deleted) continue;
      if (d.clip?.sourceId) used.add(d.clip.sourceId);
      for (const p of d.photos || []) if (p.sourceId) used.add(p.sourceId);
    }
    const waiting = items.filter((i) => !used.has(i.id)).length;
    this.inboxCount = items.length;
    this.waitingCount = waiting;
    for (const b of this.badges) {
      b.textContent = waiting ? String(waiting) : '';
    }
    return items;
  },
};

export function isDarkMode() {
  return localStorage.getItem('theme') === 'dark';
}

export function setDarkMode(on) {
  const dark = !!on;
  localStorage.setItem('theme', dark ? 'dark' : 'light');
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#23291e' : '#839562');
}

