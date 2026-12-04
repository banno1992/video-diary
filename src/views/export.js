// Export: render an MP4 in the browser, or download an After Effects script.
import * as P from '../project.js';
import * as S from '../sync.js';
import * as G from '../google.js';
import { renderMp4, pickSaveFile } from '../render.js';
import { buildAeScript, postScriptName } from '../ae.js';
import { h, fill, toast, errorToast, progressDialog, fmtTime, fmtBytes, downloadBlob } from '../ui.js';
import { rangeKeys, diffDays, addDays, todayKey } from '../dates.js';

export async function exportView() {
  const project = P.get();
  const s = project.settings;
  const lastDay = addDays(s.startDate, s.length - 1);
  const from = h('input', { type: 'date', class: 'input', value: s.startDate, min: s.startDate, max: lastDay, onchange: refresh });
  const to = h('input', { type: 'date', class: 'input', value: lastDay < todayKey() ? lastDay : todayKey(), min: s.startDate, max: lastDay, onchange: refresh });
  const info = h('p', { class: 'muted' });
  const result = h('div');

  function range() {
    const a = from.value || s.startDate;
    const b = to.value || lastDay;
    return a <= b ? [a, b] : [b, a];
  }

  function refresh() {
    const [a, b] = range();
    const keys = rangeKeys(a, diffDays(a, b) + 1);
    const filled = keys.filter((k) => P.getDay(k)).length;
    const secs = s.skipEmpty ? filled : keys.length;
    const notBacked = Object.values(project.media).filter((m) => !m.driveId).length;
    fill(info, 
      `${filled} of ${keys.length} days filled. The video will be ${fmtTime(secs)} long`,
      s.skipEmpty && filled < keys.length ? ' (empty days are skipped).' : '.',
      notBacked > 0 && !G.isSignedIn() ? h('span', {}, h('br'), `${notBacked} item(s) aren't backed up yet, so the After Effects folder in Drive will be missing them. Sync first.`) : null,
    );
  }

  const opt = (label, prop) => h('label', { class: 'check' }, h('input', {
    type: 'checkbox', checked: s[prop],
    onchange: async (e) => { await P.updateSettings({ [prop]: e.target.checked }); refresh(); },
  }), label);

  async function renderNow() {
    const [a, b] = range();
    const name = `video-diary_${a}_to_${b}.mp4`;
    let writable = null;
    try {
      writable = await pickSaveFile(name);
    } catch {
      return; // cancelled the save dialog
    }
    const prog = progressDialog('Rendering your video', { cancellable: true });
    const wake = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
      const blob = await renderMp4({
        project, from: a, to: b, getBlob: S.assetBlob, writable, signal: prog.signal,
        onProgress: (done, total, eta) => prog.update(done / total, `Day ${done} of ${total} · about ${fmtTime(eta)} left. Keep this screen open.`),
      });
      prog.close();
      if (!blob) {
        toast('Saved ✓');
        fill(result, h('p', {}, `Saved ${name}.`));
        return;
      }
      const file = new File([blob], name, { type: 'video/mp4' });
      fill(result, 
        h('video', { class: 'result-video', controls: true, playsInline: true, src: URL.createObjectURL(blob) }),
        h('p', { class: 'muted small' }, `${name} · ${fmtBytes(blob.size)}`),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn primary', onclick: () => downloadBlob(blob, name) }, 'Download'),
          navigator.canShare?.({ files: [file] }) && h('button', { class: 'btn', onclick: () => navigator.share({ files: [file] }).catch(() => {}) }, 'Share…'),
          G.isConfigured() && h('button', {
            class: 'btn',
            onclick: async (e) => {
              e.target.disabled = true;
              const p = progressDialog('Saving to Google Drive');
              try {
                if (!G.isSignedIn()) await G.signIn();
                await G.uploadExport(blob, name);
                toast('Saved to the Video Diary folder in Drive');
              } catch (err) { errorToast(err); e.target.disabled = false; } finally { p.close(); }
            },
          }, 'Save to Google Drive')),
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
    downloadBlob(new Blob([js], { type: 'text/plain' }), `video-diary_${a}_to_${b}.jsx`);
  }

  refresh();
  return h('div', { class: 'export pad' },
    h('h2', {}, 'Export'),
    h('section', { class: 'card' },
      h('div', { class: 'row wrap' },
        h('label', { class: 'field inline' }, h('span', {}, 'From'), from),
        h('label', { class: 'field inline' }, h('span', {}, 'To'), to)),
      h('div', { class: 'row wrap' }, opt('Include sound', 'audio'), opt('Skip empty days', 'skipEmpty')),
      info,
      h('p', { class: 'muted small' }, 'Tip: export a single week to check how it looks before doing the whole year.'),
    ),
    h('section', { class: 'card' },
      h('h3', {}, 'Make the video here'),
      h('p', { class: 'muted small' }, `${s.width}×${s.height}, ${s.fps} fps MP4. A whole year takes a while: a computer is much quicker than a phone. On a computer you'll be asked where to save it first.`),
      h('button', { class: 'btn primary', onclick: renderNow }, 'Render MP4'),
      result,
    ),
    h('section', { class: 'card' },
      h('h3', {}, 'Build it in After Effects'),
      h('ol', { class: 'small' },
        h('li', {}, 'Sync, so all clips and photos are in Google Drive.'),
        h('li', {}, 'On your computer, open drive.google.com, right-click the "Video Diary" folder, choose Download, and unzip it.'),
        h('li', {}, `Install the font "${project.overlay.font}" from fonts.google.com (After Effects looks for ${postScriptName(project.overlay.font, project.overlay.weight)}).`),
        h('li', {}, 'Download the script below. In After Effects: File › Scripts › Run Script File…, pick the script, then pick the unzipped Video Diary folder.'),
      ),
      h('button', { class: 'btn', onclick: aeScript }, 'Download After Effects script'),
      h('p', { class: 'muted small' }, 'You get one comp: one layer per clip or photo, zoom keyframes on photos, and one "Date" text layer with a keyframe per day.'),
    ),
  );
}
