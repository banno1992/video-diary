// The inbox holds photos and videos brought into the app (shared from
// Google Photos, picked from files, dragged in, or downloaded via the
// Google Photos picker), grouped by the day they were taken.
import * as M from '../media.js';
import * as G from '../google.js';
import * as P from '../project.js';
import { appState } from '../state.js';
import { h, fill, toast, errorToast, progressDialog, backgroundProgress, keepAwake, objectUrl, confirmDialog, dateDialog, fmtTime, watchPicker } from '../ui.js';
import { icon } from '../icons.js';
import { fromKey, toKey, monthName, weekdayName } from '../dates.js';
import { scanState, getMoments } from '../moments.js';

export function dayLabel(key) {
  const d = fromKey(key);
  return `${weekdayName(d.getDay(), true)} ${d.getDate()} ${monthName(d.getMonth(), true)} ${d.getFullYear()}`;
}

// Imports run in the background (a strip at the bottom, the app stays usable)
// one batch at a time. Fires 'vd-inbox-changed' when a batch is in.
let importChain = Promise.resolve();
let importsRunning = 0;
export function importWithProgress(files, opts = {}) {
  importsRunning++;
  const prog = backgroundProgress('Adding');
  prog.update(null, importsRunning > 1 ? '(waiting)' : '');
  const run = async () => {
    const release = await keepAwake();
    try {
      const added = await M.importFiles(files, {
        ...opts,
        onProgress: (i, n) => prog.update(n ? i / n : 1, n ? `${Math.min(i + 1, n)}/${n}` : ''),
      });
      const sum = M.importSummary(added);
      if (sum.text) toast(sum.text, sum.error ? { error: true, ms: 7000 } : {});
      await appState.refreshInboxCount();
      window.dispatchEvent(new CustomEvent('vd-inbox-changed'));
      return sum.ok;
    } finally {
      release();
      prog.close();
      importsRunning--;
    }
  };
  const p = importChain.then(run, run);
  importChain = p.catch(() => {});
  return p;
}
export const isImporting = () => importsRunning > 0;

