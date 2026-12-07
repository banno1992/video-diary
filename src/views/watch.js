// Instant in-app keepsake player: plays filled days back-to-back (1s each)
// right inside a modal without waiting for an MP4 export.
import * as P from '../project.js';
import * as M from '../media.js';
import * as S from '../sync.js';
import { h, toast } from '../ui.js';
import { icon } from '../icons.js';
import { fromKey, monthName } from '../dates.js';
import { drawSource, drawOverlay, drawEmpty, ensureFont, kenBurnsZoom, photoAt } from '../compose.js';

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

  const canvas = h('canvas', { width: PW, height: PH, class: 'watch-canvas' });
  const ctx = canvas.getContext('2d');
  const video = h('video', { playsInline: true, muted, preload: 'auto', class: 'hidden-video' });
  video.setAttribute('playsinline', '');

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
      video.muted = muted;
      soundBtn.replaceChildren(icon(muted ? 'volOff' : 'volOn', 18));
    },
  }, icon(muted ? 'volOff' : 'volOn', 18));

  const closeBtn = h('button', {
    class: 'watch-ctl',
    'aria-label': 'Close player',
    onclick: () => close(),
  }, icon('close', 18));

  const stage = h('div', { class: 'watch-stage' },
    canvas,
    h('button', { class: 'watch-tap watch-tap-l', 'aria-label': 'Previous day', onclick: () => jump(idx - 1) }),
    h('button', { class: 'watch-tap watch-tap-c', 'aria-label': 'Play or pause', onclick: () => togglePlay() }),
    h('button', { class: 'watch-tap watch-tap-r', 'aria-label': 'Next day', onclick: () => jump(idx + 1) }),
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
  document.body.append(modal, video);

  // Active day media state
  let current = null; // { kind: 'clip', view, url } | { kind: 'photos', photos: [{ bitmap, view, motion }] } | { kind: 'missing' }
  let loadSeq = 0;

  function disposeCurrent() {
    video.pause();
    video.removeAttribute('src');
    if (current?.url) URL.revokeObjectURL(current.url);
    if (current?.photos) current.photos.forEach((p) => p.bitmap?.close?.());
    current = null;
  }

  async function loadIndex(i) {
    const seq = ++loadSeq;
    disposeCurrent();
    idx = (i + filledKeys.length) % filledKeys.length;
    const key = filledKeys[idx];
    const day = P.getDay(key);
    sub.textContent = `Day ${idx + 1} of ${filledKeys.length} · ${shortDate(key)}`;
    updateBars(0);

    try {
      if (day?.clip) {
        const blob = await S.assetBlob(day.clip.mediaId);
        if (closed || seq !== loadSeq) return;
        const url = URL.createObjectURL(blob);
        current = { kind: 'clip', view: day.clip.view, audio: day.clip.audio !== false, url };
        video.src = url;
        video.currentTime = 0;
        video.muted = muted || !current.audio;
        if (playing) video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
      } else if (day?.photos?.length) {
        const photos = [];
        for (const p of day.photos) {
          const bmp = await M.loadBitmap(await S.assetBlob(p.mediaId));
          if (closed || seq !== loadSeq) { bmp.close(); photos.forEach((x) => x.bitmap.close()); return; }
          photos.push({ bitmap: bmp, view: p.view, motion: p.motion || 'in' });
        }
        current = { kind: 'photos', photos };
      } else {
        current = { kind: 'missing' };
      }
    } catch {
      if (closed || seq !== loadSeq) return;
      current = { kind: 'missing' };
    }
    startTime = performance.now();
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
    playing = !playing;
    playBtn.replaceChildren(icon(playing ? 'pause' : 'play', 18));
    if (current?.kind === 'clip') {
      if (playing) video.play().catch(() => {});
      else video.pause();
    }
    if (playing) startTime = performance.now();
  }

  function jump(next) {
    loadIndex(next);
  }

  function tick(now) {
    if (closed) return;
    raf = requestAnimationFrame(tick);
    const key = filledKeys[idx];
    const elapsed = playing ? (now - startTime) / 1000 : 0;

    drawEmpty(ctx, PW, PH);
    if (current?.kind === 'clip') {
      if (video.readyState >= 2) {
        drawSource(ctx, video, video.videoWidth, video.videoHeight, PW, PH, current.view);
      }
      const prog = playing ? Math.min(1, video.readyState >= 2 ? video.currentTime : elapsed) : 0;
      updateBars(prog);
      if (playing && (elapsed >= 1.05 || (video.readyState >= 2 && (video.ended || video.currentTime >= 0.98)))) {
        loadIndex(idx + 1);
        return;
      }
    } else if (current?.kind === 'photos' && current.photos.length) {
      const t = Math.min(0.999, Math.max(0, elapsed));
      const { index, progress } = photoAt(current.photos, t);
      const p = current.photos[index];
      const z = kenBurnsZoom(p.view, p.motion, project.settings.kenBurns, progress, current.photos.length);
      drawSource(ctx, p.bitmap, p.bitmap.width, p.bitmap.height, PW, PH, { ...p.view, zoom: z });
      updateBars(t);
      if (playing && elapsed >= 1.0) {
        loadIndex(idx + 1);
        return;
      }
    } else if (current?.kind === 'missing') {
      ctx.fillStyle = '#27241e';
      ctx.fillRect(0, 0, PW, PH);
      ctx.fillStyle = '#bfb8ab';
      ctx.font = '24px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('Clip stored on another device', PW / 2, PH / 2);
      if (playing && elapsed >= 1.0) {
        loadIndex(idx + 1);
        return;
      }
    }
    drawOverlay(ctx, project.overlay, key, project.settings.startDate, PW, PH);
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
    disposeCurrent();
    video.remove();
    modal.remove();
  }

  loadIndex(0);
  raf = requestAnimationFrame(tick);
}
