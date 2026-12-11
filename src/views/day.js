// Day editor: choose a video (and the second to use) or 1-4 photos for a
// day, frame them in 9:16, and preview with the date overlay.
import * as P from '../project.js';
import * as M from '../media.js';
import * as S from '../sync.js';
import * as G from '../google.js';
import { appState } from '../state.js';
import { h, fill, toast, errorToast, progressDialog, objectUrl, confirmDialog, toggleSwitch, watchPicker } from '../ui.js';
import { icon } from '../icons.js';
import { addDays, diffDays, fromKey, monthName, todayKey } from '../dates.js';
import { DEFAULT_VIEW, viewRect, clampView, drawSource, drawOverlay, drawEmpty, ensureFont, kenBurnsZoom, photoAt } from '../compose.js';
import { createScrubber } from '../scrubber.js';
import { buildLoop, startLoopAudio, loopClock } from '../loopcache.js';
import * as J from '../jobs.js';
import { momentsFor, getMoments, momentCount, loadStrip } from '../moments.js';
import { thumbTile, importWithProgress, dayLabel, usedSourceIds, clearUnusedForDay, watchScanBadges } from './inbox.js';
import { logError } from '../errors.js';

const PW = 540, PH = 960; // preview canvas size (half of 1080x1920)
const MAX_PHOTOS = 4;

function shortDay(key) {
  const d = fromKey(key);
  return `${d.getDate()} ${monthName(d.getMonth(), true)}`;
}

async function bitmapToThumbUrl(bmp) {
  const c = new OffscreenCanvas(90, 144);
  drawSource(c.getContext('2d'), bmp, bmp.width, bmp.height, 90, 144, DEFAULT_VIEW);
  const blob = await M.canvasToBlob(c, 0.72);
  return objectUrl(blob);
}

