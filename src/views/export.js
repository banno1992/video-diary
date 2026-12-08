// Export: render an MP4 in the browser, or download an After Effects script.
import * as P from '../project.js';
import * as S from '../sync.js';
import * as G from '../google.js';
import { appState } from '../state.js';
import { renderMp4, pickSaveFile } from '../render.js';
import { buildAeScript, postScriptName } from '../ae.js';
import { h, fill, toast, errorToast, progressDialog, fmtTime, fmtBytes, downloadBlob, objectUrl, toggleSwitch } from '../ui.js';
import { icon } from '../icons.js';
import { rangeKeys, diffDays, addDays, todayKey, fromKey, toKey, monthName } from '../dates.js';
import { openWatchModal } from './watch.js';

function slugify(title) {
  return (title || 'video-diary').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'video-diary';
}

function clampDate(d, min, max) {
  if (d < min) return min;
  if (d > max) return max;
  return d;
}

const dayShort = (key) => { const d = fromKey(key); return `${d.getDate()} ${monthName(d.getMonth(), true)}`; };

// ---------- watch in the app ----------
// A lighter, half-size render kept only in memory. It is thrown away as soon
// as anything in the diary changes, and when the app is closed. Never saved.
let preview = null; // { url, from, to, size }
function clearPreview() {
  if (!preview) return;
  URL.revokeObjectURL(preview.url);
  preview = null;
  window.dispatchEvent(new Event('vd-preview-cleared'));
}
P.onChange((_, info = {}) => {
  if (info.fromSync && !info.contentChanged) return;
  clearPreview();
});