// Closing the app mid-import would drop the files not read yet.
window.addEventListener('beforeunload', (e) => {
  if (importsRunning) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- items with no date ----------
// Google Photos keeps each item's real capture time even when the file it
// shares has none (common for videos from someone else's iPhone). Match picked
// items to undated inbox items by file name (ignoring the extension).
const stem = (name = '') => name.toLowerCase().replace(/\.[^.]+$/, '').replace(/\s*\(\d+\)$/, '');

async function undatedByStem() {
  const map = new Map();
  for (const it of await M.inboxItems()) if (it.undated) map.set(stem(it.name), it.id);
  return map;
}

// Pick the same items in Google Photos and copy their dates across.
export async function datesFromGooglePhotos() {
  const undated = await undatedByStem();
  if (!undated.size) return toast('Nothing in the inbox is missing a date');
  const prog = progressDialog('Find dates in Google Photos', { cancellable: true });
  try {
    if (!G.isSignedIn()) await G.signIn();
    const { items, close } = await G.pickGooglePhotosItems({
      onStatus: (st) => prog.update(null, `${st} Pick the same photos and videos that are missing dates.`),
      signal: prog.signal,
    });
    close();
    let n = 0;
    for (const it of items) {
      const id = undated.get(stem(G.pickedName(it)));
      const when = G.pickedTime(it);
      if (id && when) { await M.setItemDates([id], when, { from: 'google' }); undated.delete(stem(G.pickedName(it))); n++; }
    }
    const miss = items.length - n;
    toast(`Dated ${n} item${n === 1 ? '' : 's'} from Google Photos` +
      (miss ? `. ${miss} picked item${miss === 1 ? " didn't" : "s didn't"} match anything here by name.` : ''), { ms: 7000 });
    window.dispatchEvent(new CustomEvent('vd-inbox-changed'));
    await appState.refreshInboxCount();
  } catch (err) {
    errorToast(err);
  } finally {
    prog.close();
  }
}

export function importButtons(onAdded, { compact = false } = {}) {
  const fileInput = h('input', {
    type: 'file', accept: 'video/*,image/*', multiple: true, hidden: true,
    onchange: async () => {
      const files = [...fileInput.files];
      fileInput.value = '';
      if (files.length) onAdded(await importWithProgress(files));
    },
  });
  watchPicker(fileInput);
  const photosBtn = h('button', {
    class: compact ? 'hero-btn' : 'btn',
    onclick: async () => {
      const prog = progressDialog('Google Photos', { cancellable: true });
      try {
        if (!G.isSignedIn()) await G.signIn();
        // Picked items already in the inbox without a date just get their date.
        const undated = await undatedByStem();
        const dated = [];
        const { files, failed } = await G.pickFromGooglePhotos({
          onStatus: (s) => prog.update(null, s),
          signal: prog.signal,
          skip: (it) => {
            const id = undated.get(stem(G.pickedName(it)));
            if (id && G.pickedTime(it)) dated.push([id, G.pickedTime(it)]);
            return !!id;
          },
        });
        prog.close();
        for (const [id, when] of dated) await M.setItemDates([id], when, { from: 'google' });
        if (dated.length) {
          toast(`Found the date for ${dated.length} item${dated.length === 1 ? '' : 's'} already in the inbox`);
          window.dispatchEvent(new CustomEvent('vd-inbox-changed'));
        }
        if (failed.length) toast(`${failed.length} couldn't be downloaded: ${failed[0]}`, { error: true, ms: 8000 });
        if (files.length) onAdded(await importWithProgress(files));
      } catch (err) {
        prog.close();
        if (/Failed to fetch|NetworkError|CORS/i.test(err.message)) {
          errorToast(new Error('Google blocked the download in the browser. Use Share from the Google Photos app instead.'));
        } else errorToast(err);
      }
    },
  }, compact ? 'Google Photos' : 'Google Photos picker');

  if (compact) {
    return h('div', { class: 'row' },
      fileInput,
      G.isConfigured() ? photosBtn : null,
      h('button', { class: 'hero-btn solid', onclick: () => fileInput.click() }, icon('plus', 15), h('span', {}, 'Add')),
    );
  }

  return h('div', { class: 'row wrap' },
    fileInput,
    h('button', { class: 'btn primary', onclick: () => fileInput.click() }, icon('plus', 16), h('span', {}, 'Add photos / videos')),
    G.isConfigured() ? photosBtn : null,
  );
}

// Small corner mark on a video tile: spinner while its best moments and
// filmstrip are being prepared in the background, ✨ once they're ready.
export function scanBadge(state) {
  if (state === 'ready') return h('span', { class: 'badge-tr scan-ready', title: 'Best moments ready' }, '✨');
  if (state === 'scanning' || state === 'queued') {
    return h('span', { class: 'badge-tr scan-busy', title: state === 'scanning' ? 'Finding best moments…' : 'Waiting to be scanned' },
      h('span', { class: 'job-spinner' }));
  }
  return null;
}

// Keeps the corner marks of tiles inside `root` up to date. Returns a cleanup.
export function watchScanBadges(root) {
  const onScan = (e) => {
    const { id, state } = e.detail;
    for (const tile of root.querySelectorAll(`.tile[data-id="${id}"]`)) {
      tile.querySelector('.badge-tr')?.remove();
      const b = scanBadge(state);
      if (b) tile.append(b);
    }
  };
  window.addEventListener('vd-moments', onScan);
  return () => window.removeEventListener('vd-moments', onScan);
}

export function thumbTile(item, { selected = false, used = false, onclick, badgeText = null } = {}) {
  return h('button', {
    class: `tile${selected ? ' selected' : ''}${used ? ' used' : ''}`,
    'data-id': item.id,
    onclick,
    title: item.name,
  },
  item.kind === 'video' ? scanBadge(scanState(item.id)) : null,
  item.thumb ? h('img', { src: objectUrl(item.thumb), alt: '', loading: 'lazy' }) : h('span', { class: 'small muted' }, item.kind),
  item.kind === 'video' ? h('span', { class: 'badge-tl' }, `${item.live ? 'LIVE ' : '▶ '}${item.duration < 10 ? item.duration.toFixed(1) + 's' : fmtTime(item.duration)}`) : null,
  badgeText ? h('span', { class: 'badge-bl' }, badgeText) : null,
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

// Removes a filled day's other uploads (the ones its saved moment doesn't use).
// Returns how many were removed, or 0 if the user said no.
export async function clearUnusedForDay(key, { keep = [] } = {}) {
  const used = usedSourceIds();
  const extra = (await M.datedInboxItems()).filter((i) => i.dayKey === key && !used.has(i.id) && !keep.includes(i.id));
  if (!extra.length) return 0;
  if (!(await confirmDialog(
    `Remove the ${extra.length} other upload${extra.length === 1 ? '' : 's'} from ${dayLabel(key)} that this day isn't using? The saved moment stays.`,
    `Remove ${extra.length}`,
    { title: 'Clear unused', danger: true },
  ))) return 0;
  for (const it of extra) await M.removeInbox(it.id);
  await appState.refreshInboxCount();
  toast(`Cleared ${extra.length} unused upload${extra.length === 1 ? '' : 's'}`);
  return extra.length;
}

// All unused uploads on days that are already filled.
function unusedOnFilledDays(items, used) {
  return items.filter((i) => !i.undated && !used.has(i.id) && P.getDay(i.dayKey));
}

export async function inboxView() {
  let items = await M.inboxItems();
  // Learn which videos already have their best moments saved (for the ✨ marks).
  await Promise.all(items.filter((i) => i.kind === 'video').map((i) => getMoments(i.id)));
  let filter = 'waiting'; // 'waiting' | 'all' | 'used'
  let selecting = false;
  const selected = new Set();
  const list = h('div', { class: 'inbox-groups' });
  const toolbar = h('div', { class: 'inbox-bar' });
  const tipHost = h('div');

  const heroSub = h('p', { class: 'hero-sub' }, '');
  const onAdded = async (added) => {
    if (added.length) {
      items = await M.inboxItems();
      render();
    }
  };

  appState.setHero(
    h('div', { class: 'hero-row' },
      h('div', {},
        h('h2', { class: 'hero-title' }, 'Inbox'),
        heroSub,
      ),
      importButtons(onAdded, { compact: true }),
    ),
  );

  function renderTip() {
    if (localStorage.getItem('hideInboxTip') === '1') {
      tipHost.replaceChildren();
      return;
    }
    const isTouch = matchMedia('(pointer: coarse)').matches;
    fill(tipHost,
      h('div', { class: 'card tip-card' },
        h('span', { class: 'status-dot sage' }),
        h('p', { class: 'small muted' },
          h('strong', { style: { color: 'var(--ink)' } }, 'Quick tip: '),
          isTouch
            ? 'In Google Photos, select clips and tap Share → Video Diary to land them here automatically.'
            : 'Drag & drop photos or videos right onto this screen to sort them by the day they were taken.',
        ),
        h('button', {
          class: 'icon-ghost',
          'aria-label': 'Dismiss tip',
          onclick: () => { localStorage.setItem('hideInboxTip', '1'); renderTip(); },
        }, icon('close', 15)),
      ),
    );
  }

  function render() {
    const used = usedSourceIds();
    const waitingItems = items.filter((i) => !used.has(i.id));
    const usedItems = items.filter((i) => used.has(i.id));
    heroSub.textContent = `${waitingItems.length} waiting · ${usedItems.length} already used`;

    // If waiting is empty on initial view but used exists, gently fall back to all when switching
    const shown = filter === 'waiting' ? waitingItems : filter === 'used' ? usedItems : items;

    fill(toolbar,
      h('div', { class: 'seg-tabs', role: 'tablist' },
        [
          ['waiting', `Waiting (${waitingItems.length})`],
          ['all', `All (${items.length})`],
          ['used', `Used (${usedItems.length})`],
        ].map(([id, lbl]) => h('button', {
          role: 'tab',
          'aria-selected': String(filter === id),
          class: `seg-tab${filter === id ? ' active' : ''}`,
          onclick: () => { filter = id; selected.clear(); render(); },
        }, lbl)),
      ),
      h('div', { class: 'row wrap' },
        !selecting && unusedOnFilledDays(items, used).length > 0 && h('button', {
          class: 'btn small',
          onclick: async () => {
            const extra = unusedOnFilledDays(items, used);
            if (!(await confirmDialog(
              `Remove ${extra.length} upload${extra.length === 1 ? '' : 's'} that ${extra.length === 1 ? "isn't" : "aren't"} being used, from days that are already filled? Those days keep their saved moment.`,
              `Remove ${extra.length}`,
              { title: 'Clear unused', danger: true },
            ))) return;
            for (const it of extra) await M.removeInbox(it.id);
            const gone = new Set(extra.map((i) => i.id));
            items = items.filter((i) => !gone.has(i.id));
            await appState.refreshInboxCount();
            toast(`Cleared ${extra.length} unused upload${extra.length === 1 ? '' : 's'}`);
            render();
          },
        }, icon('trash', 14), h('span', {}, `Clear ${unusedOnFilledDays(items, used).length} unused on filled days`)),
        usedItems.length > 0 && !selecting && h('button', {
          class: 'btn small',
          onclick: async () => {
            if (!(await confirmDialog(
              `Remove ${usedItems.length} used original${usedItems.length === 1 ? '' : 's'} from this device? Days that already use them keep their saved clip or photo.`,
              'Remove used',
              { title: 'Clean up inbox' },
            ))) return;
            for (const it of usedItems) await M.removeInbox(it.id);
            items = items.filter((i) => !used.has(i.id));
            await appState.refreshInboxCount();
            toast(`Cleared ${usedItems.length} used item${usedItems.length === 1 ? '' : 's'}`);
            render();
          },
        }, icon('trash', 14), h('span', {}, `Clear ${usedItems.length} used`)),
        items.length > 0 && h('button', {
          class: `btn small${selecting ? ' primary' : ''}`,
          onclick: () => { selecting = !selecting; selected.clear(); render(); },
        }, selecting ? 'Done' : 'Select'),
        selecting && selected.size > 0 && h('button', {
          class: 'btn small',
          onclick: async () => {
            const key = await dateDialog(`Move ${selected.size} item${selected.size === 1 ? '' : 's'} to this day:`);
            if (!key) return;
            await M.setItemDates([...selected], key);
            selected.clear();
            selecting = false;
            items = await M.inboxItems();
            render();
          },
        }, icon('calendar', 14), h('span', {}, 'Set date')),
        selecting && selected.size > 0 && h('button', {
          class: 'btn small danger-solid',
          onclick: async () => {
            if (!(await confirmDialog(
              `Remove ${selected.size} item${selected.size === 1 ? '' : 's'} from this device's inbox? Days that already use them keep their saved clip or photo.`,
              'Remove',
              { danger: true },
            ))) return;
            for (const id of selected) await M.removeInbox(id);
            items = items.filter((i) => !selected.has(i.id));
            selected.clear();
            await appState.refreshInboxCount();
            render();
          },
        }, `Remove ${selected.size}`),
      ),
    );

    const groups = new Map();
    const undated = shown.filter((i) => i.undated);
    for (const it of shown) {
      if (it.undated) continue;
      if (!groups.has(it.dayKey)) groups.set(it.dayKey, []);
      groups.get(it.dayKey).push(it);
    }

    if (!shown.length) {
      fill(list,
        h('div', { class: 'card empty-card' },
          h('div', { class: 'empty-ico' }, icon('inbox', 24)),
          h('h3', {}, items.length ? 'All caught up' : 'Your inbox is empty'),
          h('p', { class: 'muted small' }, items.length
            ? 'Every clip in your inbox has already been used. Switch to "All" or "Used" to review them.'
            : 'Add photos or videos from your device, or share directly from Google Photos.'),
          !items.length && importButtons(onAdded),
        ),
      );
      return;
    }

    const setOne = async (it) => {
      const key = await dateDialog(`${it.name || 'This item'} has no date saved in it. Which day was it taken?`,
        { value: toKey(new Date(it.takenAt)), image: it.thumb ? objectUrl(it.thumb) : null });
      if (!key) return;
      await M.setItemDates([it.id], key);
      items = await M.inboxItems();
      await appState.refreshInboxCount();
      render();
    };
    const undatedCard = undated.length > 0 && h('section', { class: 'card group-card undated' },
      h('div', { class: 'group-head' },
        h('div', { class: 'row' },
          h('span', { class: 'status-dot apricot' }),
          h('h3', {}, `No date found (${undated.length})`),
        ),
        !selecting && G.isConfigured() && h('button', { class: 'pill-cta apricot', onclick: datesFromGooglePhotos }, 'Find in Google Photos ›'),
      ),
      h('p', { class: 'small muted group-note' },
        'These files had no date saved inside them, so they aren\'t on the calendar yet. ' +
        (G.isConfigured() ? 'Tap "Find in Google Photos" and pick the same items to copy their dates across, or tap' : 'Tap') +
        ' one to set its day.'),
      h('div', { class: 'tiles' }, [...undated].sort((x, y) => x.takenAt - y.takenAt).map((it) => thumbTile(it, {
        selected: selected.has(it.id),
        used: used.has(it.id),
        badgeText: '? date',
        onclick: () => {
          if (selecting) {
            selected.has(it.id) ? selected.delete(it.id) : selected.add(it.id);
            render();
          } else setOne(it);
        },
      }))),
    );

    fill(list,
      undatedCard,
      ...[...groups].map(([key, its]) => {
        const dayFilled = !!P.getDay(key);
        const spare = dayFilled ? items.filter((i) => i.dayKey === key && !used.has(i.id)).length : 0;
        return h('section', { class: 'card group-card' },
          h('div', { class: 'group-head' },
            h('div', { class: 'row' },
              h('span', { class: `status-dot ${dayFilled ? 'sage' : 'apricot'}` }),
              h('h3', {}, dayLabel(key)),
            ),
            !selecting && h('div', { class: 'row' },
              spare > 0 && h('button', {
                class: 'link-btn muted',
                onclick: async () => {
                  if (!(await clearUnusedForDay(key))) return;
                  items = await M.inboxItems();
                  render();
                },
              }, icon('trash', 13), h('span', {}, `Clear ${spare} unused`)),
              h('a', {
                class: `pill-cta ${dayFilled ? 'sage' : 'apricot'}`,
                href: `#/day/${key}`,
              }, dayFilled ? 'Filled ✓' : 'Pick second ›'),
            ),
          ),
          // within a day, oldest first (so 20250131_01 comes before _02)
          h('div', { class: 'tiles' }, [...its].sort((x, y) => x.takenAt - y.takenAt).map((it) => thumbTile(it, {
            selected: selected.has(it.id),
            used: used.has(it.id),
            onclick: () => {
              if (selecting) {
                selected.has(it.id) ? selected.delete(it.id) : selected.add(it.id);
                render();
              } else {
                location.hash = `#/day/${it.dayKey}?pick=${it.id}`;
              }
            },
          }))),
        );
      }),
    );
  }

  renderTip();
  render();

  const el = h('div', { class: 'inbox-view' }, tipHost, toolbar, list);

  // Desktop drag-and-drop file import
  let dragDepth = 0;
  el.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    el.classList.add('drop-active');
  });
  el.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  el.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) el.classList.remove('drop-active');
  });
  el.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    el.classList.remove('drop-active');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) onAdded(await importWithProgress(files));
  });

  const unwatch = watchScanBadges(el);
  // An import started elsewhere (e.g. the day editor) finished: show it here.
  const refresh = () => onAdded([true]);
  window.addEventListener('vd-inbox-changed', refresh);
  return { el, cleanup: () => { unwatch(); window.removeEventListener('vd-inbox-changed', refresh); } };
}
