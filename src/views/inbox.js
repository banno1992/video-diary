// The inbox holds photos and videos brought into the app (shared from
// Google Photos, picked from files, dragged in, or downloaded via the
// Google Photos picker), grouped by the day they were taken.
import * as M from '../media.js';
import * as G from '../google.js';
import * as P from '../project.js';
import * as J from '../jobs.js';
import { appState } from '../state.js';
import { h, fill, toast, errorToast, progressDialog, backgroundProgress, keepAwake, objectUrl, confirmDialog, dateDialog, fmtTime, fmtBytes, watchPicker } from '../ui.js';
import { icon } from '../icons.js';
import { fromKey, toKey, addDays, monthName, weekdayName } from '../dates.js';
import { scanState, getMoments, scanProgress } from '../moments.js';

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
      if (sum.text) toast(sum.text, sum.error ? { error: true, ms: 10000, log: false } : {});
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
    errorToast(err, { source: 'Google Photos Picker' });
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
      // Modal only while picking; downloading runs as a pill at the top so
      // the app stays usable, and files go into the inbox a few at a time.
      const prog = progressDialog('Google Photos', { cancellable: true });
      let modalOpen = true;
      const closeModal = () => { if (modalOpen) { prog.close(); modalOpen = false; } };
      let pill = null, release = null;
      let batch = [];
      const added = [];
      const flush = async () => {
        if (!batch.length) return;
        const b = batch; batch = [];
        added.push(...await importWithProgress(b));
      };
      try {
        if (!G.isSignedIn()) await G.signIn();
        // Picked items already in the inbox without a date just get their date.
        const undated = await undatedByStem();
        const dated = [];
        const { failed } = await G.pickFromGooglePhotos({
          onStatus: (s, f) => {
            if (!pill) return prog.update(null, s);
            const m = s.match(/^Downloading (\d+) of (\d+)/);
            pill.update(f ?? null, m ? `${m[1]}/${m[2]}` : '(retrying)');
          },
          signal: prog.signal,
          skip: (it) => {
            const id = undated.get(stem(G.pickedName(it)));
            if (id && G.pickedTime(it)) dated.push([id, G.pickedTime(it)]);
            return !!id;
          },
          onPicked: (n) => {
            closeModal();
            if (n) { pill = backgroundProgress('Downloading'); keepAwake().then((r) => { release = r; }); }
          },
          onFile: async (file) => {
            batch.push(file);
            if (batch.length >= 4) await flush();
          },
        });
        await flush();
        for (const [id, when] of dated) await M.setItemDates([id], when, { from: 'google' });
        if (dated.length) {
          toast(`Found the date for ${dated.length} item${dated.length === 1 ? '' : 's'} already in the inbox`);
          window.dispatchEvent(new CustomEvent('vd-inbox-changed'));
        }
        if (failed.length) {
          toast(`${failed.length} couldn't be downloaded: ${failed[0]}`, { error: true, ms: 10000, log: false });
        }
        if (added.length) onAdded(added);
      } catch (err) {
        await flush().catch(() => {});
        if (added.length) onAdded(added);
        if (/Failed to fetch|NetworkError|CORS/i.test(err.message)) {
          errorToast(new Error('Google blocked the download in the browser. Use Share from the Google Photos app instead.'), {
            source: 'Google Photos Picker',
            context: { originalError: err.message, endpoint: err.endpoint },
          });
        } else {
          errorToast(err, { source: 'Google Photos Picker' });
        }
      } finally {
        closeModal();
        pill?.close();
        release?.();
      }
    },
  }, compact ? 'Google Photos' : 'Google Photos picker');

  // Floating version for the calendar: stays put while you scroll.
  if (compact === 'fab') {
    photosBtn.className = 'import-fab-btn';
    photosBtn.replaceChildren(icon('photos', 17), h('span', {}, 'Photos'));
    photosBtn.title = 'Add from Google Photos';
    return h('div', { class: 'import-fab' },
      fileInput,
      G.isConfigured() ? photosBtn : null,
      h('button', { class: 'import-fab-btn solid', title: 'Add photos or videos', onclick: () => fileInput.click() },
        icon('plus', 17), h('span', {}, 'Add')),
    );
  }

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

function shortDay(key) {
  const d = fromKey(key);
  return `${d.getDate()} ${monthName(d.getMonth(), true)}`;
}

function diaryBounds() {
  if (!P.isSetUp()) return null;
  const { startDate, length } = P.get().settings;
  return { startDate, lastDay: addDays(startDate, (length || 365) - 1) };
}