export async function exportView() {
  const project = P.get();
  const s = project.settings;
  const lastDay = addDays(s.startDate, s.length - 1);
  const today = todayKey();
  const defaultTo = lastDay < today ? lastDay : (today < s.startDate ? lastDay : today);

  const from = h('input', {
    type: 'date', class: 'date-inline', value: s.startDate, min: s.startDate, max: lastDay,
    onchange: () => { activePreset = 'custom'; renderPresets(); refresh(); },
  });
  const to = h('input', {
    type: 'date', class: 'date-inline', value: defaultTo, min: s.startDate, max: lastDay,
    onchange: () => { activePreset = 'custom'; renderPresets(); refresh(); },
  });

  const heroSub = h('p', { class: 'hero-sub' }, '');
  appState.setHero(
    h('div', {},
      h('h2', { class: 'hero-title' }, 'Export film'),
      heroSub,
    ),
  );

  // Quick date range presets
  const td = fromKey(defaultTo);
  const thisMonthStart = clampDate(toKey(new Date(td.getFullYear(), td.getMonth(), 1, 12)), s.startDate, lastDay);
  const lastMonthStart = clampDate(toKey(new Date(td.getFullYear(), td.getMonth() - 1, 1, 12)), s.startDate, lastDay);
  const lastMonthEnd = clampDate(toKey(new Date(td.getFullYear(), td.getMonth(), 0, 12)), s.startDate, lastDay);
  const weekStart = clampDate(addDays(defaultTo, -6), s.startDate, lastDay);

  const presets = [
    { id: 'week', label: 'Last 7 days', a: weekStart, b: defaultTo },
    { id: 'month', label: 'This month', a: thisMonthStart, b: defaultTo },
    { id: 'lastMonth', label: 'Last month', a: lastMonthStart, b: lastMonthEnd },
    { id: 'all', label: 'Whole diary', a: s.startDate, b: defaultTo },
  ];
  let activePreset = 'all';
  let aeOpen = false;

  const presetHost = h('div', { class: 'chips' });
  const rangeSummaryBadge = h('span', { class: 'pill-badge sage' }, '');
  const durationBadge = h('span', { class: 'muted small' }, '');
  const syncWarning = h('p', { class: 'warn-note small', hidden: true });
  const renderBtnLabel = h('span', {}, 'Render & save MP4');
  const watchBtnLabel = h('span', {}, 'Quick 540p preview');
  let renderCtaBtn = null;
  let previewCtaBtn = null;
  let instantCtaBtn = null;
  const result = h('div', { class: 'export-result' });
  const player = h('div', { class: 'export-player' });
  const aeBody = h('div');
  const aeChevron = icon('chevDown', 16);

  function range() {
    const a = from.value || s.startDate;
    const b = to.value || lastDay;
    return a <= b ? [a, b] : [b, a];
  }

  function renderPresets() {
    fill(presetHost, presets.map((p) => h('button', {
      class: `preset-pill${activePreset === p.id ? ' active' : ''}`,
      onclick: () => {
        activePreset = p.id;
        from.value = p.a;
        to.value = p.b;
        renderPresets();
        refresh();
      },
    }, p.label)));
  }

  function refresh() {
    const [a, b] = range();
    const keys = rangeKeys(a, diffDays(a, b) + 1);
    const filled = keys.filter((k) => P.getDay(k)).length;
    const secs = s.skipEmpty ? filled : keys.length;
    const notBacked = Object.values(project.media).filter((m) => !m.driveId).length;

    heroSub.textContent = `${s.width}×${s.height} vertical · ${s.fps} fps · ${fmtTime(secs)} output`;
    rangeSummaryBadge.textContent = `${filled} of ${keys.length} days`;
    durationBadge.textContent = `${fmtTime(secs)} total`;
    renderBtnLabel.textContent = secs > 0 ? `Render & save ${fmtTime(secs)} MP4` : 'Render & save MP4';
    watchBtnLabel.textContent = secs > 0 ? `Quick 540p preview (${fmtTime(secs)})` : 'Quick 540p preview';
    if (renderCtaBtn) renderCtaBtn.disabled = secs === 0;
    if (previewCtaBtn) previewCtaBtn.disabled = secs === 0;
    if (instantCtaBtn) instantCtaBtn.disabled = filled === 0;

    if (notBacked > 0 && G.isConfigured() && !G.isSignedIn()) {
      syncWarning.hidden = false;
      syncWarning.textContent = `${notBacked} item${notBacked === 1 ? '' : 's'} not backed up yet — sync before using the After Effects folder in Drive.`;
    } else {
      syncWarning.hidden = true;
    }
  }

  const audioSwitch = toggleSwitch({
    checked: s.audio,
    ariaLabel: 'Include sound',
    onchange: async (on) => { await P.updateSettings({ audio: on }); refresh(); },
  });
  const skipSwitch = toggleSwitch({
    checked: s.skipEmpty,
    ariaLabel: 'Skip empty days',
    onchange: async (on) => { await P.updateSettings({ skipEmpty: on }); refresh(); },
  });

  function showPlayer({ autoplay = false } = {}) {
    if (!preview) return player.replaceChildren();
    const [a, b] = range();
    const same = preview.from === a && preview.to === b;
    const previewName = `${slugify(s.title)}_${preview.from}_to_${preview.to}_540p.mp4`;
    const previewFile = preview.blob ? new File([preview.blob], previewName, { type: 'video/mp4' }) : null;
    const video = h('video', { class: 'result-video', controls: true, playsInline: true, src: preview.url });
    // Box exactly the film's shape, so there are no bars down the sides.
    video.style.aspectRatio = `${s.width} / ${s.height}`;
    if (autoplay) video.autoplay = true;
    fill(player,
      h('div', { class: 'card stack-sm player-card' },
        h('div', { class: 'row between' },
          h('strong', { class: 'small' }, `540p Preview · ${dayShort(preview.from)} – ${dayShort(preview.to)}`),
          h('button', { class: 'link-btn muted', onclick: () => { clearPreview(); } }, icon('close', 13), h('span', {}, 'Close')),
        ),
        video,
        h('p', { class: 'muted small' },
          `540×960 MP4 · ${fmtBytes(preview.size)}`,
          !same ? ' · Rendered from previous date range' : '',
        ),
        preview.blob && h('div', { class: 'row wrap' },
          h('button', {
            class: 'btn small sand',
            onclick: () => downloadBlob(preview.blob, previewName),
          }, icon('download', 14), h('span', {}, 'Save 540p MP4')),
          previewFile && navigator.canShare?.({ files: [previewFile] }) && h('button', {
            class: 'btn small sand',
            onclick: () => navigator.share({ files: [previewFile] }).catch(() => {}),
          }, icon('share', 14), h('span', {}, 'Share…')),
        ),
        h('p', { class: 'muted small' },
          'Kept in memory until your diary changes or the app closes — save above if you\'d like to keep this lighter copy.'),
      ),
    );
    if (autoplay) player.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const onCleared = () => player.replaceChildren();
  window.addEventListener('vd-preview-cleared', onCleared);

  async function watchNow() {
    const [a, b] = range();
    if (preview && preview.from === a && preview.to === b) return showPlayer({ autoplay: true });
    clearPreview();
    const prog = progressDialog('Preparing your preview', { cancellable: true, withPreview: true });
    const wake = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
      const blob = await renderMp4({
        project, from: a, to: b, getBlob: S.assetBlob, signal: prog.signal, preview: true,
        onProgress: (done, total, eta, frameCanvas) => {
          prog.update(done / total, `Day ${done} of ${total} · ~${fmtTime(eta)} left`, frameCanvas);
        },
      });
      prog.close();
      preview = { blob, url: URL.createObjectURL(blob), from: a, to: b, size: blob.size };
      showPlayer({ autoplay: true });
    } catch (err) {
      prog.close();
      if (err.name === 'AbortError') toast('Preview cancelled');
      else errorToast(err);
    } finally {
      wake?.release?.();
    }
  }

  async function renderNow() {
    const [a, b] = range();
    const name = `${slugify(s.title)}_${a}_to_${b}.mp4`;
    let writable = null;
    try {
      writable = await pickSaveFile(name);
    } catch {
      return; // cancelled the save dialog
    }
    const prog = progressDialog('Rendering your video', { cancellable: true, withPreview: true });
    const wake = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
      const blob = await renderMp4({
        project, from: a, to: b, getBlob: S.assetBlob, writable, signal: prog.signal,
        onProgress: (done, total, eta, frameCanvas) => {
          prog.update(done / total, `Day ${done} of ${total} · ~${fmtTime(eta)} left. Keep screen open.`, frameCanvas);
        },
      });
      prog.close();
      if (!blob) {
        toast('Saved ✓');
        fill(result, h('div', { class: 'card' }, h('p', { class: 'small' }, `Saved ${name}.`)));
        return;
      }
      const file = new File([blob], name, { type: 'video/mp4' });
      fill(result,
        h('div', { class: 'card stack-sm' },
          h('video', { class: 'result-video', controls: true, playsInline: true, src: objectUrl(blob) }),
          h('p', { class: 'muted small' }, `${name} · ${fmtBytes(blob.size)}`),
          h('div', { class: 'row wrap' },
            h('button', { class: 'btn primary', onclick: () => downloadBlob(blob, name) }, icon('download', 15), h('span', {}, 'Download')),
            navigator.canShare?.({ files: [file] }) && h('button', {
              class: 'btn sand',
              onclick: () => navigator.share({ files: [file] }).catch(() => {}),
            }, icon('share', 15), h('span', {}, 'Share…')),
            G.isConfigured() && h('button', {
              class: 'btn sand',
              onclick: async (e) => {
                e.currentTarget.disabled = true;
                const p = progressDialog('Saving to Google Drive');
                try {
                  if (!G.isSignedIn()) await G.signIn();
                  await G.uploadExport(blob, name);
                  toast('Saved to the Video Diary folder in Drive');
                } catch (err) { errorToast(err); e.currentTarget.disabled = false; } finally { p.close(); }
              },
            }, 'Save to Google Drive'),
          ),
        ),
      );
    } catch (err) {
      prog.close();
      if (err.name === 'AbortError') toast('Render cancelled');
      else errorToast(err);
    } finally {
      wake?.release?.();
    }
  }

  function aeScript() {
    const [a, b] = range();
    const js = buildAeScript(project, a, b);
    downloadBlob(new Blob([js], { type: 'text/plain' }), `${slugify(s.title)}_${a}_to_${b}.jsx`);
  }

  function renderAe() {
    aeChevron.style.transform = aeOpen ? 'rotate(180deg)' : 'rotate(0)';
    if (!aeOpen) { aeBody.replaceChildren(); return; }
    fill(aeBody,
      h('div', { class: 'ae-body stack-sm' },
        h('ol', { class: 'small muted ae-steps' },
          h('li', {}, 'Sync so all clips and photos are in Google Drive.'),
          h('li', {}, 'On your computer, open drive.google.com, right-click "Video Diary", choose Download, and unzip it.'),
          h('li', {}, `Install "${project.overlay.font}" from fonts.google.com (After Effects looks for ${postScriptName(project.overlay.font, project.overlay.weight)}).`),
          h('li', {}, 'Download the script below. In After Effects: File › Scripts › Run Script File…, pick the script, then the unzipped folder.'),
        ),
        h('button', { class: 'btn sand', onclick: aeScript }, icon('download', 15), h('span', {}, 'Download After Effects script (.jsx)')),
        h('p', { class: 'muted small' }, 'Creates one comp: one layer per clip/photo, zoom keyframes, and a single Date Controls null.'),
      ),
    );
  }

  renderCtaBtn = h('button', { class: 'btn primary full lg', onclick: renderNow }, icon('download', 16), renderBtnLabel);
  previewCtaBtn = h('button', { class: 'btn sand full', onclick: watchNow }, icon('film', 15), watchBtnLabel);
  instantCtaBtn = h('button', {
    class: 'link-btn',
    onclick: () => {
      const [a, b] = range();
      openWatchModal({ keys: rangeKeys(a, diffDays(a, b) + 1), title: s.title || 'Video Diary' });
    },
  }, icon('play', 13), h('span', {}, 'Open instant player (no render)'));

  renderPresets();
  refresh();
  renderAe();
  showPlayer();

  const el = h('div', { class: 'export narrow stack' },
    presetHost,
    h('section', { class: 'card list-card' },
      h('div', { class: 'list-row' },
        h('div', {}, h('span', { class: 'muted small' }, 'From'), h('div', {}, from)),
        rangeSummaryBadge,
      ),
      h('div', { class: 'list-row' },
        h('div', {}, h('span', { class: 'muted small' }, 'To'), h('div', {}, to)),
        durationBadge,
      ),
      h('div', { class: 'list-row' },
        h('span', { class: 'small', style: { fontWeight: '600' } }, 'Include sound'),
        audioSwitch,
      ),
      h('div', { class: 'list-row' },
        h('span', { class: 'small', style: { fontWeight: '600' } }, 'Skip empty days'),
        skipSwitch,
      ),
    ),
    syncWarning,
    renderCtaBtn,
    result,
    previewCtaBtn,
    h('div', { class: 'row center' }, instantCtaBtn),
    player,
    h('p', { class: 'muted small center' }, 'Tip: try "Last 7 days" first to check pacing & date styling. Desktop Chrome streams long exports straight to disk.'),
    h('section', { class: 'card accordion-card' },
      h('button', {
        class: 'accordion-head',
        'aria-expanded': String(aeOpen),
        onclick: (e) => {
          aeOpen = !aeOpen;
          e.currentTarget.setAttribute('aria-expanded', String(aeOpen));
          renderAe();
        },
      },
      h('div', {},
        h('strong', { class: 'small' }, 'Build in After Effects'),
        h('p', { class: 'muted small', style: { margin: '2px 0 0' } }, 'Download a .jsx comp builder for desktop editing'),
      ),
      aeChevron),
      aeBody,
    ),
  );
  return { el, cleanup: () => window.removeEventListener('vd-preview-cleared', onCleared) };
}