export async function dayView(key, params) {
  if (key === 'today' || !/^\d{4}-\d\d-\d\d$/.test(key || '')) key = todayKey();
  appState.lastEditedDay = key;

  // Still being saved in the background? Wait for it, then open as normal.
  if (J.isPending(key)) {
    const onJob = (e) => {
      if (e.detail.key === key && e.detail.state !== 'queued') window.dispatchEvent(new HashChangeEvent('hashchange'));
    };
    window.addEventListener('vd-jobs', onJob);
    return {
      el: h('div', { class: 'card center', style: { margin: '24px 16px' } },
        h('span', { class: 'job-spinner big', 'aria-hidden': 'true' }),
        h('h3', {}, `Saving ${dayLabel(key)}…`),
        h('p', { class: 'muted small' }, 'This day opens by itself as soon as it\'s saved.'),
        h('a', { class: 'btn sand', href: '#/' }, 'Back to calendar')),
      cleanup: () => window.removeEventListener('vd-jobs', onJob),
    };
  }

  const project = P.get();
  const { startDate, length } = project.settings;
  const dayNum = diffDays(startDate, key) + 1;
  const inRange = dayNum >= 1 && dayNum <= length;
  const existing = P.getDay(key);
  await ensureFont(project.overlay);

  // ---------- editor state ----------
  const st = {
    mode: 'none', // 'video' | 'photos' | 'none'
    videoBlob: null, sourceId: null, isCut: false, start: 0, duration: 0,
    moments: null, momentsScan: null, userMoved: false,
    view: { ...DEFAULT_VIEW }, audio: true,
    // photos: [{ sourceId, mediaId, bitmap, thumbUrl, view, motion }]
    photos: [], active: 0,
    playing: false, playStart: 0,
    draggingCanvas: false,
    showFine: false,
    dirty: false,
  };

  // ---------- sage hero band ----------
  const prev = addDays(key, -1), next = addDays(key, 1);
  const unsavedBadge = h('span', { class: 'hero-unsaved', hidden: true }, 'Unsaved');
  const setDirty = (v) => {
    st.dirty = !!v;
    unsavedBadge.hidden = !st.dirty;
  };

  appState.setHero(
    h('div', { class: 'hero-row' },
      h('div', { class: 'hero-day-meta' },
        h('h2', { class: 'hero-title' }, dayLabel(key)),
        h('p', { class: 'hero-sub row' },
          h('span', {}, inRange ? `Day ${dayNum} of ${length}` : 'Outside diary dates'),
          unsavedBadge,
        ),
      ),
      h('div', { class: 'row' },
        h('a', { class: 'hero-ico-btn', href: `#/day/${prev}`, title: 'Previous day', 'aria-label': 'Previous day' }, icon('chevLeft', 18)),
        h('a', { class: 'hero-ico-btn', href: `#/day/${next}`, title: 'Next day', 'aria-label': 'Next day' }, icon('chevRight', 18)),
      ),
    ),
  );

  // ---------- DOM elements ----------
  const canvas = h('canvas', { width: PW, height: PH, class: 'preview-canvas' });
  const ctx = canvas.getContext('2d');
  const playOverlay = h('div', { class: 'preview-play-overlay', 'aria-hidden': 'true' },
    h('span', { class: 'preview-play-circle' }, icon('play', 20)),
  );
  const loopFill = h('div', { class: 'preview-loop-fill' });
  const previewFrame = h('div', { class: 'preview-frame' },
    canvas,
    playOverlay,
    h('div', { class: 'preview-loop-bar' }, loopFill),
  );
  const previewWrap = h('div', { class: 'preview-wrap' }, previewFrame);

  const video = h('video', { playsInline: true, muted: true, preload: 'auto', class: 'hidden-video' });
  video.setAttribute('playsinline', '');
  const controls = h('div', { class: 'controls' });
  const emptyPrompt = h('div');
  const editorWrap = h('section', { class: 'editor' }, previewWrap, controls);
  const candidates = h('section', { class: 'cand-section' });

  // Hidden file input for quick "+ Add" from empty state or candidates
  const fileInput = h('input', {
    type: 'file', accept: 'video/*,image/*', multiple: true, hidden: true,
    onchange: async () => {
      const files = [...fileInput.files];
      fileInput.value = '';
      if (files.length) {
        const added = await importWithProgress(files);
        if (!el.isConnected) return; // left the editor while importing
        await renderCandidates();
        if (st.mode === 'none' && added.length === 1) await pickInboxItem(added[0]);
      }
    },
  });
  watchPicker(fileInput);

  // ---------- drawing ----------
  function srcDims() {
    if (st.mode === 'video') return [video.videoWidth || 1, video.videoHeight || 1];
    const p = st.photos[st.active];
    return p ? [p.bitmap.width, p.bitmap.height] : [1, 1];
  }
  function currentView() {
    return st.mode === 'video' ? st.view : st.photos[st.active]?.view;
  }
  function setView(v) {
    const [w, hh] = srcDims();
    const c = clampView(w, hh, PW, PH, v);
    if (st.mode === 'video') st.view = c;
    else if (st.photos[st.active]) st.photos[st.active].view = c;
    setDirty(true);
    syncZoomSlider();
  }

  let raf = 0;
  let lastRetry = 0;
  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (st.mode === 'none') return;
    let loopProg = 0;
    if (st.mode === 'video' && st.playing && loopPlayer && loop) {
      // Seamless loop from memory: no seeking, no black frames.
      const t = loopPlayer.position();
      const bmp = loop.frameAt(t);
      if (!bmp) return;
      drawEmpty(ctx, PW, PH);
      drawSource(ctx, bmp, bmp.width, bmp.height, PW, PH, st.view);
      loopProg = t / loop.len;
      scrubber?.setPlayhead(st.start + t);
    } else if (st.mode === 'video') {
      const ready = video.readyState >= 2;
      if (ready && st.playing && (video.currentTime >= st.start + 1 || video.ended)) video.currentTime = st.start;
      // Keep trying: if the browser paused the video (end of file, interrupted play()), start it again.
      if (ready && st.playing && video.paused && !video.seeking && now - lastRetry > 300) {
        lastRetry = now;
        video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
      }
      if (ready && st.playing) loopProg = Math.max(0, Math.min(1, video.currentTime - st.start));
      scrubber?.setPlayhead(st.playing ? video.currentTime : null);
      const quick = (seeking || scrubber?.dragging) && scrubber?.frameAt(st.start);
      if (quick && (!ready || Math.abs(video.currentTime - st.start) > 0.04)) {
        drawEmpty(ctx, PW, PH);
        drawSource(ctx, quick, quick.width, quick.height, PW, PH, st.view);
      } else if (ready && !video.seeking) {
        drawEmpty(ctx, PW, PH);
        drawSource(ctx, video, video.videoWidth, video.videoHeight, PW, PH, st.view);
      } else {
        return; // keep the last picture on screen rather than flashing black
      }
    } else if (st.mode === 'photos' && st.photos.length) {
      drawEmpty(ctx, PW, PH);
      if (st.playing) {
        const t = ((now - st.playStart) / 1000) % 1;
        loopProg = t;
        const { index, progress } = photoAt(st.photos, t);
        const p = st.photos[index];
        const z = kenBurnsZoom(p.view, p.motion, project.settings.kenBurns, progress, st.photos.length);
        drawSource(ctx, p.bitmap, p.bitmap.width, p.bitmap.height, PW, PH, { ...p.view, zoom: z });
      } else {
        const p = st.photos[st.active];
        drawSource(ctx, p.bitmap, p.bitmap.width, p.bitmap.height, PW, PH, p.view);
      }
    }

    // Subtle rule-of-thirds guides while panning/pinching
    if (st.draggingCanvas) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.42)';
      ctx.lineWidth = 1.5;
      for (const f of [1 / 3, 2 / 3]) {
        ctx.beginPath(); ctx.moveTo(PW * f, 0); ctx.lineTo(PW * f, PH); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, PH * f); ctx.lineTo(PW, PH * f); ctx.stroke();
      }
      ctx.restore();
    }

    drawOverlay(ctx, project.overlay, key, startDate, PW, PH);
    loopFill.style.width = st.playing ? `${loopProg * 100}%` : '0%';
  }
  raf = requestAnimationFrame(frame);

  // ---------- tap-to-play + pan & pinch on the preview ----------
  const pointers = new Map();
  let pinch = null;
  let tapOrigin = null;
  let didMove = false;

  canvas.addEventListener('pointerdown', (e) => {
    if (st.mode === 'none') return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      tapOrigin = { x: e.clientX, y: e.clientY };
      didMove = false;
    } else if (pointers.size === 2) {
      didMove = true;
      st.draggingCanvas = true;
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: currentView().zoom };
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const prevPt = pointers.get(e.pointerId);
    if (!prevPt) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const v = currentView();
    if (!v) return;
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      setView({ ...v, zoom: Math.min(4, Math.max(1, pinch.zoom * (d / pinch.d))) });
    } else if (pointers.size === 1) {
      if (!didMove && tapOrigin && Math.hypot(e.clientX - tapOrigin.x, e.clientY - tapOrigin.y) > 6) {
        didMove = true;
        st.draggingCanvas = true;
      }
      if (!didMove) return;
      const [w, hh] = srcDims();
      const r = viewRect(w, hh, PW, PH, v);
      const k = PW / canvas.getBoundingClientRect().width / r.scale;
      setView({ ...v, cx: (r.cx - (e.clientX - prevPt.x) * k) / w, cy: (r.cy - (e.clientY - prevPt.y) * k) / hh });
    }
  });
  const onPointerEnd = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) {
      st.draggingCanvas = false;
      if (tapOrigin && !didMove) togglePlay();
      tapOrigin = null;
    }
  };
  canvas.addEventListener('pointerup', onPointerEnd);
  canvas.addEventListener('pointercancel', onPointerEnd);
  canvas.addEventListener('wheel', (e) => {
    const v = currentView();
    if (!v) return;
    e.preventDefault();
    setView({ ...v, zoom: Math.min(4, Math.max(1, v.zoom * (e.deltaY < 0 ? 1.05 : 0.95))) });
  }, { passive: false });

  const zoomVal = h('strong', {}, '1.00×');
  const zoomSlider = h('input', {
    type: 'range', min: 1, max: 4, step: 0.01, value: 1, class: 'slider',
    oninput: () => { const v = currentView(); if (v) setView({ ...v, zoom: Number(zoomSlider.value) }); },
  });
  function syncZoomSlider() {
    const v = currentView();
    if (v) {
      zoomSlider.value = v.zoom;
      zoomVal.textContent = `${v.zoom.toFixed(2)}×`;
    }
  }

  // ---------- seeking ----------
  let scrubber = null;
  let seeking = false;
  let pendingSeek = null;
  function requestSeek(t) {
    pendingSeek = t;
    if (!seeking) nextSeek();
  }
  function nextSeek() {
    if (pendingSeek == null) { seeking = false; return; }
    seeking = true;
    video.currentTime = pendingSeek;
    pendingSeek = null;
  }
  video.addEventListener('seeked', nextSeek);

  const startLabel = h('span', { class: 'scrub-readout' });
  // ---------- best moments ----------
  // Up to 3 suggested seconds (fewer for short videos), with smiles and laughs
  // weighted highest. Scanned in the background on import, so usually ready
  // the moment the day opens.
  const momentsEl = h('div', { class: 'moments' });
  const fmtT = (t) => {
    const tenths = Math.max(0, Math.round(t * 10));
    if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
    return `${Math.floor(tenths / 600)}m ${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}s`;
  };
  function renderMoments() {
    if (st.mode !== 'video' || st.isCut) return momentsEl.replaceChildren();
    if (st.moments?.length) {
      fill(momentsEl,
        h('span', { class: 'moments-label' }, icon('sparkle', 13), st.moments.length > 1 ? 'Best moments' : 'Best second'),
        ...st.moments.map((m, i) => h('button', {
          class: 'chip-sage moment-chip' + (Math.abs(st.start - m.t) < 0.05 ? ' active' : ''),
          onclick: () => {
            seekTo(m.t);
            if (!st.playing) startPlay();
          },
        }, st.moments.length > 1 && h('b', {}, String(i + 1)), h('span', {}, fmtT(m.t)),
        m.smile && h('span', { title: 'Smiling', 'aria-label': 'smiling' }, '😊'),
        m.laugh && h('span', { title: 'Laughing', 'aria-label': 'laughing' }, '😂'))),
      );
    } else if (st.momentsScan) {
      const { p, started, stage } = st.momentsScan;
      const elapsed = (performance.now() - started) / 1000;
      const left = p > 0.08 && elapsed > 1 ? Math.max(1, Math.round((elapsed * (1 - p)) / p)) : null;
      const n = momentCount(st.duration);
      fill(momentsEl,
        h('span', { class: 'moments-scan' },
          h('span', { class: 'job-spinner' }),
          stage === 'models'
            ? h('span', {}, 'Getting smile & laugh detection ready (first time only)…')
            : h('span', {}, `Looking for ${n > 1 ? `the ${n} best moments` : 'the best second'}… ${Math.round(p * 100)}%`),
          stage !== 'models' && left != null && h('span', { class: 'muted' }, ` · about ${left}s left`),
        ),
      );
    } else {
      momentsEl.replaceChildren();
    }
  }
  function showMoments(m, blob, autoPick) {
    if (st.videoBlob !== blob || !m) return;
    st.moments = m.moments;
    st.momentsAudio = m.audio || null;
    st.momentsScan = null;
    if (m.audio) scrubber?.setAudioLevels(m.audio);
    scrubber?.setMoments(m.moments.map((x) => x.t));
    if (autoPick && !st.userMoved && m.moments[0]) {
      setStartSilently(m.moments[0].t);
      hint.textContent = m.moments.length > 1
        ? '✨ Best moment picked. Tap the numbers to try the others, or drag to adjust.'
        : '✨ Best second picked. Drag to adjust.';
    }
    renderMoments();
  }
  async function loadMoments(blob, sourceId, autoPick) {
    st.moments = null;
    st.momentsScan = null;
    const saved = sourceId && (await getMoments(sourceId));
    if (saved) return showMoments(saved, blob, autoPick);
    // Scan now (or join the background scan); a video that isn't in the inbox isn't saved.
    st.momentsScan = { p: 0, started: performance.now() };
    renderMoments();
    momentsFor({ id: sourceId || `tmp-${Date.now()}`, blob, duration: st.duration }, {
      save: !!sourceId,
      onProgress: (p, started, stage) => {
        if (st.videoBlob !== blob || st.moments) return;
        st.momentsScan = { p, started, stage };
        renderMoments();
      },
    }).then((m) => showMoments(m, blob, autoPick))
      .catch((err) => { console.warn('Best moments failed', err); st.momentsScan = null; renderMoments(); });
  }
  const hint = h('p', { class: 'muted small' }, 'Drag the sage window to choose your second.');

  function updateStartLabel() {
    if (st.moments) renderMoments();
    const end = Math.min(st.duration, st.start + 1);
    startLabel.replaceChildren(
      h('strong', {}, `${st.start.toFixed(2)}s – ${end.toFixed(2)}s`),
      h('span', { class: 'muted small' }, ` / ${st.duration.toFixed(1)}s`),
    );
  }

  // ---------- playback ----------
  function syncPlayVisual() {
    playOverlay.classList.toggle('hidden-play', st.playing);
  }
  // ---------- the chosen second, decoded into memory ----------
  let loop = null;
  let loopPlayer = null;
  let loopToken = 0;
  let loopTimer = 0;
  function dropLoop() {
    loopToken++;
    clearTimeout(loopTimer);
    loopPlayer?.stop();
    loopPlayer = null;
    loop?.dispose();
    loop = null;
  }
  function loopMatches() {
    return loop && loop.blob === st.videoBlob && Math.abs(loop.start - st.start) < 1e-3;
  }
  function ensureLoop() {
    if (st.mode !== 'video' || !st.videoBlob || loopMatches()) return;
    dropLoop();
    const token = loopToken;
    // short wait so quick taps on the fine-tune buttons don't each decode a loop
    clearTimeout(loopTimer);
    loopTimer = setTimeout(() => buildLoopNow(token), 250);
  }
  function buildLoopNow(token) {
    if (token !== loopToken) return;
    const blob = st.videoBlob, start = st.start;
    buildLoop(blob, start, { len: Math.max(0.1, Math.min(1, st.duration - start)), isCancelled: () => token !== loopToken })
      .then((l) => {
        if (token !== loopToken) return l.dispose();
        loop = l;
        if (st.playing && st.mode === 'video') playFromLoop();
      })
      .catch((err) => { if (err.message !== 'cancelled') console.warn('Loop cache failed', err); });
  }
  function playFromLoop() {
    video.pause();
    loopPlayer?.stop();
    loopPlayer = startLoopAudio(loop, !st.audio);
  }

  function stopPlay() {
    st.playing = false;
    video.pause();
    loopPlayer?.stop();
    loopPlayer = null;
    syncPlayVisual();
  }
  function startPlay() {
    if (st.mode === 'none') return;
    st.playing = true;
    st.playStart = performance.now();
    if (st.mode === 'video') {
      // Unlock Web Audio synchronously inside the tap/drag-release gesture so
      // sound still plays when buildLoop resolves asynchronously on mobile.
      if (st.audio) loopClock();
      if (loopMatches()) {
        playFromLoop();
      } else {
        // Play the video itself while the seamless loop is being prepared.
        ensureLoop();
        video.currentTime = st.start;
        video.muted = !st.audio;
        video.play().catch(() => { video.muted = true; video.play().catch(() => {}); });
      }
    }
    syncPlayVisual();
  }
  function togglePlay() {
    if (st.playing) stopPlay();
    else startPlay();
  }

  // ---------- loading sources ----------
  async function loadVideo(blob, { sourceId = null, isCut = false, start = 0, view = DEFAULT_VIEW, audio = true, suggest = false } = {}) {
    stopPlay();
    dropLoop();
    scrubber?.dispose();
    scrubber = null;
    st.mode = 'video';
    st.photos = [];
    Object.assign(st, { videoBlob: blob, sourceId, isCut, start, view: { ...view }, audio });
    video.src = objectUrl(blob);
    await new Promise((res, rej) => {
      video.onloadeddata = res;
      video.onerror = () => rej(new Error("This video can't be played in the browser."));
    });
    st.duration = video.duration;
    st.userMoved = false;
    hint.textContent = 'Drag the sage window to choose your second.';
    video.currentTime = start;
    st.moments = null;
    st.momentsScan = null;
    if (!isCut) {
      await loadMoments(blob, sourceId, suggest);
      const cached = sourceId ? await loadStrip(sourceId) : null;
      if (st.videoBlob !== blob) { for (const f of cached?.frames || []) f.bmp.close(); return; }
      scrubber = createScrubber({
        blob, duration: st.duration, start: st.start, cached,
        onScrub: (t) => {
          st.userMoved = true;
          st.start = t;
          setDirty(true);
          if (st.playing) stopPlay();
          updateStartLabel();
          requestSeek(t);
        },
        onCommit: (t) => {
          requestSeek(t);
          // Auto-preview the chosen second on release so the user feels the motion.
          startPlay();
        },
      });
      if (st.moments) {
        scrubber.setMoments(st.moments.map((x) => x.t));
        if (st.momentsAudio) scrubber.setAudioLevels(st.momentsAudio);
      }
    }
    renderControls();
  }

  async function addPhoto(bitmap, extra) {
    if (st.mode !== 'photos') {
      stopPlay();
      st.mode = 'photos';
      st.photos = [];
      scrubber?.dispose();
      scrubber = null;
      video.removeAttribute('src');
    }
    if (st.photos.length >= MAX_PHOTOS) return toast(`Up to ${MAX_PHOTOS} photos per day.`);
    const thumbUrl = await bitmapToThumbUrl(bitmap);
    st.photos.push({ bitmap, thumbUrl, view: { ...DEFAULT_VIEW }, motion: 'in', ...extra });
    st.active = st.photos.length - 1;
    setDirty(true);
    renderControls();
  }

  async function pickInboxItem(item) {
    try {
      if (item.kind === 'video') {
        await loadVideo(item.blob, { sourceId: item.id, suggest: true });
        setDirty(true);
      } else {
        const idx = st.photos.findIndex((p) => p.sourceId === item.id);
        if (st.mode === 'photos' && idx >= 0) {
          st.photos.splice(idx, 1);
          st.active = Math.max(0, Math.min(st.active, st.photos.length - 1));
          if (!st.photos.length) st.mode = 'none';
          setDirty(true);
          renderControls();
        } else {
          await addPhoto(await M.loadBitmap(item.blob), { sourceId: item.id });
        }
      }
      renderCandidates();
    } catch (err) {
      errorToast(err);
    }
  }

  function setStartSilently(t) {
    st.start = Math.max(0, Math.min(Math.max(0, st.duration - 1), t));
    scrubber?.setStart(st.start);
    updateStartLabel();
    requestSeek(st.start);
  }

  function seekTo(t) {
    st.userMoved = true;
    st.start = Math.max(0, Math.min(Math.max(0, st.duration - 1), t));
    setDirty(true);
    scrubber?.setStart(st.start);
    updateStartLabel();
    // Keep looping: restart playback from the new position instead of stopping.
    if (st.playing) {
      loopPlayer?.stop();
      loopPlayer = null;
      startPlay();
    } else {
      requestSeek(st.start);
    }
  }

  // Track next waiting day so the primary Save button is explicit about where it jumps
  let nextWaitingKey = null;
  async function refreshNextWaiting() {
    nextWaitingKey = await nextDayToFill(key);
    if (nextWaitingKey === key) nextWaitingKey = null;
  }

  let missingIssue = null; // { code, message } when existing saved media could not be loaded

  function renderControls() {
    const isEmpty = st.mode === 'none';
    editorWrap.hidden = isEmpty;
    if (isEmpty) {
      if (missingIssue) {
        const isDriveMissing = missingIssue.code === 'DRIVE_MISSING';
        const isOtherDevice = missingIssue.code === 'UNSYNCED_DEVICE';
        const title = isDriveMissing
          ? 'Saved clip missing from Google Drive'
          : isOtherDevice
            ? 'Clip stored on another device'
            : 'Saved clip is in Google Drive';
        const body = isDriveMissing
          ? 'This day\'s saved 1-second clip file is no longer in Google Drive. Pick or add a replacement photo or video below and tap Save — or clear this day so it marks as empty.'
          : isOtherDevice
            ? 'That device hasn\'t backed this day\'s clip up to Google Drive yet. Sync on that device first, or pick a replacement below.'
            : 'Sign in to Google Drive to download this day\'s saved clip onto your device, or pick a replacement below.';
        fill(emptyPrompt,
          h('section', { class: 'card empty-card' },
            h('div', { class: 'empty-ico' }, icon('alert', 22)),
            h('h3', {}, title),
            h('p', { class: 'muted small' }, body),
            h('div', { class: 'row center wrap' },
              !isDriveMissing && !isOtherDevice && h('button', {
                class: 'btn primary',
                onclick: async () => {
                  try {
                    await G.signIn();
                    reload(location.hash);
                  } catch (err) {
                    errorToast(err, { source: 'Day Editor' });
                  }
                },
              }, icon('sync', 15), h('span', {}, 'Download from Drive')),
              h('button', {
                class: isDriveMissing || isOtherDevice ? 'btn primary' : 'btn',
                onclick: () => fileInput.click(),
              }, icon('plus', 16), h('span', {}, 'Add replacement')),
              h('button', { class: 'btn', onclick: () => openOtherDaysModal() }, 'Other days'),
            ),
            existing && h('div', { class: 'row center', style: { marginTop: '8px' } },
              h('button', { class: 'btn danger small', onclick: clearCurrentDay },
                isDriveMissing ? 'Clear broken day' : 'Clear saved day'),
            ),
          ),
        );
        return;
      }

      fill(emptyPrompt,
        h('section', { class: 'card empty-card' },
          h('div', { class: 'empty-ico' }, icon('film', 22)),
          h('h3', {}, 'Choose this day\'s second'),
          h('p', { class: 'muted small' }, 'Tap a waiting clip below, or add photos & videos from your device.'),
          h('div', { class: 'row center wrap' },
            h('button', { class: 'btn primary', onclick: () => fileInput.click() }, icon('plus', 16), h('span', {}, 'Add media')),
            h('button', { class: 'btn', onclick: () => openOtherDaysModal() }, 'Other days'),
          ),
          existing && h('div', { class: 'row center', style: { marginTop: '8px' } },
            h('button', { class: 'btn danger small', onclick: clearCurrentDay }, 'Clear saved day'),
          ),
        ),
      );
      return;
    }
    missingIssue = null;
    emptyPrompt.replaceChildren();
    syncPlayVisual();
    syncZoomSlider();

    // Touchscreens pinch or drag the preview directly; show the slider whenever a fine pointer exists (or pointer isn't coarse).
    const coarse = matchMedia('(pointer: coarse)').matches;
    const fine = !coarse || matchMedia('(any-pointer: fine)').matches;
    const zoomBlock = h('div', { class: 'zoom-block' },
      h('div', { class: 'row between wrap' },
        h('span', { class: 'small muted' }, 'Zoom ', zoomVal, coarse ? ' · pinch or drag picture' : ''),
        h('button', {
          class: 'link-btn',
          onclick: () => {
            setView({ ...DEFAULT_VIEW });
            toast('Framing reset');
          },
        }, icon('reset', 13), h('span', {}, coarse ? 'Reset framing' : 'Reset')),
      ),
      fine && zoomSlider,
    );

    if (st.mode === 'video') {
      updateStartLabel();
      const stepBtn = (d, lbl) => h('button', {
        class: 'btn small sand',
        disabled: st.isCut,
        onclick: () => {
          seekTo(st.start + d);
          if (!st.playing) startPlay(); // fine-tuning always previews the new second
        },
      }, lbl);

      const scrubCard = st.isCut
        ? h('div', { class: 'card row between wrap' },
          h('div', {},
            h('strong', { class: 'small' }, 'Saved 1-second clip'),
            h('p', { class: 'muted small', style: { margin: '2px 0 0' } },
              st.sourceId ? 'Adjust framing/sound, or re-trim from the original.' : 'Original not on this device — framing & sound editable.'),
          ),
          st.sourceId && h('button', { class: 'btn small', onclick: reopenOriginal }, icon('scissors', 14), h('span', {}, 'Re-trim original')),
        )
        : h('div', { class: 'card stack-sm' },
          startLabel,
          momentsEl,
          scrubber?.el,
          hint,
          h('div', { class: 'row between' },
            h('div', { class: 'row' }, stepBtn(-0.1, '−0.1s'), stepBtn(0.1, '+0.1s')),
            h('button', {
              class: 'link-btn muted',
              onclick: () => { st.showFine = !st.showFine; renderControls(); },
            }, icon('sliders', 13), h('span', {}, st.showFine ? 'Hide fine tune' : 'Fine tune')),
          ),
          st.showFine && h('div', { class: 'fine-row' },
            stepBtn(-1, '−1s'),
            stepBtn(-1 / 30, '−1 frame'),
            stepBtn(1 / 30, '+1 frame'),
            stepBtn(1, '+1s'),
          ),
        );

      const audioSwitch = toggleSwitch({
        checked: st.audio,
        ariaLabel: 'Keep original sound',
        onchange: (on) => {
          st.audio = on;
          video.muted = !st.audio;
          loopPlayer?.setMuted(!st.audio);
          setDirty(true);
        },
      });

      const optionsCard = h('div', { class: 'card stack-sm' },
        h('div', { class: 'row between' },
          h('div', { class: 'row' },
            h('span', { style: { color: 'var(--sage-deep)' } }, icon(st.audio ? 'volOn' : 'volOff', 16)),
            h('span', { class: 'small', style: { fontWeight: '600' } }, 'Keep original sound'),
          ),
          audioSwitch,
        ),
        h('hr', { class: 'hairline' }),
        zoomBlock,
      );

      fill(controls, scrubCard, saveRow(), optionsCard, clearRow());
    } else if (st.mode === 'photos') {
      const p = st.photos[st.active];
      const photoCard = h('div', { class: 'card stack-sm' },
        h('div', { class: 'row between' },
          h('strong', { class: 'small' }, `${st.photos.length} photo${st.photos.length === 1 ? '' : 's'} · ${(1 / st.photos.length).toFixed(2)}s each`),
          h('span', { class: 'muted small' }, `Up to ${MAX_PHOTOS}`),
        ),
        h('div', { class: 'photo-thumbs' },
          st.photos.map((ph, i) => h('div', { class: 'pthumb-wrap' },
            h('button', {
              class: `pthumb${i === st.active ? ' active' : ''}`,
              onclick: () => { st.active = i; stopPlay(); renderControls(); },
              title: `Photo ${i + 1}`,
            },
            ph.thumbUrl ? h('img', { src: ph.thumbUrl, alt: '' }) : h('span', {}, String(i + 1)),
            h('span', { class: 'pthumb-num' }, String(i + 1))),
            h('button', {
              class: 'pthumb-del',
              'aria-label': `Remove photo ${i + 1}`,
              onclick: () => {
                st.photos.splice(i, 1);
                st.active = Math.max(0, Math.min(st.active, st.photos.length - 1));
                if (!st.photos.length) st.mode = 'none';
                setDirty(true);
                renderControls();
                renderCandidates();
              },
            }, icon('close', 11)),
          )),
          st.photos.length < MAX_PHOTOS && h('button', {
            class: 'pthumb-add',
            onclick: () => candidates.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
          }, icon('plus', 16), h('span', {}, 'Add')),
        ),
        h('div', { class: 'row between wrap', style: { paddingTop: '6px', borderTop: '1px solid var(--border)' } },
          h('div', { class: 'row' },
            h('button', {
              class: 'btn small sand',
              disabled: st.active === 0,
              onclick: () => {
                const i = st.active;
                [st.photos[i - 1], st.photos[i]] = [st.photos[i], st.photos[i - 1]];
                st.active = i - 1;
                setDirty(true);
                renderControls();
              },
            }, '◀ Left'),
            h('button', {
              class: 'btn small sand',
              disabled: st.active >= st.photos.length - 1,
              onclick: () => {
                const i = st.active;
                [st.photos[i + 1], st.photos[i]] = [st.photos[i], st.photos[i + 1]];
                st.active = i + 1;
                setDirty(true);
                renderControls();
              },
            }, 'Right ▶'),
          ),
          h('select', {
            class: 'select-compact',
            value: p.motion,
            'aria-label': 'Photo zoom motion',
            onchange: (e) => { p.motion = e.target.value; setDirty(true); },
          },
          h('option', { value: 'in' }, 'Slow zoom in'),
          h('option', { value: 'out' }, 'Slow zoom out'),
          h('option', { value: 'none' }, 'Still')),
        ),
      );

      const optionsCard = h('div', { class: 'card stack-sm' }, zoomBlock);
      fill(controls, photoCard, saveRow(), optionsCard, clearRow());
    }
  }

  async function clearCurrentDay() {
    if (!(await confirmDialog('Clear this day from your diary? Original media in the inbox is kept.', 'Clear day', { danger: true, title: 'Clear day' }))) return;
    const oldIds = mediaIdsOf(existing);
    await P.clearDay(key);
    await removeUnused(oldIds);
    setDirty(false);
    toast('Day cleared');
    location.hash = '#/';
  }

  function saveRow() {
    const nextLbl = nextWaitingKey
      ? `Save & next (${shortDay(nextWaitingKey)})`
      : 'Save & finish';
    return h('div', { class: 'save-row' },
      h('div', { class: 'row' },
        h('button', {
          class: 'btn primary flex-1',
          onclick: () => save({ next: true }),
        }, h('span', {}, nextLbl), nextWaitingKey ? icon('chevRight', 16) : null),
        h('button', { class: 'btn sand', onclick: () => save() }, 'Save'),
      ),
    );
  }
  function clearRow() {
    return existing && h('div', { class: 'row center' },
      h('button', { class: 'link-btn danger-text', onclick: clearCurrentDay }, icon('trash', 13), h('span', {}, 'Clear this day')),
    );
  }

  async function reopenOriginal() {
    const item = await M.getInbox(st.sourceId);
    if (!item) return toast("The original isn't in the inbox any more.");
    await loadVideo(item.blob, { sourceId: item.id, start: existing.clip.start || 0, view: st.view, audio: st.audio });
  }

  // ---------- saving ----------
  async function thumbFrom(source, w, hh, view) {
    return M.makeDayThumb((c, tw, th) => drawSource(c, source, w, hh, tw, th, view));
  }

  // Saving: the quick parts happen now; cutting the clip / preparing photos
  // runs in the background (see jobs.js) so you can carry on straight away.
  async function save({ next = false, navigate = true } = {}) {
    stopPlay();
    try {
      const outW = project.settings.width, outH = project.settings.height;
      const oldIds = mediaIdsOf(existing);
      const label = shortDay(key);
      let thumb, run;

      if (st.mode === 'video') {
        const videoNotAtStart = seeking || video.seeking || video.readyState < 2 || (!st.isCut && Math.abs(video.currentTime - st.start) > 0.08);
        const cachedBmp = videoNotAtStart
          ? ((loopMatches() && loop.frameAt(0)) || scrubber?.frameAt(st.start) || null)
          : null;
        thumb = cachedBmp
          ? await thumbFrom(cachedBmp, cachedBmp.width, cachedBmp.height, st.view)
          : await thumbFrom(video, video.videoWidth, video.videoHeight, st.view);
        const clip = { view: { ...st.view }, audio: st.audio, sourceId: st.sourceId,
          start: st.isCut ? (existing?.clip?.start ?? 0) : st.start };
        if (st.isCut) {
          // only framing / sound changed: nothing heavy to do
          await P.setDay(key, { kind: 'clip', clip: { ...clip, mediaId: existing.clip.mediaId }, thumb });
        } else {
          const blob = st.videoBlob, start = st.start, wantAudio = st.audio;
          run = async (onProgress) => {
            const cut = await M.cutClip(blob, start, { outW, outH, onProgress });
            const mediaId = M.uid();
            await M.putAssetBlob(mediaId, cut.blob);
            P.addMedia({ id: mediaId, kind: 'clip', name: `${key}_clip_${mediaId}.mp4`, mime: 'video/mp4', width: cut.width, height: cut.height, duration: 1, hasAudio: cut.hasAudio });
            await P.setDay(key, { kind: 'clip', clip: { ...clip, mediaId }, thumb });
            await removeUnused(oldIds);
            if (!cut.hasAudio && wantAudio) toast(`${label}: this clip has no sound that could be kept.`);
          };
        }
      } else if (st.mode === 'photos') {
        const p0 = st.photos[0];
        thumb = await thumbFrom(p0.bitmap, p0.bitmap.width, p0.bitmap.height, p0.view);
        const items = st.photos.map((p) => ({ mediaId: p.mediaId, sourceId: p.sourceId || null, view: { ...p.view }, motion: p.motion }));
        run = async (onProgress) => {
          const photos = [];
          for (let i = 0; i < items.length; i++) {
            const p = items[i];
            let mediaId = p.mediaId;
            if (!mediaId) {
              onProgress(i / items.length);
              const item = await M.getInbox(p.sourceId);
              if (!item) throw new Error('the original photo is no longer in the inbox');
              const prepared = await M.preparePhoto(item.blob);
              mediaId = M.uid();
              await M.putAssetBlob(mediaId, prepared.blob);
              P.addMedia({ id: mediaId, kind: 'photo', name: `${key}_photo_${mediaId}.jpg`, mime: 'image/jpeg', width: prepared.width, height: prepared.height });
            }
            photos.push({ mediaId, view: p.view, motion: p.motion, sourceId: p.sourceId });
          }
          onProgress(1);
          await P.setDay(key, { kind: 'photos', photos, thumb });
          await removeUnused(oldIds);
        };
      } else return false;

      if (run) J.enqueue({ key, label, thumb, run });
      else await removeUnused(oldIds);
      setDirty(false);
      if (!navigate) return true;

      if (next) {
        const target = await nextDayToFill(key);
        if (target) {
          toast(`Next: ${shortDay(target)}`);
          reload(`#/day/${target}`);
        } else {
          toast('All caught up!');
          reload('#/');
        }
      } else {
        reload('#/');
      }
      return true;
    } catch (err) {
      errorToast(err);
      return false;
    }
  }

  // ---------- other days bottom sheet modal ----------
  async function openOtherDaysModal() {
    const items = await M.datedInboxItems();
    const used = usedSourceIds();
    const others = items.filter((i) => i.dayKey !== key);
    let hideUsed = true;
    // 'near': closest days first, alternating after/before (11th, 9th, 12th, 8th…)
    // 'date': oldest to newest. Remembered between visits.
    let sortBy = localStorage.getItem('otherDaysSort') === 'date' ? 'date' : 'near';

    const listHost = h('div', { class: 'sheet-modal-list' });
    const sortHost = h('div');
    const close = () => {
      window.removeEventListener('keydown', onKey);
      modal.remove();
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);

    function renderList() {
      const shown = hideUsed ? others.filter((i) => !used.has(i.id)) : others;
      if (!shown.length) {
        fill(listHost, h('p', { class: 'muted small center', style: { padding: '24px 0' } },
          others.length ? 'All items from other days are already used. Uncheck "Hide used" to browse them.' : 'No media from other days in your inbox yet.'));
        return;
      }
      const groups = new Map();
      for (const it of shown) {
        if (!groups.has(it.dayKey)) groups.set(it.dayKey, []);
        groups.get(it.dayKey).push(it);
      }
      const dist = (k) => diffDays(key, k); // + after this day, - before
      const order = [...groups.keys()].sort(sortBy === 'near'
        ? (a, b) => Math.abs(dist(a)) - Math.abs(dist(b)) || dist(b) - dist(a)
        : (a, b) => (a < b ? -1 : 1));
      const away = (k) => {
        const d = dist(k), n = Math.abs(d);
        return `${n} day${n === 1 ? '' : 's'} ${d > 0 ? 'after' : 'before'}`;
      };
      fill(listHost, ...order.map((k) => [k, groups.get(k)]).map(([k, its]) => h('section', { class: 'group' },
        h('h4', {}, dayLabel(k), sortBy === 'near' && h('span', { class: 'muted small away' }, ` · ${away(k)}`)),
        h('div', { class: 'tiles' }, [...its].sort((x, y) => x.takenAt - y.takenAt).map((it) => thumbTile(it, {
          used: used.has(it.id),
          onclick: async () => {
            close();
            await pickInboxItem(it);
          },
        }))),
      )));
    }

    function renderSort() {
      fill(sortHost, h('div', { class: 'seg-tabs other-sort', role: 'tablist', 'aria-label': 'Sort other days' },
        [['near', 'Nearest'], ['date', 'By date']].map(([id, lbl]) => h('button', {
          role: 'tab',
          'aria-selected': String(sortBy === id),
          class: `seg-tab${sortBy === id ? ' active' : ''}`,
          onclick: () => {
            sortBy = id;
            localStorage.setItem('otherDaysSort', id);
            renderSort();
            renderList();
            listHost.scrollTop = 0;
          },
        }, lbl)),
      ));
    }

    const hideChk = h('input', {
      type: 'checkbox', checked: hideUsed,
      onchange: (e) => { hideUsed = e.target.checked; renderList(); },
    });

    const modal = h('div', {
      class: 'sheet-modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': 'Pick from another day',
      onclick: (e) => { if (e.target === modal) close(); },
    },
    h('div', { class: 'sheet-modal' },
      h('div', { class: 'sheet-handle' }),
      h('div', { class: 'row between' },
        h('h3', {}, `Other days (${others.length})`),
        h('button', { class: 'icon-ghost', 'aria-label': 'Close', onclick: close }, icon('close', 18)),
      ),
      h('div', { class: 'row between wrap other-tools' },
        sortHost,
        h('label', { class: 'check small muted' }, hideChk, 'Hide items already used'),
      ),
      listHost,
    ));

    renderSort();
    renderList();
    document.body.append(modal);
  }

  // ---------- candidates (same day + modal trigger) ----------
  // Unused clips from the day before and the day after, as quick stand-ins
  // for a day with nothing (or nothing good) of its own.
  function nearbySection(items, used, isSel) {
    const near = [addDays(key, -1), addDays(key, 1)]
      .map((k) => ({ k, its: items.filter((i) => i.dayKey === k && (!used.has(i.id) || isSel(i))) }))
      .filter((g) => g.its.length);
    if (!near.length) return [];
    return [
      h('div', { class: 'row between cand-head nearby-head' },
        h('h3', { class: 'section-kicker' }, `Unused from ${near.map((g) => shortDay(g.k)).join(' & ')}`),
      ),
      h('div', { class: 'tiles' },
        near.flatMap((g) => g.its.map((it) => thumbTile(it, {
          selected: isSel(it),
          badgeText: shortDay(g.k),
          onclick: () => pickInboxItem(it),
        }))),
      ),
    ];
  }

  async function renderCandidates() {
    const items = await M.datedInboxItems();
    const used = usedSourceIds();
    const isSel = (it) => (st.mode === 'video' && st.sourceId === it.id && !st.isCut) ||
      (st.mode === 'photos' && st.photos.some((p) => p.sourceId === it.id));
    const sameDay = items.filter((i) => i.dayKey === key).sort((x, y) => x.takenAt - y.takenAt);
    const others = items.filter((i) => i.dayKey !== key);
    // Once the day is saved, offer to clear the uploads it isn't using.
    const spare = P.getDay(key) ? sameDay.filter((i) => !used.has(i.id) && !isSel(i)) : [];

    fill(candidates,
      h('div', { class: 'row between cand-head' },
        h('h3', { class: 'section-kicker' }, `From ${shortDay(key)} (${sameDay.length})`),
        h('button', { class: 'link-btn', onclick: openOtherDaysModal }, `Other days (${others.length}) ›`),
      ),
      h('div', { class: 'tiles' },
        sameDay.map((it) => thumbTile(it, {
          selected: isSel(it),
          used: used.has(it.id),
          onclick: () => pickInboxItem(it),
        })),
        h('button', {
          class: 'tile tile-add',
          onclick: () => fileInput.click(),
          title: 'Add photos or videos',
        }, icon('plus', 18), h('span', {}, 'Add')),
      ),
      ...nearbySection(items, used, isSel),
      spare.length > 0 && h('button', {
        class: 'link-btn muted',
        onclick: async () => {
          const keep = [st.sourceId, ...st.photos.map((p) => p.sourceId)].filter(Boolean);
          if (await clearUnusedForDay(key, { keep })) renderCandidates();
        },
      }, icon('trash', 13), h('span', {}, `Clear ${spare.length} unused from this day`)),
    );
  }

  // ---------- initial state ----------
  // If a saved clip/photo has gone missing (e.g. lost during an older sync), fall
  // back to the original in the inbox or show an in-editor recovery card.
  const missing = (err) => console.warn('Saved media missing', err);
  let repaired = false;
  let repairedFromSameDay = false;
  if (existing?.clip) {
    try {
      const blob = await S.assetBlob(existing.clip.mediaId);
      await loadVideo(blob, { isCut: true, sourceId: existing.clip.sourceId, start: 0, view: existing.clip.view, audio: existing.clip.audio !== false });
    } catch (err) {
      const item = existing.clip.sourceId && await M.getInbox(existing.clip.sourceId);
      if (item) {
        missing(err);
        await loadVideo(item.blob, { sourceId: item.id, start: existing.clip.start || 0, view: existing.clip.view, audio: existing.clip.audio !== false });
        repaired = true;
      } else {
        logError(err, { source: 'Day Editor', context: { day: key, mediaId: existing.clip.mediaId } });
        missingIssue = { code: err?.code || 'ERROR', message: err?.message || String(err) };
      }
    }
  } else if (existing?.photos) {
    st.mode = 'photos';
    let lost = 0;
    let lastErr = null;
    for (const p of existing.photos) {
      try {
        const bitmap = await M.loadBitmap(await S.assetBlob(p.mediaId));
        st.photos.push({ ...p, bitmap, thumbUrl: await bitmapToThumbUrl(bitmap) });
      } catch (err) {
        lastErr = err;
        const item = p.sourceId && await M.getInbox(p.sourceId);
        if (!item) { lost++; missing(err); continue; }
        missing(err);
        const bitmap = await M.loadBitmap(item.blob);
        // no mediaId: saving prepares this photo again from the original
        st.photos.push({ sourceId: p.sourceId, view: p.view, motion: p.motion, bitmap, thumbUrl: await bitmapToThumbUrl(bitmap) });
        repaired = true;
      }
    }
    if (lost) repaired = true;
    if (!st.photos.length) {
      st.mode = 'none';
      repaired = false;
      if (lastErr) {
        logError(lastErr, { source: 'Day Editor', context: { day: key } });
        missingIssue = { code: lastErr?.code || 'ERROR', message: lastErr?.message || String(lastErr) };
      }
    }
  }

  const pick = params.get('pick');
  if (pick) {
    const item = await M.getInbox(pick);
    if (item) {
      let ok = true;
      if (existing && !missingIssue) {
        ok = await confirmDialog(
          `${shortDay(key)} already has a saved moment. Replace it with the selected ${item.kind}?`,
          'Use this instead',
          { title: 'Day already filled' },
        );
      }
      if (ok) await pickInboxItem(item);
    }
  } else if (!existing || missingIssue?.code === 'DRIVE_MISSING') {
    const used = usedSourceIds();
    const waiting = (await M.datedInboxItems()).filter((i) => i.dayKey === key && !used.has(i.id));
    const motionOnly = waiting.filter((i) => i.kind === 'video');
    const only = waiting.length === 1 ? waiting[0]
      : waiting.length === 2 && motionOnly.length === 1 && motionOnly[0].live ? motionOnly[0]
        : null;
    if (only) {
      const wasBroken = !!missingIssue;
      await pickInboxItem(only);
      if (wasBroken) {
        repaired = true;
        repairedFromSameDay = true;
      }
    }
  }

  if (repaired) {
    setDirty(true);
    renderControls();
    toast(
      repairedFromSameDay
        ? `Saved Drive file was missing — loaded your inbox media for ${shortDay(key)}. Tap Save to repair.`
        : "Some of this day's saved files were missing, so the originals were reloaded. Tap Save to fix the day.",
      { ms: 6000 },
    );
  }

  await refreshNextWaiting();
  renderControls();
  await renderCandidates();

  // ---------- unsaved changes guard (in-app navigation + tab close) ----------
  appState.beforeRoute = async () => {
    if (!st.dirty) return true;
    const choice = await confirmDialog(
      'You have unsaved edits on this day. Save them before leaving?',
      'Save & leave',
      { title: 'Unsaved changes', cancelLabel: 'Keep editing', altLabel: 'Discard' },
    );
    if (choice === 'alt') {
      setDirty(false);
      return true;
    }
    if (choice === true) {
      return await save({ next: false, navigate: false });
    }
    return false;
  };

  const beforeUnload = (e) => { if (st.dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);

  const el = h('div', { class: 'day' },
    fileInput,
    emptyPrompt,
    editorWrap,
    video,
    candidates,
  );

  // Desktop drag-and-drop import directly onto Day Editor
  el.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); el.classList.add('drop-active'); }
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-active'));
  el.addEventListener('drop', async (e) => {
    e.preventDefault();
    el.classList.remove('drop-active');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) {
      const added = await importWithProgress(files);
      if (!el.isConnected) return;
      await renderCandidates();
      if (added.length === 1) await pickInboxItem(added[0]);
    }
  });

  const unwatchScan = watchScanBadges(el);
  return {
    el,
    cleanup: () => {
      unwatchScan();
      appState.beforeRoute = null;
      stopPlay();
      dropLoop();
      scrubber?.dispose();
      cancelAnimationFrame(raf);
      video.pause();
      video.removeAttribute('src');
      for (const p of st.photos) p.bitmap?.close?.();
      window.removeEventListener('beforeunload', beforeUnload);
    },
  };
}

// The next empty day (after this one) that has unused clips in the inbox.
export async function nextDayToFill(fromKey) {
  const { startDate, length } = P.get().settings;
  const last = addDays(startDate, length - 1);
  const used = usedSourceIds();
  const waiting = new Set((await M.datedInboxItems()).filter((i) => !used.has(i.id)).map((i) => i.dayKey));
  const days = [...waiting].filter((k) => k >= startDate && k <= last && !P.getDay(k) && !J.isPending(k)).sort();
  return days.find((k) => k > fromKey) || days[0] || null;
}

function reload(hash) {
  if (location.hash !== hash) location.hash = hash;
  else window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function mediaIdsOf(day) {
  if (!day) return [];
  return [day.clip?.mediaId, ...(day.photos || []).map((p) => p.mediaId)].filter(Boolean);
}

// Delete clips/photos no longer used by any day (here and in Drive).
async function removeUnused(ids) {
  const used = P.usedMediaIds();
  const project = P.get();
  for (const id of ids) {
    if (used.has(id)) continue;
    const meta = project.media[id];
    delete project.media[id];
    await M.removeAssetBlob(id);
    if (meta?.driveId && G.isSignedIn()) G.deleteFile(meta.driveId);
  }
  await P.save();
}
