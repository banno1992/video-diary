import * as P from '../project.js';
import * as G from '../google.js';
import * as S from '../sync.js';
import * as M from '../media.js';
import { appState } from '../state.js';
import { GOOGLE_CLIENT_ID } from '../config.js';
import { h, fill, toast, errorToast, confirmDialog, fmtBytes } from '../ui.js';
import { usedSourceIds } from './inbox.js';

export async function settingsView() {
  const project = P.get();
  const s = project.settings;
  const el = h('div', { class: 'settings pad' });

  async function render() {
    const est = await navigator.storage?.estimate?.().catch(() => null);
    const inbox = await M.inboxItems();
    const used = usedSourceIds();
    const last = S.lastSync();
    const start = h('input', { type: 'date', class: 'input', value: s.startDate || '' });
    const len = h('input', { type: 'number', class: 'input', min: 1, max: 1000, value: s.length });
    const clientInput = h('input', { class: 'input', placeholder: '1234-abc.apps.googleusercontent.com', value: localStorage.getItem('googleClientId') || '' });

    fill(el, 
      h('h2', {}, 'Settings'),
      h('section', { class: 'card' },
        h('h3', {}, 'Diary dates'),
        h('label', { class: 'field' }, h('span', {}, 'Start date'), start),
        h('label', { class: 'field' }, h('span', {}, 'Number of days'), len),
        h('button', { class: 'btn primary', onclick: async () => {
          if (!start.value) return toast('Pick a start date');
          await P.updateSettings({ startDate: start.value, length: Math.max(1, Number(len.value) || 365) });
          toast('Saved');
        } }, 'Save dates')),

      h('section', { class: 'card' },
        h('h3', {}, 'Google Drive backup'),
        !GOOGLE_CLIENT_ID && h('label', { class: 'field' },
          h('span', {}, 'Google Client ID (from Google Cloud, see the setup guide)'), clientInput,
          h('button', { class: 'btn small', onclick: () => {
            localStorage.setItem('googleClientId', clientInput.value.trim());
            toast('Saved');
            render();
          } }, 'Save ID')),
        G.isConfigured() ? [
          h('p', {}, G.isSignedIn() ? 'Signed in ✓' : G.wasSignedIn() ? 'Signed in before. Tap Sync to reconnect.' : 'Not signed in.'),
          h('p', { class: 'muted small' }, last ? `Last synced ${new Date(last).toLocaleString()}` : 'Never synced'),
          h('div', { class: 'row wrap' },
            h('button', { class: 'btn primary', onclick: async () => { await appState.syncNow(true); render(); } }, 'Sync now'),
            G.isSignedIn() && h('button', { class: 'btn', onclick: () => { G.signOut(); render(); } }, 'Sign out')),
          h('label', { class: 'check' }, h('input', {
            type: 'checkbox', checked: localStorage.getItem('autoSync') !== '0',
            onchange: (e) => localStorage.setItem('autoSync', e.target.checked ? '1' : '0'),
          }), 'Back up automatically after changes'),
          h('p', { class: 'muted small' }, 'Everything is kept in a "Video Diary" folder in your Google Drive. The app can only see files it made itself.'),
        ] : h('p', { class: 'muted small' }, 'Add a Client ID to turn on backup and the Google Photos picker.'),
      ),

      h('section', { class: 'card' },
        h('h3', {}, 'This device'),
        h('p', {}, `${inbox.length} item(s) in the inbox, ${inbox.filter((i) => used.has(i.id)).length} already used.`),
        est && h('p', { class: 'muted small' }, `Using ${fmtBytes(est.usage || 0)} of storage on this device.`),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn', onclick: async () => {
            const ids = inbox.filter((i) => used.has(i.id)).map((i) => i.id);
            if (!ids.length) return toast('Nothing to clear');
            if (!(await confirmDialog(`Remove ${ids.length} used original(s) from this device? Their saved clips and photos stay in the diary, but you won't be able to pick a different second from them.`, 'Remove'))) return;
            for (const id of ids) await M.removeInbox(id);
            await appState.refreshInboxCount();
            render();
          } }, 'Free up space: remove used originals')),
      ),

      h('section', { class: 'card' },
        h('h3', {}, 'Install on your phone'),
        h('p', { class: 'small' }, 'In Chrome, tap ⋮ then "Add to Home screen" (or "Install app"). Once installed, Video Diary appears in the Share menu of Google Photos.'),
      ),
    );
  }
  await render();
  return el;
}
