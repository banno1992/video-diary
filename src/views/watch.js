// Instant in-app keepsake player: plays filled days back-to-back (1s each)
// right inside a modal without waiting for an MP4 export.
import * as P from '../project.js';
import * as M from '../media.js';
import * as S from '../sync.js';
import { h, toast } from '../ui.js';
import { icon } from '../icons.js';
import { fromKey, monthName } from '../dates.js';
import { drawSource, drawOverlay, drawEmpty, ensureFont, kenBurnsZoom, photoAt } from '../compose.js';
import { logError } from '../errors.js';

const PW = 540, PH = 960;

function shortDate(key) {
  const d = fromKey(key);
  return `${d.getDate()} ${monthName(d.getMonth(), true)} ${d.getFullYear()}`;
}

export async function openWatchModal({ keys, title = 'Watch diary' }) {
  const project = P.get();
  const filledKeys = keys.filter((k) => P.getDay(k));
  if (!filledKeys.length) {
    toast('Fill at least one day first to preview your diary.');
    return;
  }
  await ensureFont(project.overlay);

  let idx = 0;
  let playing = true;
  let muted = !project.settings.audio;
  let closed = false;
  let raf = 0;
  let startTime = performance.now();
  let pausedElapsed = 0;
  let hasPainted = false;

  const canvas = h('canvas', { width: PW, height: PH, class: 'watch-canvas' });
  const ctx = canvas.getContext('2d');
  const makeVideo = () => {
    const v = h('video', { playsInline: true, muted: true, preload: 'auto', class: 'hidden-video' });
    v.setAttribute('playsinline', '');
    return v;
  };
  const videos = [makeVideo(), makeVideo()];

  const sub = h('p', { class: 'watch-sub' }, '');
  const bars = filledKeys.length <= 40
    ? filledKeys.map(() => h('div', { class: 'watch-seg' }, h('div', { class: 'watch-seg-fill' })))
    : null;
  const overallFill = !bars ? h('div', { class: 'watch-seg-fill' }) : null;
  const progressRow = bars
    ? h('div', { class: 'watch-bars' }, bars)
    : h('div', { class: 'watch-bars' }, h('div', { class: 'watch-seg' }, overallFill));

  const playBtn = h('button', {
    class: 'watch-ctl',
    'aria-label': 'Play or pause',
    onclick: () => togglePlay(),
  }, icon('pause', 18));

  const soundBtn = h('button', {
    class: 'watch-ctl',
    'aria-label': 'Toggle sound',
    onclick: () => {
      muted = !muted;
      const cur = slots[activeSlot];
      if (cur.kind === 'clip') cur.video.muted = muted || !cur.audio;
      soundBtn.replaceChildren(icon(muted ? 'volOff' : 'volOn', 18));
    },
  }, icon(muted ? 'volOff' : 'volOn', 18));

  const closeBtn = h('button', {
    class: 'watch-ctl',
    'aria-label': 'Close player',
    onclick: () => close(),
  }, icon('close', 18));

  const missingBtn = h('button', {
    type: 'button',
    class: 'watch-missing-btn',
    hidden: true,
    onclick: () => {
      const cur = slots[activeSlot];
      const targetHash = cur?.missingHref || `#/day/${filledKeys[idx]}`;
      close();
      location.hash = targetHash;
    },
  }, '');

  const stage = h('div', { class: 'watch-stage' },
    canvas,
    h('button', { class: 'watch-tap watch-tap-l', 'aria-label': 'Previous day', onclick: () => jump(idx - 1) }),
    h('button', { class: 'watch-tap watch-tap-c', 'aria-label': 'Play or pause', onclick: () => togglePlay() }),
    h('button', { class: 'watch-tap watch-tap-r', 'aria-label': 'Next day', onclick: () => jump(idx + 1) }),
    missingBtn,
  );

  const modal = h('div', {
    class: 'watch-modal',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    onclick: (e) => { if (e.target === modal) close(); },
  },
  h('div', { class: 'watch-card' },
    h('div', { class: 'watch-head' },
      h('div', { class: 'watch-meta' }, h('p', { class: 'watch-title' }, title), sub),
      h('div', { class: 'watch-head-actions' }, soundBtn, playBtn, closeBtn),
    ),
    progressRow,
    stage,
    h('p', { class: 'watch-hint' }, 'Tap left / right to skip · tap centre to pause'),
  ));
  document.body.append(modal, ...videos);

  // Two-slot double buffer: while slots[activeSlot] plays the current second,
  // slots[1 - activeSlot] preloads and decodes the first frame of the next day.
  const createSlot = (v) => ({
    video: v, index: -1, key: null, kind: 'loading',
    view: null, audio: true, url: null, photos: null, seq: 0, ready: false,
    missingTitle: '', missingSub: '', missingLabel: '', missingHref: '',
  });
  const slots = [createSlot(videos[0]), createSlot(videos[1])];
  let activeSlot = 0;

  function normIndex(i) {
    return ((i % filledKeys.length) + filledKeys.length) % filledKeys.length;
  }

  function disposeSlot(slot) {
    slot.seq++;
    slot.video.pause();
    slot.video.muted = true;
    slot.video.removeAttribute('src');
    if (slot.url) { URL.revokeObjectURL(slot.url); slot.url = null; }
    if (slot.photos) { slot.photos.forEach((p) => p.bitmap?.close?.()); slot.photos = null; }
    slot.index = -1;
    slot.key = null;
    slot.kind = 'loading';
    slot.view = null;
    slot.audio = true;
    slot.ready = false;
    slot.missingTitle = '';
    slot.missingSub = '';
    slot.missingLabel = '';
    slot.missingHref = '';
  }

  function setMissingInfo(slot, err) {
    slot.kind = 'missing';
    const dayStr = shortDate(slot.key);
    const code = err?.code;
    if (code === 'DRIVE_MISSING') {
      slot.missingTitle = 'Saved clip missing from Google Drive';
      slot.missingSub = `Open ${dayStr} to pick a replacement or clear it`;
      slot.missingLabel = `Open ${dayStr} to fix ›`;
      slot.missingHref = `#/day/${slot.key}`;
    } else if (code === 'AUTH_REQUIRED') {
      slot.missingTitle = 'Backed up in Google Drive';
      slot.missingSub = 'Sync in Settings to download onto this device';
      slot.missingLabel = 'Open Settings to sync ›';
      slot.missingHref = '#/settings';
    } else if (code === 'UNSYNCED_DEVICE') {
      slot.missingTitle = 'Clip stored on another device';
      slot.missingSub = 'Sync that device first to back it up to Drive';
      slot.missingLabel = `Open ${dayStr} ›`;
      slot.missingHref = `#/day/${slot.key}`;
    } else {
      if (err) logError(err, { source: 'Watch Player', context: { day: slot.key } });
      slot.missingTitle = 'Couldn\'t load this day\'s clip';
      slot.missingSub = `Open ${dayStr} to re-save it`;
      slot.missingLabel = `Open ${dayStr} ›`;
      slot.missingHref = `#/day/${slot.key}`;
    }
  }

  function syncMissingBtn(slot) {
    const show = slot.ready && slot.kind === 'missing' && !!slot.missingLabel;
    missingBtn.hidden = !show;
    if (show) missingBtn.textContent = slot.missingLabel;
  }

  function startActiveSlot(slot) {
    startTime = performance.now();
    pausedElapsed = 0;
    syncMissingBtn(slot);
    if (slot.kind === 'clip') {
      const v = slot.video;
      if (v.currentTime > 0.01) v.currentTime = 0;
      v.muted = muted || !slot.audio;
      if (playing) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
    }
    // Preload the following day into the standby slot during this 1s window.
    const standby = slots[1 - activeSlot];
    const nextIdx = normIndex(slot.index + 1);
    if (standby.index !== nextIdx) prepareSlot(standby, nextIdx);
  }

  async function prepareSlot(slot, targetIdx) {
    const ni = normIndex(targetIdx);
    disposeSlot(slot);
    const seq = slot.seq;
    slot.index = ni;
    slot.key = filledKeys[ni];
    const day = P.getDay(slot.key);

    try {
      if (day?.clip) {
        const blob = await S.assetBlob(day.clip.mediaId, { interactive: false });
        if (closed || slot.seq !== seq) return;
        if (!blob) {
          setMissingInfo(slot, null);
        } else {
          const url = URL.createObjectURL(blob);
          slot.url = url;
          slot.view = day.clip.view;
          slot.audio = day.clip.audio !== false;
          slot.kind = 'clip';
          const v = slot.video;
          v.muted = true;
          v.src = url;
          v.currentTime = 0;
          if (v.readyState < 2) {
            await new Promise((resolve) => {
              const timer = setTimeout(resolve, 4000);
              const done = () => {
                clearTimeout(timer);
                v.removeEventListener('loadeddata', done);
                v.removeEventListener('error', done);
                resolve();
              };
              v.addEventListener('loadeddata', done, { once: true });
              v.addEventListener('error', done, { once: true });
              v.load();
            });
          }
          if (closed || slot.seq !== seq) return;
          if (v.error) setMissingInfo(slot, new Error('Video element failed to decode saved clip'));
        }
      } else if (day?.photos?.length) {
        const photos = [];
        for (const p of day.photos) {
          const bmp = await M.loadBitmap(await S.assetBlob(p.mediaId, { interactive: false }));
          if (closed || slot.seq !== seq) {
            bmp.close();
            photos.forEach((x) => x.bitmap.close());
            return;
          }
          photos.push({ bitmap: bmp, view: p.view, motion: p.motion || 'in' });
        }
        slot.photos = photos;
        slot.kind = 'photos';
      } else {
        setMissingInfo(slot, null);
      }
    } catch (err) {
      if (closed || slot.seq !== seq) return;
      setMissingInfo(slot, err);
    }

    slot.ready = true;
    if (!closed && slots[activeSlot] === slot) startActiveSlot(slot);
  }

  function activateIndex(targetIdx) {
    const ni = normIndex(targetIdx);
    idx = ni;
    const key = filledKeys[idx];
    sub.textContent = `Day ${idx + 1} of ${filledKeys.length} · ${shortDate(key)}`;
    updateBars(0);
    missingBtn.hidden = true;

    const otherIdx = 1 - activeSlot;
    const standby = slots[otherIdx];
    if (standby.index === ni) {
      disposeSlot(slots[activeSlot]);
      activeSlot = otherIdx;
      if (standby.ready) startActiveSlot(standby);
      return;
    }

    disposeSlot(slots[activeSlot]);
    prepareSlot(slots[activeSlot], ni);
  }

  function updateBars(prog) {
    if (bars) {
      bars.forEach((seg, i) => {
        const fillEl = seg.firstChild;
        fillEl.style.width = i < idx ? '100%' : i === idx ? `${Math.min(100, prog * 100)}%` : '0%';
      });
    } else if (overallFill) {
      overallFill.style.width = `${((idx + prog) / filledKeys.length) * 100}%`;
    }
  }

  function togglePlay() {
    if (playing) {
      pausedElapsed = Math.max(0, (performance.now() - startTime) / 1000);
      playing = false;
    } else {
      startTime = performance.now() - pausedElapsed * 1000;
      playing = true;
    }
    playBtn.replaceChildren(icon(playing ? 'pause' : 'play', 18));
    const cur = slots[activeSlot];
    if (cur.ready && cur.kind === 'clip') {
      if (playing) cur.video.play().catch(() => {});
      else cur.video.pause();
    }
  }

  function jump(next) {
    activateIndex(next);
  }

  function tick(now) {
    if (closed) return;
    raf = requestAnimationFrame(tick);

    let cur = slots[activeSlot];
    let elapsed = playing ? Math.max(0, (now - startTime) / 1000) : pausedElapsed;
    const missingHold = 1.8;

    // Swap synchronously at the end of a second so the preloaded slot paints immediately.
    if (cur.ready && playing) {
      const doneClip = cur.kind === 'clip' && (
        elapsed >= 1.02 || (cur.video.readyState >= 2 && (cur.video.ended || cur.video.currentTime >= 0.985))
      );
      const donePhotos = cur.kind === 'photos' && elapsed >= 1.0;
      const doneMissing = cur.kind === 'missing' && elapsed >= missingHold;
      if (doneClip || donePhotos || doneMissing) {
        activateIndex(idx + 1);
        cur = slots[activeSlot];
        elapsed = playing ? Math.max(0, (now - startTime) / 1000) : 0;
      }
    }

    if (!cur.ready) {
      if (!hasPainted) drawEmpty(ctx, PW, PH);
      return; // keep last frame visible while a manual skip finishes loading
    }

    const key = filledKeys[idx];
    if (cur.kind === 'clip') {
      if (cur.video.readyState >= 2) {
        drawEmpty(ctx, PW, PH);
        drawSource(ctx, cur.video, cur.video.videoWidth, cur.video.videoHeight, PW, PH, cur.view);
        drawOverlay(ctx, project.overlay, key, project.settings.startDate, PW, PH);
        hasPainted = true;
      } else if (!hasPainted) {
        drawEmpty(ctx, PW, PH);
      }
      const prog = Math.min(1, cur.video.readyState >= 2 ? cur.video.currentTime : elapsed);
      updateBars(prog);
    } else if (cur.kind === 'photos' && cur.photos?.length) {
      drawEmpty(ctx, PW, PH);
      const t = Math.min(0.999, Math.max(0, elapsed));
      const { index, progress } = photoAt(cur.photos, t);
      const p = cur.photos[index];
      const z = kenBurnsZoom(p.view, p.motion, project.settings.kenBurns, progress, cur.photos.length);
      drawSource(ctx, p.bitmap, p.bitmap.width, p.bitmap.height, PW, PH, { ...p.view, zoom: z });
      drawOverlay(ctx, project.overlay, key, project.settings.startDate, PW, PH);
      hasPainted = true;
      updateBars(t);
    } else if (cur.kind === 'missing') {
      ctx.fillStyle = '#27241e';
      ctx.fillRect(0, 0, PW, PH);
      ctx.fillStyle = '#ece6da';
      ctx.font = '600 22px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(cur.missingTitle || 'Clip unavailable', PW / 2, PH / 2 - 22);
      if (cur.missingSub) {
        ctx.fillStyle = '#a8a092';
        ctx.font = '17px system-ui';
        ctx.fillText(cur.missingSub, PW / 2, PH / 2 + 12);
      }
      drawOverlay(ctx, project.overlay, key, project.settings.startDate, PW, PH);
      hasPainted = true;
      updateBars(Math.min(1, elapsed / missingHold));
    }
  }

  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') jump(idx + 1);
    else if (e.key === 'ArrowLeft') jump(idx - 1);
    else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  };
  window.addEventListener('keydown', onKey);

  function close() {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKey);
    disposeSlot(slots[0]);
    disposeSlot(slots[1]);
    videos[0].remove();
    videos[1].remove();
    modal.remove();
  }

  activateIndex(0);
  raf = requestAnimationFrame(tick);
}
