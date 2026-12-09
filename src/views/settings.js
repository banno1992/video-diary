import * as P from '../project.js';
import * as G from '../google.js';
import * as S from '../sync.js';
import * as M from '../media.js';
import { appState, isDarkMode, setDarkMode } from '../state.js';
import { GOOGLE_CLIENT_ID, GOOGLE_PHOTOS_PROXY, photosProxyUrl } from '../config.js';
import { h, fill, toast, errorToast, confirmDialog, fmtBytes, toggleSwitch, watchPicker } from '../ui.js';
import { icon } from '../icons.js';
import { usedSourceIds, importWithProgress } from './inbox.js';
import { planAutofill, runAutofill } from '../autofill.js';
import { addDays, diffDays, fromKey, toKey, monthName } from '../dates.js';
import { getErrorLog, clearErrorLog, formatErrorLog } from '../errors.js';
import photosWorkerCode from '../../worker/google-photos-proxy.js?raw';

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* fall back to textarea */ }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export async function settingsView(params) {
  const project = P.get();
  const s = project.settings;
  const el = h('div', { class: 'settings narrow stack' });
  const errorLogHost = h('div');
  let showAllLogs = false;

  appState.setHero(
    h('div', {},
      h('h2', { class: 'hero-title' }, 'Settings'),
      h('p', { class: 'hero-sub' }, 'Appearance, diary dates, backup & diagnostics'),
    ),
  );

  function renderErrorLog() {
    const entries = getErrorLog();
    const visible = showAllLogs ? entries : entries.slice(0, 5);
    const fmtWhen = (ts) => {
      try {
        return new Date(ts).toLocaleString([], {
          day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
        });
      } catch {
        return '';
      }
    };

    fill(errorLogHost,
      h('section', { class: 'card stack-sm', id: 'error-log-card' },
        h('div', { class: 'row between' },
          h('span', { class: 'section-kicker' }, 'Error log'),
          entries.length
            ? h('span', { class: 'pill-badge apricot' }, `${entries.length} recorded`)
            : h('span', { class: 'pill-badge sage' }, 'No errors'),
        ),
        entries.length === 0
          ? h('p', { class: 'muted small' },
            'Upload, Google Photos, sync, and save errors are saved here so you can copy and share them if something goes wrong.')
          : [
            h('p', { class: 'muted small' },
              'Copy this log and paste it into chat to share details of any upload, Google Photos, or save error. Sign-in tokens are removed automatically.'),
            h('div', { class: 'row wrap' },
              h('button', {
                type: 'button',
                class: 'btn small primary',
                onclick: async () => {
                  const ok = await copyText(formatErrorLog(entries));
                  toast(ok ? 'Copied error log — ready to paste ✓' : 'Could not copy automatically');
                },
              }, icon('copy', 14), h('span', {}, 'Copy log')),
              typeof navigator.share === 'function' && h('button', {
                type: 'button',
                class: 'btn small sand',
                onclick: () => {
                  navigator.share({ title: 'Video Diary Error Log', text: formatErrorLog(entries) }).catch(() => {});
                },
              }, icon('share', 14), h('span', {}, 'Share…')),
              h('button', {
                type: 'button',
                class: 'btn small sand',
                onclick: async () => {
                  if (!(await confirmDialog(
                    'Clear all recorded errors from this device?',
                    'Clear log',
                    { danger: true, title: 'Clear error log' },
                  ))) return;
                  showAllLogs = false;
                  clearErrorLog();
                  toast('Error log cleared');
                },
              }, icon('trash', 14), h('span', {}, 'Clear')),
            ),
            h('div', { class: 'err-list' },
              visible.map((e) => h('div', { class: 'err-item' },
                h('div', { class: 'err-head' },
                  h('div', { class: 'err-meta' },
                    h('span', { class: 'err-source' }, e.source || 'App'),
                    h('span', { class: 'err-time' }, `${fmtWhen(e.at)}${e.route ? ` · ${e.route}` : ''}`),
                  ),
                  h('button', {
                    type: 'button',
                    class: 'err-copy-btn',
                    title: 'Copy this entry',
                    'aria-label': 'Copy this error entry',
                    onclick: async () => {
                      const ok = await copyText(formatErrorLog([e]));
                      toast(ok ? 'Copied error entry ✓' : 'Could not copy automatically');
                    },
                  }, icon('copy', 13)),
                ),
                h('p', { class: 'err-msg' }, e.message),
                e.detail && h('pre', { class: 'err-detail' }, e.detail),
              )),
            ),
            entries.length > 5 && h('button', {
              type: 'button',
              class: 'link-btn',
              onclick: () => {
                showAllLogs = !showAllLogs;
                renderErrorLog();
              },
            }, showAllLogs ? 'Show fewer' : `Show all ${entries.length} entries`),
          ],
      ),
    );
  }

  async function computeStorage(inbox) {
    let clipsBytes = 0;
    let photosBytes = 0;
    let inboxBytes = 0;
    for (const it of inbox) inboxBytes += it.blob?.size || 0;
    for (const [id, meta] of Object.entries(project.media || {})) {
      const b = await M.getAssetBlob(id).catch(() => null);
      if (!b) continue;
      if (meta.kind === 'photo') photosBytes += b.size || 0;
      else clipsBytes += b.size || 0;
    }
    const est = await navigator.storage?.estimate?.().catch(() => null);
    return { clipsBytes, photosBytes, inboxBytes, totalKnown: clipsBytes + photosBytes + inboxBytes, est };
  }

  async function render() {
    const inbox = await M.inboxItems();
    const used = usedSourceIds();
    const usedInbox = inbox.filter((i) => used.has(i.id));
    const usedBytes = usedInbox.reduce((acc, i) => acc + (i.blob?.size || 0), 0);
    const { clipsBytes, photosBytes, inboxBytes, totalKnown, est } = await computeStorage(inbox);
    const last = S.lastSync();

    const titleInput = h('input', { type: 'text', class: 'pill-input', value: s.title || 'Video Diary', placeholder: 'Video Diary' });
    // The diary runs from the start date to the end date (stored as a length in
    // days). It can be extended at any time, e.g. to carry on past the first year.
    const longDay = (k) => { const d = fromKey(k); return `${d.getDate()} ${monthName(d.getMonth(), true)} ${d.getFullYear()}`; };
    const endOf = (startKey, length) => addDays(startKey, length - 1);
    const start = h('input', {
      type: 'date', class: 'pill-input', value: s.startDate || '',
      onchange: () => { if (start.value && end.value < start.value) end.value = endOf(start.value, 365); updateSpan(); },
    });
    const end = h('input', {
      type: 'date', class: 'pill-input',
      value: s.startDate ? endOf(s.startDate, s.length || 365) : '',
      onchange: () => updateSpan(),
    });
    const spanNote = h('p', { class: 'muted small' });
    const newLength = () => (start.value && end.value ? diffDays(start.value, end.value) + 1 : 0);
    function updateSpan() {
      const n = newLength();
      if (!start.value || !end.value) { spanNote.textContent = ''; return; }
      if (n < 1) { spanNote.textContent = 'The end date must be after the start date.'; return; }
      const years = n / 365.25;
      spanNote.textContent = `${longDay(start.value)} – ${longDay(end.value)} · ${n} days` +
        (years >= 0.95 ? ` (about ${years.toFixed(years % 1 < 0.05 || years % 1 > 0.95 ? 0 : 1)} year${Math.round(years) === 1 ? '' : 's'})` : '');
    }
    const extendBtn = (label, fn) => h('button', {
      class: 'preset-pill',
      onclick: () => {
        if (!end.value) return;
        end.value = fn(end.value);
        updateSpan();
      },
    }, label);
    const addMonths = (k, m) => {
      const d = fromKey(k);
      const targetMonth = d.getMonth() + m;
      const maxDay = new Date(d.getFullYear(), targetMonth + 1, 0, 12).getDate();
      return toKey(new Date(d.getFullYear(), targetMonth, Math.min(d.getDate(), maxDay), 12));
    };
    updateSpan();
    const kbVal = h('strong', {}, `${Math.round(s.kenBurns * 100)}%`);
    const kbSlider = h('input', {
      type: 'range', min: 0, max: 0.25, step: 0.01, value: s.kenBurns, class: 'slider',
      oninput: (e) => { kbVal.textContent = `${Math.round(Number(e.target.value) * 100)}%`; },
      onchange: (e) => P.updateSettings({ kenBurns: Number(e.target.value) }),
    });

    const clientInput = h('input', {
      class: 'pill-input',
      placeholder: '1234-abc.apps.googleusercontent.com',
      value: localStorage.getItem('googleClientId') || '',
    });

    const autoSyncSwitch = toggleSwitch({
      checked: localStorage.getItem('autoSync') !== '0',
      ariaLabel: 'Back up automatically after changes',
      onchange: (on) => localStorage.setItem('autoSync', on ? '1' : '0'),
    });

    // Storage bar percentages (include filmstrips & cached AI models reported by browser estimate)
    const totalFootprint = Math.max(totalKnown, est?.usage || 0);
    const cacheBytes = Math.max(0, (est?.usage || 0) - totalKnown);
    const showCache = cacheBytes > 1e6;
    const denom = Math.max(1, showCache ? totalFootprint : totalKnown);
    const clipsPct = (clipsBytes / denom) * 100;
    const photosPct = (photosBytes / denom) * 100;
    const inboxPct = (inboxBytes / denom) * 100;
    const cachePct = showCache ? (cacheBytes / denom) * 100 : 0;

    // Hide install instructions when already running as an installed PWA
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

    const driveStatusPill = G.isSignedIn()
      ? h('span', { class: 'pill-badge sage' }, 'Connected')
      : G.isConfigured()
        ? h('span', { class: 'pill-badge apricot' }, 'Ready to sync')
        : h('span', { class: 'pill-badge lavender' }, 'Not configured');

    const darkSwitch = toggleSwitch({
      checked: isDarkMode(),
      ariaLabel: 'Dark mode',
      onchange: (on) => setDarkMode(on),
    });

    fill(el,
      // 0. Appearance (Dark mode)
      h('section', { class: 'card row between' },
        h('div', { class: 'row', style: { gap: '10px' } },
          h('span', { class: 'empty-ico', style: { width: '36px', height: '36px', borderRadius: '11px' } }, icon('moon', 17)),
          h('div', {},
            h('strong', { class: 'small', style: { display: 'block' } }, 'Dark mode'),
            h('span', { class: 'muted small' }, 'Warm dark palette for evening journaling'),
          ),
        ),
        darkSwitch,
      ),

      // 1. Diary settings
      h('section', { class: 'card stack-sm' },
        h('span', { class: 'section-kicker' }, 'Your diary'),
        h('label', { class: 'field' }, h('span', {}, 'Diary title'), titleInput),
        h('div', { class: 'grid-2' },
          h('label', { class: 'field' }, h('span', {}, 'Start date'), start),
          h('label', { class: 'field' }, h('span', {}, 'End date'), end),
        ),
        spanNote,
        h('div', { class: 'chips' },
          h('span', { class: 'small muted' }, 'Extend by'),
          extendBtn('+1 month', (k) => addMonths(k, 1)),
          extendBtn('+6 months', (k) => addMonths(k, 6)),
          extendBtn('+1 year', (k) => addMonths(k, 12)),
        ),
        h('div', { class: 'stack-xs', style: { paddingTop: '4px' } },
          h('div', { class: 'row between' },
            h('span', { class: 'small muted' }, 'Photo slow-zoom amount'),
            kbVal,
          ),
          kbSlider,
        ),
        h('button', {
          class: 'btn primary',
          onclick: async () => {
            if (!start.value) return toast('Pick a start date');
            const length = newLength();
            if (length < 1) return toast('The end date must be after the start date');
            if (length > 3660) return toast('That\'s more than 10 years. Pick an earlier end date');
            // Warn before hiding days that already have a moment saved.
            const lastKey = endOf(start.value, length);
            const outside = Object.entries(P.get().days)
              .filter(([k, d]) => !d.deleted && (k < start.value || k > lastKey)).length;
            if (outside && !(await confirmDialog(
              `${outside} saved day${outside === 1 ? ' is' : 's are'} outside these dates and won't show in the calendar or exports. ${outside === 1 ? 'It isn\'t' : 'They aren\'t'} deleted, and will come back if you widen the dates again.`,
              'Save anyway',
              { title: 'Some days would be hidden' },
            ))) return;
            await P.updateSettings({
              title: titleInput.value.trim() || 'Video Diary',
              startDate: start.value,
              length,
            });
            toast('Diary settings saved ✓');
          },
        }, 'Save diary settings'),
      ),

      // 1b. Import files already named by date
      namedImportCard(),

      // 2. Google Drive backup & Google Photos video proxy
      h('section', { class: 'card stack-sm' },
        h('div', { class: 'row between' },
          h('span', { class: 'section-kicker' }, 'Google Drive & Photos'),
          driveStatusPill,
        ),
        !GOOGLE_CLIENT_ID && h('label', { class: 'field' },
          h('span', {}, 'Google Client ID (from Google Cloud)'),
          h('div', { class: 'row' },
            clientInput,
            h('button', {
              class: 'btn small sand',
              onclick: () => {
                localStorage.setItem('googleClientId', clientInput.value.trim());
                toast('Client ID saved');
                render();
              },
            }, 'Save'),
          ),
        ),
        G.isConfigured() ? [
          h('p', { class: 'small' }, G.isSignedIn() ? 'Signed in to Google ✓' : G.wasSignedIn() ? 'Signed in before. Tap Sync to reconnect.' : 'Not signed in yet.'),
          h('p', { class: 'muted small' }, last ? `Last synced ${new Date(last).toLocaleString()}` : 'Never synced'),
          h('div', { class: 'row wrap' },
            h('button', { class: 'btn primary', onclick: async () => { await appState.syncNow(true); render(); } }, icon('sync', 15), h('span', {}, 'Sync now')),
            G.isSignedIn() && h('button', { class: 'btn sand', onclick: () => { G.signOut(); render(); } }, 'Sign out'),
          ),
          h('div', { class: 'row between', style: { paddingTop: '6px', borderTop: '1px solid var(--border)' } },
            h('span', { class: 'small' }, 'Back up automatically after changes'),
            autoSyncSwitch,
          ),
          h('p', { class: 'muted small' }, 'Everything is kept in a "Video Diary" folder in your Google Drive. The app can only see files it creates.'),
          photosProxySubSection(render),
        ] : h('p', { class: 'muted small' }, 'Add a Client ID to enable Drive backup and the Google Photos picker. Your diary works fully offline on this device in the meantime.'),
      ),

      // 3. Device storage breakdown
      h('section', { class: 'card stack-sm' },
        h('div', { class: 'row between' },
          h('span', { class: 'section-kicker' }, 'Device storage'),
          h('strong', { class: 'small' }, fmtBytes(totalFootprint)),
        ),
        (totalKnown > 0 || showCache) && h('div', { class: 'storage-bar', 'aria-hidden': 'true' },
          clipsPct > 0 && h('div', { class: 'sb-clips', style: { width: `${clipsPct}%` } }),
          photosPct > 0 && h('div', { class: 'sb-photos', style: { width: `${photosPct}%` } }),
          inboxPct > 0 && h('div', { class: 'sb-inbox', style: { width: `${inboxPct}%` } }),
          cachePct > 0 && h('div', { class: 'sb-cache', style: { width: `${cachePct}%` } }),
        ),
        h('div', { class: 'storage-legend small muted' },
          h('span', {}, h('i', { class: 'dot-lg sb-clips' }), `1s Clips (${fmtBytes(clipsBytes)})`),
          h('span', {}, h('i', { class: 'dot-lg sb-photos' }), `Photos (${fmtBytes(photosBytes)})`),
          h('span', {}, h('i', { class: 'dot-lg sb-inbox' }), `Inbox (${fmtBytes(inboxBytes)})`),
          showCache && h('span', {}, h('i', { class: 'dot-lg sb-cache' }), `App & AI cache (${fmtBytes(cacheBytes)})`),
        ),
        h('p', { class: 'muted small' }, `${inbox.length} item${inbox.length === 1 ? '' : 's'} in inbox · ${usedInbox.length} already used.`),
        h('button', {
          class: 'btn sand',
          disabled: !usedInbox.length,
          onclick: async () => {
            if (!(await confirmDialog(
              `Remove ${usedInbox.length} used original${usedInbox.length === 1 ? '' : 's'} (${fmtBytes(usedBytes)}) from this device? Saved 1-second clips and photos stay in your diary.`,
              'Remove originals',
              { title: 'Free up space' },
            ))) return;
            for (const it of usedInbox) await M.removeInbox(it.id);
            await appState.refreshInboxCount();
            toast(`Freed ${fmtBytes(usedBytes)} ✓`);
            render();
          },
        }, usedInbox.length ? `Free up ${fmtBytes(usedBytes)}: remove used originals` : 'No used originals to remove'),
      ),

      // 3b. Persistent diagnostic error log
      errorLogHost,

      // 4. Smart Install card (hidden once installed)
      !isStandalone && h('section', { class: 'card stack-sm' },
        h('span', { class: 'section-kicker' }, 'Install on your phone'),
        appState.installPrompt
          ? [
            h('p', { class: 'small muted' }, 'Install Video Diary as an app so it appears in the Share menu of Google Photos.'),
            h('button', {
              class: 'btn primary',
              onclick: async () => {
                appState.installPrompt.prompt();
                await appState.installPrompt.userChoice.catch(() => {});
                appState.installPrompt = null;
                render();
              },
            }, 'Install Video Diary'),
          ]
          : h('p', { class: 'small muted' }, 'In Android Chrome, tap ⋮ then "Add to Home screen" (or "Install app"). Once installed, Video Diary appears in the Share menu of Google Photos.'),
      ),
    );
    renderErrorLog();
  }

  window.addEventListener('vd-error-log', renderErrorLog);
  await render();
  if (params?.get('logs') === '1') {
    setTimeout(() => errorLogHost.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  }
  return {
    el,
    cleanup: () => window.removeEventListener('vd-error-log', renderErrorLog),
  };
}

// ---------- import files you've already named by date ----------
// e.g. "20250131.mp4", "20250131_02.jpg". The date in the name wins; files
// without one fall back to the photo/video's own date.
const MEDIA_RE = /\.(jpe?g|png|webp|heic|heif|avif|mp4|mov|m4v|webm|3gp)$/i;

function namedImportCard() {
  const run = async (fileList) => {
    const files = [...fileList].filter((f) => /^(image|video)\//.test(f.type) || MEDIA_RE.test(f.name));
    if (!files.length) return toast('No photos or videos found there');
    toast('Adding in the background. You can carry on using the app.', { ms: 4000 });
    const ok = await importWithProgress(files, { nameFirst: true });
    if (!ok.length) return;
    // Only jump to the calendar/inbox if they're still on Settings.
    const go = (hash) => { if (location.hash.startsWith('#/settings')) location.hash = hash; };
    const byName = ok.filter((i) => i.dateFrom === 'name').length;
    const other = ok.length - byName;
    const dated = `${byName} dated from file names${other ? `, ${other} from their own date` : ''}`;
    if (autoSwitch.getAttribute('aria-checked') === 'true') {
      const n = await runAutofill(await planAutofill({ onlyIds: new Set(ok.map((i) => i.id)) }));
      if (n) {
        toast(`${dated}. Filling ${n} empty day${n === 1 ? '' : 's'} in the background…`, { ms: 6000 });
        go('#/');
        return;
      }
    }
    toast(dated, { ms: 5000 });
    go('#/inbox');
  };
  const autoSwitch = toggleSwitch({
    checked: localStorage.getItem('autoFillNamed') !== '0',
    ariaLabel: 'Fill empty days automatically',
    onchange: (on) => localStorage.setItem('autoFillNamed', on ? '1' : '0'),
  });
  const fillNow = async () => {
    const plan = await planAutofill();
    if (!plan.length) return toast('No empty days have anything waiting in the inbox');
    const clips = plan.filter((p) => p.kind === 'clip').length;
    if (!(await confirmDialog(
      `Fill ${plan.length} empty day${plan.length === 1 ? '' : 's'} from your inbox? ` +
      `${clips ? `${clips} get${clips === 1 ? 's' : ''} its video's best moment` : ''}${clips && plan.length - clips ? ', ' : ''}` +
      `${plan.length - clips ? `${plan.length - clips} get${plan.length - clips === 1 ? 's' : ''} up to 4 photos` : ''}. ` +
      'Days that already have a moment are left alone, and you can change any of them afterwards.',
      `Fill ${plan.length}`,
      { title: 'Fill empty days' },
    ))) return;
    const n = await runAutofill(plan);
    toast(`Filling ${n} day${n === 1 ? '' : 's'} in the background…`, { ms: 5000 });
    location.hash = '#/';
  };
  const filesInput = h('input', {
    // No `accept` filter on purpose: on Android an image/video-only filter opens the
    // Photos picker, which can't reach Google Drive. Without it the Files picker opens,
    // which can. Non-media files are filtered out afterwards.
    type: 'file', multiple: true, hidden: true,
    onchange: (e) => { run(e.target.files); e.target.value = ''; },
  });
  const folderInput = h('input', {
    type: 'file', multiple: true, hidden: true, webkitdirectory: true,
    onchange: (e) => { run(e.target.files); e.target.value = ''; },
  });
  folderInput.setAttribute('webkitdirectory', '');
  watchPicker(filesInput);
  watchPicker(folderInput);
  const touch = matchMedia('(pointer: coarse)').matches;
  let infoOpen = false;
  const infoDrawer = h('div', { class: 'info-drawer small muted', hidden: true },
    h('p', {},
      'For clips and photos already named by date, like ',
      h('code', {}, '20250131.mp4'), ' or ', h('code', {}, '2025-01-31_02.jpg'),
      '. The date comes from the file name first (falling back to the photo or video\'s own capture date if unnamed). Numbered files from the same day stay in order, and anything already in your inbox is skipped.'),
    h('p', {},
      'When auto-fill is on, videos are cut at their best 1-second moment and photo days get up to 4 photos. Existing saved days are never overwritten, and you can edit any day afterwards.'),
    touch && h('p', {},
      'Tip: in the file picker, tap ☰ (top left) and choose Drive to pick straight from a Google Drive folder. Long-press one file, then tap the others (or ⋮ › Select all).'),
  );
  const infoBtn = h('button', {
    type: 'button',
    class: 'info-pill-btn',
    'aria-expanded': 'false',
    onclick: () => {
      infoOpen = !infoOpen;
      infoDrawer.hidden = !infoOpen;
      infoBtn.setAttribute('aria-expanded', String(infoOpen));
      infoBtn.classList.toggle('active', infoOpen);
    },
  }, icon('info', 13), h('span', {}, 'How it works'));

  return h('section', { class: 'card stack-sm' },
    h('div', { class: 'row between' },
      h('span', { class: 'section-kicker' }, 'Import files named by date'),
      infoBtn,
    ),
    infoDrawer,
    h('div', { class: 'list-row' },
      h('span', { class: 'small', style: { fontWeight: '600' } }, 'Auto-fill empty days on import'),
      autoSwitch,
    ),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn sand', onclick: () => filesInput.click() }, icon('plus', 15), h('span', {}, 'Choose files')),
      !touch && h('button', { class: 'btn sand', onclick: () => folderInput.click() }, h('span', {}, 'Choose a folder')),
    ),
    h('button', { class: 'link-btn', onclick: fillNow }, 'Fill empty days from what\'s already in the inbox'),
    filesInput,
    folderInput,
  );
}

// ---------- Google Photos Picker video download proxy ----------
function photosProxySubSection(onChanged) {
  const current = photosProxyUrl();
  const hasLocalOverride = !!localStorage.getItem('googlePhotosProxy');
  const proxyInput = h('input', {
    type: 'url',
    class: 'pill-input',
    placeholder: 'https://video-diary-photos-proxy.you.workers.dev',
    value: localStorage.getItem('googlePhotosProxy') || GOOGLE_PHOTOS_PROXY || '',
  });

  let setupOpen = false;
  const setupDrawer = h('div', { class: 'info-drawer small muted', hidden: true },
    h('p', {},
      'Google blocks browsers from downloading videos straight from the Google Photos Picker (while Android Share strips dates on iPhone .MOV clips). A tiny free Cloudflare Worker streams your picked videos through with their exact Google Photos dates intact:'),
    h('p', {},
      '1. At ', h('strong', {}, 'dash.cloudflare.com'), ' (free), open ',
      h('strong', {}, 'Compute (Workers) → Workers & Pages → Create → Start with Hello World! → Deploy'), '.'),
    h('p', {},
      '2. Tap ', h('strong', {}, 'Edit code'), ', replace everything with the Worker code below, and tap ', h('strong', {}, 'Deploy'), ':'),
    h('div', { class: 'row' },
      h('button', {
        type: 'button',
        class: 'btn small sand',
        onclick: async () => {
          const ok = await copyText(photosWorkerCode);
          toast(ok ? 'Copied Cloudflare Worker code ✓' : 'Could not copy automatically');
        },
      }, icon('copy', 14), h('span', {}, 'Copy Worker code')),
    ),
    h('p', {},
      '3. Paste your ', h('code', {}, 'https://….workers.dev'), ' URL below and tap ', h('strong', {}, 'Save & test'), '.'),
  );

  const setupBtn = h('button', {
    type: 'button',
    class: 'info-pill-btn',
    'aria-expanded': 'false',
    onclick: () => {
      setupOpen = !setupOpen;
      setupDrawer.hidden = !setupOpen;
      setupBtn.setAttribute('aria-expanded', String(setupOpen));
      setupBtn.classList.toggle('active', setupOpen);
    },
  }, icon('info', 13), h('span', {}, '2-min setup'));

  const saveBtn = h('button', {
    type: 'button',
    class: 'btn small primary',
    onclick: async () => {
      const raw = proxyInput.value.trim();
      if (!raw) {
        localStorage.removeItem('googlePhotosProxy');
        toast('Google Photos proxy cleared');
        onChanged?.();
        return;
      }
      saveBtn.disabled = true;
      saveBtn.textContent = 'Testing…';
      try {
        const clean = await G.testPhotosProxy(raw);
        localStorage.setItem('googlePhotosProxy', clean);
        toast('Google Photos video proxy connected ✓');
        onChanged?.();
      } catch (err) {
        errorToast(err, { source: 'Google Photos Proxy' });
      } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Save & test';
      }
    },
  }, 'Save & test');

  return h('div', { class: 'stack-xs', style: { paddingTop: '10px', borderTop: '1px solid var(--border)' } },
    h('div', { class: 'row between wrap' },
      h('div', { class: 'row', style: { gap: '8px' } },
        h('strong', { class: 'small' }, 'Google Photos video proxy'),
        current
          ? h('span', { class: 'pill-badge sage' }, 'Active')
          : h('span', { class: 'pill-badge apricot' }, 'Needed for videos'),
      ),
      setupBtn,
    ),
    setupDrawer,
    !GOOGLE_PHOTOS_PROXY || hasLocalOverride || !current ? [
      h('div', { class: 'row wrap' },
        h('div', { style: { flex: '1 1 210px', minWidth: '0' } }, proxyInput),
        saveBtn,
        hasLocalOverride && h('button', {
          type: 'button',
          class: 'btn small sand',
          onclick: () => {
            localStorage.removeItem('googlePhotosProxy');
            toast('Google Photos proxy removed');
            onChanged?.();
          },
        }, 'Clear'),
      ),
    ] : h('p', { class: 'muted small' }, `Using built-in proxy (${current})`),
  );
}