function isInDiaryRange(key, bounds = diaryBounds()) {
  if (!bounds) return true;
  return key >= bounds.startDate && key <= bounds.lastDay;
}

function emptyAdjacentDays(key, bounds = diaryBounds()) {
  if (!bounds) return [];
  return [addDays(key, -1), addDays(key, 1)]
    .filter((k) => k >= bounds.startDate && k <= bounds.lastDay && !P.getDay(k) && !J.isPending(k));
}

function openInboxPreviewModal(item, { isUsed, inRange, emptyAdj, onChanged }) {
  const mediaUrl = URL.createObjectURL(item.blob);
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKey);
    const vid = modal.querySelector('video');
    vid?.pause?.();
    vid?.removeAttribute('src');
    URL.revokeObjectURL(mediaUrl);
    modal.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onKey);

  const metaParts = [
    item.name || (item.kind === 'video' ? 'Video clip' : 'Photo'),
    item.kind === 'video' ? (item.duration < 10 ? `${item.duration.toFixed(1)}s` : fmtTime(item.duration)) : null,
    item.blob?.size ? fmtBytes(item.blob.size) : null,
  ].filter(Boolean).join(' · ');

  const statusBadge = isUsed
    ? h('span', { class: 'pill-badge sage' }, 'Used in diary ✓')
    : !inRange
      ? h('span', { class: 'pill-badge lavender' }, 'Outside diary dates')
      : h('span', { class: 'pill-badge apricot' }, 'Spare take');

  const mediaEl = item.kind === 'video'
    ? h('video', { class: 'inbox-preview-media', controls: true, playsInline: true, autoplay: true, src: mediaUrl })
    : h('img', { class: 'inbox-preview-media', src: mediaUrl, alt: item.name || '' });
  if (item.kind === 'video') mediaEl.setAttribute('playsinline', '');

  const dayHasMoment = !!P.getDay(item.dayKey) || J.isPending(item.dayKey);

  const modal = h('div', {
    class: 'sheet-modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': dayLabel(item.dayKey),
    onclick: (e) => { if (e.target === modal) close(); },
  },
  h('div', { class: 'sheet-modal inbox-preview-sheet' },
    h('div', { class: 'sheet-handle' }),
    h('div', { class: 'row between', style: { alignItems: 'flex-start' } },
      h('div', { style: { minWidth: '0' } },
        h('div', { class: 'row wrap', style: { gap: '6px' } },
          h('h3', {}, dayLabel(item.dayKey)),
          statusBadge,
        ),
        h('p', { class: 'muted small', style: { marginTop: '2px', wordBreak: 'break-word' } }, metaParts),
      ),
      h('button', { class: 'icon-ghost', 'aria-label': 'Close', onclick: close }, icon('close', 18)),
    ),
    h('div', { class: 'inbox-preview-stage' }, mediaEl),
    h('div', { class: 'stack-xs' },
      !isUsed && emptyAdj.map((adjKey) => h('a', {
        class: 'btn primary full',
        href: `#/day/${adjKey}?pick=${item.id}`,
        onclick: () => close(),
      }, icon('sparkle', 15), h('span', {}, `Use for empty ${shortDay(adjKey)} ›`))),
      (inRange || dayHasMoment) && (isUsed
        ? h('a', {
          class: 'btn sand full',
          href: `#/day/${item.dayKey}`,
          onclick: () => close(),
        }, h('span', {}, `Open ${shortDay(item.dayKey)} in editor ›`))
        : h('a', {
          class: `btn ${emptyAdj.length ? 'sand' : 'primary'} full`,
          href: `#/day/${item.dayKey}?pick=${item.id}`,
          onclick: () => close(),
        }, h('span', {}, dayHasMoment ? `Use for ${shortDay(item.dayKey)} instead ›` : `Use for ${shortDay(item.dayKey)} ›`))),
      h('div', { class: 'row between wrap', style: { paddingTop: '4px' } },
        h('button', {
          class: 'btn small sand',
          onclick: async () => {
            const thumbUrl = item.thumb ? URL.createObjectURL(item.thumb) : null;
            let newKey = null;
            try {
              newKey = await dateDialog('Move this item to another day:', { value: item.dayKey, image: thumbUrl });
            } finally {
              if (thumbUrl) URL.revokeObjectURL(thumbUrl);
            }
            if (!newKey || newKey === item.dayKey) return;
            await M.setItemDates([item.id], newKey);
            close();
            toast(`Moved to ${shortDay(newKey)}`);
            await onChanged();
          },
        }, icon('calendar', 14), h('span', {}, 'Move to date…')),
        h('button', {
          class: 'btn small danger',
          onclick: async () => {
            if (!(await confirmDialog(
              `Remove "${item.name || 'this item'}" from this device's inbox?${isUsed ? ' Your saved 1-second day stays intact.' : ''}`,
              'Remove',
              { danger: true, title: 'Remove from inbox' },
            ))) return;
            await M.removeInbox(item.id);
            close();
            toast('Removed from inbox');
            await onChanged();
          },
        }, icon('trash', 14), h('span', {}, 'Remove from inbox')),
      ),
    ),
  ));

  document.body.append(modal);
}

