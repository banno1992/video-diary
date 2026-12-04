// Shared bits of app state the screens need.
import * as M from './media.js';

export const appState = {
  inboxCount: 0,
  badge: null, // set by main.js
  syncNow: null, // set by main.js: (interactive) => Promise
  async refreshInboxCount() {
    const items = await M.inboxItems();
    this.inboxCount = items.length;
    if (this.badge) this.badge.textContent = items.length ? String(items.length) : '';
    return items;
  },
};
