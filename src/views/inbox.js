// The inbox holds photos and videos brought into the app (shared from
// Google Photos, picked from files, or downloaded via the Google Photos
// picker), grouped by the day they were taken.
import * as M from '../media.js';
import * as G from '../google.js';
import * as P from '../project.js';
import { appState } from '../state.js';
import { h, fill, toast, errorToast, progressDialog, objectUrl, confirmDialog, fmtTime } from '../ui.js';
import { fromKey, monthName, weekdayName } from '../dates.js';

export function dayLabel(key) {
  const d = fromKey(key);
  return `${weekdayName(d.getDay(), true)} ${d.getDate()} ${monthName(d.getMonth(), true)} ${d.getFullYear()}`;
}

export async function importWithProgress(files) {
  const prog = progressDialog('Adding to inbox');
  try {
    const added = await M.importFiles(files, {
      onProgress: (i, n, name) => prog.update(n ? i / n : 1, name ? `Reading ${name}` : ''),
    });
    const ok = added.filter((a) => !a.error);
    const bad = added.filter((a) => a.error);
    if (ok.length) toast(`Added ${ok.length} item${ok.length === 1 ? '' : 's'}`);
    if (bad.length) toast(`Couldn't read ${bad.length}: ${bad[0].error}`, { error: true, ms: 7000 });
    await appState.refreshInboxCount();
    return ok;
  } finally {
    prog.close();
  }
}

export function importButtons(onAdded) {
  const fileInput = h('input', {
    type: 'file', accept: 'video/*,image/*', multiple: true, hidden: true,
    onchange: async () => {
      const files = [...fileInput.files];
      fileInput.value = '';
      if (files.length) onAdded(await importWithProgress(files));
    },
  });
  const photosBtn = h('button', {
    class: 'btn',
    onclick: async () => {
      const prog = progressDialog('Google Photos', { cancellable: true });
      try {
        if (!G.isSignedIn()) await G.signIn();
        const { files, failed } = await G.pickFromGooglePhotos({
          onStatus: (s) => prog.update(null, s),
          signal: prog.signal,
        });
        prog.close();
        if (failed.length) toast(`${failed.length} couldn't be downloaded: ${failed[0]}`, { error: true, ms: 8000 });
        if (files.length) onAdded(await importWithProgress(files));
      } catch (err) {
        prog.close();
        if (/Failed to fetch|NetworkError|CORS/i.test(err.message)) {
          errorToast(new Error('Google blocked the download in the browser. Use Share from the Google Photos app instead.'));
        } else errorToast(err);
      }
    },
  }, 'Google Photos picker');
  return h('div', { class: 'row wrap' },
    fileInput,
    h('button', { class: 'btn primary', onclick: () => fileInput.click() }, '+ Add photos / videos'),
    G.isConfigured() ? photosBtn : null,
  );
}

export function thumbTile(item, { selected = false, used = false, onclick } = {}) {
  return h('button', {
    class: `tile${selected ? ' selected' : ''}${used ? ' used' : ''}`,
    onclick,
    title: item.name,
  },
  item.thumb ? h('img', { src: objectUrl(item.thumb), alt: '', loading: 'lazy' }) : h('span', {}, item.kind),
  item.kind === 'video' ? h('span', { class: 'badge-tl' }, `${item.live ? 'LIVE ' : '▶ '}${item.duration < 10 ? item.duration.toFixed(1) + 's' : fmtTime(item.duration)}`) : null,
  used ? h('span', { class: 'badge-br' }, '✓ used') : null);
}

export function usedSourceIds() {
  const used = new Set();
  for (const d of Object.values(P.get().days)) {
    if (d.deleted) continue;
    if (d.clip?.sourceId) used.add(d.clip.sourceId);
    for (const p of d.photos || []) if (p.sourceId) used.add(p.sourceId);
  }
  return used;
}

export async function inboxView() {
  let items = await M.inboxItems();
  let selecting = false;
  const selected = new Set();
  const used = usedSourceIds();
  const list = h('div');
  const toolbar = h('div', { class: 'row wrap' });

  function render() {
    fill(toolbar, 
      h('button', { class: 'btn', onclick: () => { selecting = !selecting; selected.clear(); render(); } },
        selecting ? 'Done' : 'Select'),
      selecting && h('button', {
        class: 'btn', onclick: () => { items.filter((i) => used.has(i.id)).forEach((i) => selected.add(i.id)); render(); },
      }, 'Select used'),
      selecting && selected.size && h('button', {
        class: 'btn danger',
        onclick: async () => {
          if (!(await confirmDialog(`Remove ${selected.size} item(s) from this device's inbox? Days that already use them keep their clip or photo.`, 'Remove'))) return;
          for (const id of selected) await M.removeInbox(id);
          items = items.filter((i) => !selected.has(i.id));
          selected.clear();
          await appState.refreshInboxCount();
          render();
        },
      }, `Remove ${selected.size}`),
    );
    const groups = new Map();
    for (const it of items) {
      if (!groups.has(it.dayKey)) groups.set(it.dayKey, []);
      groups.get(it.dayKey).push(it);
    }
    fill(list, 
      ...(items.length ? [] : [h('p', { class: 'muted center pad' }, 'Your inbox is empty.')]),
      ...[...groups].map(([key, its]) => h('section', { class: 'group' },
        h('div', { class: 'group-head' },
          h('h3', {}, dayLabel(key)),
          !selecting && h('a', { class: 'link', href: `#/day/${key}` }, P.getDay(key) ? 'Day filled ✓' : 'Use for this day →')),
        h('div', { class: 'tiles' }, its.map((it) => thumbTile(it, {
          selected: selected.has(it.id),
          used: used.has(it.id),
          onclick: () => {
            if (selecting) {
              selected.has(it.id) ? selected.delete(it.id) : selected.add(it.id);
              render();
            } else location.hash = `#/day/${it.dayKey}?pick=${it.id}`;
          },
        }))))),
    );
  }
  render();

  return h('div', { class: 'pad' },
    h('h2', {}, 'Inbox'),
    h('p', { class: 'muted' },
      'Quickest way: in the Google Photos app, select one or more photos or videos, tap ',
      h('strong', {}, 'Share'), ', then ', h('strong', {}, 'Video Diary'),
      '. They land here, sorted by the day they were taken.'),
    importButtons(async (added) => {
      if (added.length) {
        items = await M.inboxItems();
        render();
      }
    }),
    toolbar,
    list,
  );
}