export async function inboxView() {
  let items = await M.inboxItems();
  // Learn which videos already have their best moments saved (for the ✨ marks).
  await Promise.all(items.filter((i) => i.kind === 'video').map((i) => getMoments(i.id)));
  let filter = 'toFill'; // 'toFill' | 'extras' | 'used' | 'all'
  let sortOrder = localStorage.getItem('inboxSort') === 'asc' ? 'asc' : 'desc';
  let selecting = false;
  const selected = new Set();
  const collapsedMonths = new Set();
  const list = h('div', { class: 'inbox-months' });
  const toolbar = h('div', { class: 'inbox-bar' });
  const tipHost = h('div');

  const heroSub = h('p', { class: 'hero-sub' }, '');
  const reloadItems = async () => {
    items = await M.inboxItems();
    await appState.refreshInboxCount();
    window.dispatchEvent(new CustomEvent('vd-inbox-changed'));
    render();
  };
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

  // Compact live progress bar while background best-second / smile scanning runs
  const scanLabel = h('span', { class: 'scan-prog-label' }, '');
  const scanPct = h('span', { class: 'scan-prog-pct' }, '');
  const scanFill = h('div', { class: 'scan-prog-fill' });
  const scanTrack = h('div', { class: 'scan-prog-track' }, scanFill);
  const scanHost = h('div', { class: 'scan-prog-card', hidden: true, role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'scan-prog-head' },
      h('span', { class: 'scan-prog-spark', 'aria-hidden': 'true' }, '✨'),
      scanLabel,
      scanPct,
    ),
    scanTrack,
  );
  let scanWasActive = false;
  let scanHideTimer = null;

  function updateScanBar(state = scanProgress()) {
    if (state.active) {
      clearTimeout(scanHideTimer);
      scanWasActive = true;
      scanHost.hidden = false;
      const isModels = state.stage === 'models';
      scanTrack.classList.toggle('indeterminate', isModels);
      if (isModels) {
        scanLabel.textContent = 'Loading smile & laugh detector…';
        scanPct.textContent = '';
      } else {
        const countPart = state.total > 1 ? ` · ${state.currentIndex} of ${state.total}` : '';
        const namePart = state.total === 1 && state.name ? ` (${state.name})` : '';
        scanLabel.textContent = `Finding best second${state.total > 1 ? 's' : ''}${countPart}${namePart}`;
        const pct = Math.round(state.fraction * 100);
        scanPct.textContent = `${pct}%`;
        scanFill.style.width = `${pct}%`;
      }
    } else if (scanWasActive) {
      scanWasActive = false;
      scanTrack.classList.remove('indeterminate');
      scanLabel.textContent = 'Best seconds ready';
      scanPct.textContent = '100%';
      scanFill.style.width = '100%';
      clearTimeout(scanHideTimer);
      scanHideTimer = setTimeout(() => { scanHost.hidden = true; }, 1200);
    } else {
      scanHost.hidden = true;
    }
  }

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
    const bounds = diaryBounds();
    const isDayFilled = (k) => !!P.getDay(k) || J.isPending(k);

    const toFillItems = [];
    const extraItems = [];
    const usedItems = [];
    for (const it of items) {
      if (used.has(it.id)) {
        usedItems.push(it);
      } else if (it.undated || (isInDiaryRange(it.dayKey, bounds) && !isDayFilled(it.dayKey))) {
        toFillItems.push(it);
      } else {
        extraItems.push(it);
      }
    }

    heroSub.textContent = `${toFillItems.length} to fill · ${extraItems.length} extra${extraItems.length === 1 ? '' : 's'} · ${usedItems.length} used`;

    const shown = filter === 'toFill'
      ? toFillItems
      : filter === 'extras'
        ? extraItems
        : filter === 'used'
          ? usedItems
          : items;

    fill(toolbar,
      h('div', { class: 'seg-tabs', role: 'tablist' },
        [
          ['toFill', `To fill (${toFillItems.length})`],
          ['extras', `Extras (${extraItems.length})`],
          ['used', `Used (${usedItems.length})`],
          ['all', `All (${items.length})`],
        ].map(([id, lbl]) => h('button', {
          role: 'tab',
          'aria-selected': String(filter === id),
          class: `seg-tab${filter === id ? ' active' : ''}`,
          onclick: () => { filter = id; selected.clear(); render(); },
        }, lbl)),
      ),
      items.length > 0 && h('div', { class: 'row wrap' },
        !selecting && h('button', {
          class: 'btn small sand',
          title: 'Change date sort order',
          onclick: () => {
            sortOrder = sortOrder === 'desc' ? 'asc' : 'desc';
            localStorage.setItem('inboxSort', sortOrder);
            render();
          },
        }, sortOrder === 'desc' ? 'Newest ↓' : 'Oldest ↑'),
        h('button', {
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
            await reloadItems();
          },
        }, icon('calendar', 14), h('span', {}, 'Set date')),
        selecting && selected.size > 0 && h('button', {
          class: 'btn small danger-solid',
          onclick: async () => {
            if (!(await confirmDialog(
              `Remove ${selected.size} item${selected.size === 1 ? '' : 's'} from this device's inbox? Days that already use them keep their saved clip or photo.`,
              'Remove',
              { danger: true, title: 'Remove selected' },
            ))) return;
            for (const id of selected) await M.removeInbox(id);
            items = items.filter((i) => !selected.has(i.id));
            selected.clear();
            await appState.refreshInboxCount();
            window.dispatchEvent(new CustomEvent('vd-inbox-changed'));
            render();
          },
        }, `Remove ${selected.size}`),
      ),
    );

    if (!shown.length) {
      if (!items.length) {
        fill(list,
          h('div', { class: 'card empty-card' },
            h('div', { class: 'empty-ico' }, icon('inbox', 24)),
            h('h3', {}, 'Your inbox is empty'),
            h('p', { class: 'muted small' }, 'Add photos or videos from your device, or share directly from Google Photos.'),
            importButtons(onAdded),
          ),
        );
        return;
      }
      if (filter === 'toFill') {
        fill(list,
          h('div', { class: 'card empty-card' },
            h('div', { class: 'empty-ico' }, icon('inbox', 24)),
            h('h3', {}, 'All caught up ✓'),
            h('p', { class: 'muted small' }, 'Every day with uploads is filled and dated. Spare alternate takes stay safely in Extras in case a neighbouring day needs one.'),
            h('div', { class: 'row center wrap' },
              extraItems.length > 0 && h('button', { class: 'btn small sand', onclick: () => { filter = 'extras'; render(); } }, `View ${extraItems.length} extra${extraItems.length === 1 ? '' : 's'}`),
              usedItems.length > 0 && h('button', { class: 'btn small sand', onclick: () => { filter = 'used'; render(); } }, `View ${usedItems.length} used`),
            ),
          ),
        );
        return;
      }
      fill(list,
        h('div', { class: 'card empty-card' },
          h('div', { class: 'empty-ico' }, icon('inbox', 24)),
          h('h3', {}, filter === 'extras' ? 'No spare extras' : 'No used items yet'),
          h('p', { class: 'muted small' }, filter === 'extras'
            ? 'Unused alternate takes from filled days appear here — handy for borrowing on empty neighbouring days.'
            : 'Originals currently used in your saved diary days appear here.'),
        ),
      );
      return;
    }

    const groups = new Map();
    const undated = shown.filter((i) => i.undated);
    for (const it of shown) {
      if (it.undated) continue;
      if (!groups.has(it.dayKey)) groups.set(it.dayKey, []);
      groups.get(it.dayKey).push(it);
    }

    const setOne = async (it) => {
      const thumbUrl = it.thumb ? URL.createObjectURL(it.thumb) : null;
      let key = null;
      try {
        key = await dateDialog(`${it.name || 'This item'} has no date saved in it. Which day was it taken?`,
          { value: toKey(new Date(it.takenAt)), image: thumbUrl });
      } finally {
        if (thumbUrl) URL.revokeObjectURL(thumbUrl);
      }
      if (!key) return;
      await M.setItemDates([it.id], key);
      await reloadItems();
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

    function renderDayCard(key, its) {
      const dayFilled = isDayFilled(key);
      const inRange = isInDiaryRange(key, bounds);
      const spareItems = its.filter((i) => !used.has(i.id));
      const emptyAdj = (dayFilled || !inRange) && spareItems.length > 0 ? emptyAdjacentDays(key, bounds) : [];

      return h('section', { class: 'card group-card' },
        h('div', { class: 'group-head' },
          h('div', { class: 'row wrap', style: { gap: '8px' } },
            h('div', { class: 'row', style: { gap: '8px' } },
              h('span', { class: `status-dot ${dayFilled ? 'sage' : inRange ? 'apricot' : 'sage'}` }),
              h('h3', {}, dayLabel(key)),
            ),
            !inRange && !dayFilled && h('span', { class: 'pill-badge lavender' }, 'Outside dates'),
          ),
          !selecting && h('div', { class: 'row wrap', style: { justifyContent: 'flex-end', gap: '6px' } },
            emptyAdj.map((adjKey) => h('a', {
              class: 'pill-cta apricot',
              href: spareItems.length === 1 ? `#/day/${adjKey}?pick=${spareItems[0].id}` : `#/day/${adjKey}`,
              title: `Borrow spare media for empty ${shortDay(adjKey)}`,
            }, `Use for ${shortDay(adjKey)} ›`)),
            (inRange || dayFilled) && h('a', {
              class: `pill-cta ${dayFilled ? 'sage' : 'apricot'}`,
              href: `#/day/${key}`,
            }, dayFilled ? 'Filled ✓' : 'Pick second ›'),
          ),
        ),
        // Within a day, oldest first (so 20250131_01 comes before _02)
        h('div', { class: 'tiles' }, [...its].sort((x, y) => x.takenAt - y.takenAt).map((it) => {
          const itemUsed = used.has(it.id);
          return thumbTile(it, {
            selected: selected.has(it.id),
            used: itemUsed,
            onclick: () => {
              if (selecting) {
                selected.has(it.id) ? selected.delete(it.id) : selected.add(it.id);
                render();
                return;
              }
              if (dayFilled || !inRange) {
                openInboxPreviewModal(it, {
                  isUsed: itemUsed,
                  inRange,
                  emptyAdj: !itemUsed ? emptyAdjacentDays(key, bounds) : [],
                  onChanged: reloadItems,
                });
              } else {
                location.hash = `#/day/${it.dayKey}?pick=${it.id}`;
              }
            },
          });
        })),
      );
    }

    const sortedDayKeys = [...groups.keys()].sort((a, b) => (sortOrder === 'asc' ? a.localeCompare(b) : b.localeCompare(a)));
    const monthBuckets = [];
    for (const k of sortedDayKeys) {
      const d = fromKey(k);
      const id = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!monthBuckets.length || monthBuckets.at(-1).id !== id) {
        monthBuckets.push({ id, label: `${monthName(d.getMonth())} ${d.getFullYear()}`, dayKeys: [], itemCount: 0 });
      }
      const b = monthBuckets.at(-1);
      b.dayKeys.push(k);
      b.itemCount += groups.get(k).length;
    }

    fill(list,
      undatedCard,
      ...monthBuckets.map((mb) => {
        const isCollapsed = collapsedMonths.has(mb.id);
        return h('section', { class: 'inbox-month' },
          h('button', {
            type: 'button',
            class: 'inbox-month-head',
            'aria-expanded': String(!isCollapsed),
            onclick: () => {
              if (isCollapsed) collapsedMonths.delete(mb.id);
              else collapsedMonths.add(mb.id);
              render();
            },
          },
          h('div', { class: 'row' },
            h('span', { class: 'inbox-month-title' }, mb.label),
            h('span', { class: 'month-count' }, `${mb.dayKeys.length} day${mb.dayKeys.length === 1 ? '' : 's'} · ${mb.itemCount}`),
          ),
          h('span', { class: `inbox-month-chev${isCollapsed ? ' collapsed' : ''}` }, icon('chevDown', 16))),
          !isCollapsed && h('div', { class: 'inbox-groups' }, mb.dayKeys.map((k) => renderDayCard(k, groups.get(k)))),
        );
      }),
    );
  }

  renderTip();
  updateScanBar();
  render();

  const el = h('div', { class: 'inbox-view' }, scanHost, tipHost, toolbar, list);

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
  // Refresh live when imports, background saves, or best-second scans update while viewing Inbox.
  const refresh = () => onAdded([true]);
  const onJob = () => render();
  const onScanProgress = (e) => updateScanBar(e.detail);
  window.addEventListener('vd-inbox-changed', refresh);
  window.addEventListener('vd-jobs', onJob);
  window.addEventListener('vd-moments-progress', onScanProgress);
  return {
    el,
    cleanup: () => {
      clearTimeout(scanHideTimer);
      unwatch();
      window.removeEventListener('vd-inbox-changed', refresh);
      window.removeEventListener('vd-jobs', onJob);
      window.removeEventListener('vd-moments-progress', onScanProgress);
    },
  };
}

