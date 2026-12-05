// Day editor: choose a video (and the second to use) or 1-4 photos for a
// day, frame them in 9:16, and preview with the date overlay.
import * as P from '../project.js';
import * as M from '../media.js';
import * as S from '../sync.js';
import * as G from '../google.js';
import { h, fill, toast, errorToast, progressDialog, objectUrl, confirmDialog } from '../ui.js';
import { addDays, diffDays, todayKey } from '../dates.js';
import { DEFAULT_VIEW, viewRect, clampView, drawSource, drawOverlay, drawEmpty, ensureFont, kenBurnsZoom, photoAt } from '../compose.js';
import { createScrubber } from '../scrubber.js';
import { suggestSecond } from '../suggest.js';
import { thumbTile, importButtons, dayLabel, usedSourceIds } from './inbox.js';

const PW = 540, PH = 960; // preview canvas size (half of 1080x1920)
const MAX_PHOTOS = 4;

export async function dayView(key, params) {
  if (key === 'today' || !/^\d{4}-\d\d-\d\d$/.test(key || '')) key = todayKey();
  const project = P.get();
  const { startDate, length } = project.settings;
  const dayNum = diffDays(startDate, key) + 1;
  const inRange = dayNum >= 1 && dayNum <= length;
  const existing = P.getDay(key);
  await ensureFont(project.overlay);

  // ---------- editor state ----------
  const st = {
    mode: 'none', // 'video' | 'photos' | 'none'
    // video
    videoBlob: null, sourceId: null, isCut: false, start: 0, duration: 0,
    view: { ...DEFAULT_VIEW }, audio: true,
    // photos: [{ sourceId, mediaId, bitmap, view, motion }]
    photos: [], active: 0,
    playing: false, playStart: 0,
    dirty: false,
  };

  const canvas = h('canvas', { width: PW, height: PH, class: 'preview-canvas' });
  const ctx = canvas.getContext('2d');
  const video = h('video', { playsInline: true, muted: true, preload: 'auto', class: 'hidden-video' });
  video.setAttribute('playsinline', '');
  const controls = h('div', { class: 'controls' });
  const candidates = h('div');
  const editorWrap = h('section', { class: 'editor' }, h('div', { class: 'preview-wrap' }, canvas), controls);

  // ---------- drawing ----------
  function srcDims() {
    if (st.mode === 'video') return [video.videoWidth, video.videoHeight];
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
    st.dirty = true;
    syncZoomSlider();
  }

  let raf = 0;
  function frame(now) {
    raf = requestAnimationFrame(frame);
    drawEmpty(ctx, PW, PH);
    if (st.mode === 'video') {
      const ready = video.readyState >= 2;
      if (ready && st.playing && video.currentTime >= st.start + 1) video.currentTime = st.start;
      scrubber?.setPlayhead(st.playing ? video.currentTime : null);
      // While the real video is still seeking, show the cached low-res still.
      const quick = (seeking || scrubber?.dragging) && scrubber?.frameAt(st.start);
      if (quick && (!ready || Math.abs(video.currentTime - st.start) > 0.04)) {
        drawSource(ctx, quick, quick.width, quick.height, PW, PH, st.view);
      } else if (ready) {
        drawSource(ctx, video, video.videoWidth, video.videoHeight, PW, PH, st.view);
      }
    } else if (st.mode === 'photos' && st.photos.length) {
      if (st.playing) {
        const t = ((now - st.playStart) / 1000) % 1;
        const { index, progress } = photoAt(st.photos, t);
        const p = st.photos[index];
        const z = kenBurnsZoom(p.view, p.motion, project.settings.kenBurns, progress);
        drawSource(ctx, p.bitmap, p.bitmap.width, p.bitmap.height, PW, PH, { ...p.view, zoom: z });
      } else {
        const p = st.photos[st.active];
        drawSource(ctx, p.bitmap, p.bitmap.width, p.bitmap.height, PW, PH, p.view);
      }
    } else {
      ctx.fillStyle = '#222';
      ctx.fillRect(0, 0, PW, PH);
      ctx.fillStyle = '#888';
      ctx.font = '28px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('Choose a video or photos below', PW / 2, PH / 2);
    }
    drawOverlay(ctx, project.overlay, key, startDate, PW, PH);
  }
  raf = requestAnimationFrame(frame);

  // ---------- pan & pinch on the preview ----------
  const pointers = new Map();
  let pinch = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (st.mode === 'none') return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: currentView().zoom };
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const v = currentView();
    if (!v) return;
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      setView({ ...v, zoom: Math.min(4, Math.max(1, pinch.zoom * (d / pinch.d))) });
    } else if (pointers.size === 1) {
      const [w, hh] = srcDims();
      const r = viewRect(w, hh, PW, PH, v);
      const k = PW / canvas.getBoundingClientRect().width / r.scale;
      setView({ ...v, cx: (r.cx - (e.clientX - prev.x) * k) / w, cy: (r.cy - (e.clientY - prev.y) * k) / hh });
    }
  });
  const up = (e) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => {
    const v = currentView();
    if (!v) return;
    e.preventDefault();
    setView({ ...v, zoom: Math.min(4, Math.max(1, v.zoom * (e.deltaY < 0 ? 1.05 : 0.95))) });
  }, { passive: false });

  const zoomSlider = h('input', {
    type: 'range', min: 1, max: 4, step: 0.01, value: 1, class: 'slider',
    oninput: () => { const v = currentView(); if (v) setView({ ...v, zoom: Number(zoomSlider.value) }); },
  });
  function syncZoomSlider() {
    const v = currentView();
    if (v) zoomSlider.value = v.zoom;
  }

  // ---------- seeking (one seek at a time, always to the latest position) ----------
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

  const startLabel = h('span', {});
  const hint = h('p', { class: 'muted small' }, 'Drag the box to choose your second.');
  function updateStartLabel() {
    startLabel.textContent = `Start at ${st.start.toFixed(2)}s of ${st.duration.toFixed(1)}s`;
  }

  // ---------- loading sources ----------
  async function loadVideo(blob, { sourceId = null, isCut = false, start = 0, view = DEFAULT_VIEW, audio = true, suggest = false } = {}) {
    stopPlay();
    scrubber?.dispose();
    scrubber = null;
    st.mode = 'video';
    st.photos = [];
    Object.assign(st, { videoBlob: blob, sourceId, isCut, start, view: { ...view }, audio });
    video.src = objectUrl(blob);
    await new Promise((res, rej) => {
      video.onloadeddata = res;
      video.onerror = () => rej(new Error('This video can\'t be played in the browser.'));
    });
    st.duration = video.duration;
    st.userMoved = false;
    hint.textContent = 'Drag the box to choose your second.';
    video.currentTime = start;
    if (!isCut) {
      scrubber = createScrubber({
        blob, duration: st.duration, start,
        onScrub: (t) => { st.userMoved = true; st.start = t; st.dirty = true; if (st.playing) stopPlay(), renderControls(); updateStartLabel(); requestSeek(t); },
        onCommit: (t) => requestSeek(t),
        onFrames: async (frames) => {
          if (!suggest || st.userMoved) return;
          hint.textContent = 'Finding the best second…';
          const t = await suggestSecond(blob, frames, st.duration).catch(() => null);
          if (t == null || st.userMoved || st.videoBlob !== blob) return;
          setStartSilently(t);
          hint.textContent = '✨ Suggested second. Drag the box to change it.';
        },
      });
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
    st.photos.push({ bitmap, view: { ...DEFAULT_VIEW }, motion: 'in', ...extra });
    st.active = st.photos.length - 1;
    st.dirty = true;
    renderControls();
  }

  async function pickInboxItem(item) {
    try {
      if (item.kind === 'video') {
        await loadVideo(item.blob, { sourceId: item.id, suggest: true });
        st.dirty = true;
      } else {
        const idx = st.photos.findIndex((p) => p.sourceId === item.id);
        if (st.mode === 'photos' && idx >= 0) {
          st.photos.splice(idx, 1);
          st.active = Math.max(0, Math.min(st.active, st.photos.length - 1));
          if (!st.photos.length) st.mode = 'none';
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

  // ---------- controls ----------
  function stopPlay() {
    st.playing = false;
    video.pause();
  }
  function togglePlay() {
    if (st.playing) return stopPlay(), renderControls();
    st.playing = true;
    st.playStart = performance.now();
    if (st.mode === 'video') {
      video.currentTime = st.start;
      video.muted = !st.audio;
      video.play().catch(() => { video.muted = true; video.play(); });
    }
    renderControls();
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
    st.dirty = true;
    if (st.playing) { stopPlay(); renderControls(); }
    scrubber?.setStart(st.start);
    updateStartLabel();
    requestSeek(st.start);
  }

  function renderControls() {
    const playBtn = h('button', { class: 'btn', onclick: togglePlay }, st.playing ? '❚❚ Stop' : '▶ Preview');
    const zoomRow = h('label', { class: 'field' }, h('span', {}, 'Zoom (or pinch / drag the picture)'), zoomSlider);
    syncZoomSlider();
    if (st.mode === 'video') {
      updateStartLabel();
      const step = (d) => h('button', { class: 'btn small', disabled: st.isCut, onclick: () => seekTo(st.start + d) },
        `${d > 0 ? '+' : '−'}${Math.abs(d) >= 1 ? Math.abs(d) + 's' : Math.abs(d) < 0.05 ? '1 frame' : Math.abs(d) + 's'}`);
      fill(controls, 
        st.isCut
          ? h('p', { class: 'muted small' }, 'This is the saved 1-second clip. ',
            st.sourceId ? h('button', { class: 'link', onclick: reopenOriginal }, 'Choose a different second') : 'The original video is no longer on this device, so you can change the framing and sound only.')
          : h('div', { class: 'field' },
            startLabel, scrubber?.el,
            hint,
            h('div', { class: 'row wrap' }, step(-1), step(-0.1), step(-1 / 30), step(1 / 30), step(0.1), step(1))),
        h('div', { class: 'row wrap' }, playBtn,
          h('label', { class: 'check' }, h('input', {
            type: 'checkbox', checked: st.audio,
            onchange: (e) => { st.audio = e.target.checked; video.muted = !st.audio; st.dirty = true; },
          }), 'Keep sound')),
        zoomRow,
        saveRow(),
      );
    } else if (st.mode === 'photos') {
      const p = st.photos[st.active];
      fill(controls, 
        h('div', { class: 'photo-strip' }, st.photos.map((ph, i) => h('button', {
          class: `mini${i === st.active ? ' active' : ''}`,
          onclick: () => { st.active = i; stopPlay(); renderControls(); },
        }, `${i + 1}`)),
        st.photos.length > 1 && h('button', { class: 'btn small', onclick: () => {
          const [x] = st.photos.splice(st.active, 1);
          st.active = Math.max(0, st.active - 1);
          st.photos.splice(st.active, 0, x);
          st.dirty = true;
          renderControls();
        } }, '◀ Move'),
        h('button', { class: 'btn small danger', onclick: () => {
          st.photos.splice(st.active, 1);
          st.active = Math.max(0, st.active - 1);
          if (!st.photos.length) st.mode = 'none';
          st.dirty = true;
          renderControls();
          renderCandidates();
        } }, 'Remove')),
        h('p', { class: 'muted small' }, st.photos.length > 1
          ? `${st.photos.length} photos share the second (${(1 / st.photos.length).toFixed(2)}s each).`
          : 'Add up to 4 photos for this second.'),
        h('div', { class: 'row wrap' }, playBtn,
          h('label', { class: 'field inline' }, h('span', {}, 'Motion'),
            h('select', {
              class: 'input', value: p.motion,
              onchange: (e) => { p.motion = e.target.value; st.dirty = true; },
            },
            h('option', { value: 'in' }, 'Slow zoom in'),
            h('option', { value: 'out' }, 'Slow zoom out'),
            h('option', { value: 'none' }, 'Still')))),
        zoomRow,
        saveRow(),
      );
    } else {
      fill(controls, existing ? saveRow() : h('p', { class: 'muted' }, 'Pick something for this day below.'));
    }
  }

  function saveRow() {
    return h('div', { class: 'row wrap save-row' },
      st.mode !== 'none' && h('button', { class: 'btn primary', onclick: () => save({ next: true }) }, 'Save & next day ›'),
      st.mode !== 'none' && h('button', { class: 'btn', onclick: () => save() }, 'Save'),
      existing && h('button', { class: 'btn danger', onclick: async () => {
        if (!(await confirmDialog('Clear this day?', 'Clear'))) return;
        await P.clearDay(key);
        toast('Day cleared');
        location.hash = '#/';
      } }, 'Clear day'),
    );
  }

  async function reopenOriginal() {
    const item = await M.getInbox(st.sourceId);
    if (!item) return toast('The original isn\'t in the inbox any more.');
    await loadVideo(item.blob, { sourceId: item.id, start: existing.clip.start || 0, view: st.view, audio: st.audio });
  }

  // ---------- saving ----------
  async function thumbFrom(source, w, hh, view) {
    return M.makeDayThumb((c, tw, th) => drawSource(c, source, w, hh, tw, th, view));
  }

  async function save({ next = false } = {}) {
    stopPlay();
    const prog = progressDialog('Saving day');
    try {
      const outW = project.settings.width, outH = project.settings.height;
      let entry;
      if (st.mode === 'video') {
        let mediaId = existing?.clip?.mediaId;
        if (!st.isCut) {
          prog.update(0, 'Cutting your second…');
          const cut = await M.cutClip(st.videoBlob, st.start, { outW, outH, onProgress: (p) => prog.update(p) });
          mediaId = M.uid();
          await M.putAssetBlob(mediaId, cut.blob);
          P.addMedia({ id: mediaId, kind: 'clip', name: `${key}_clip_${mediaId}.mp4`, mime: 'video/mp4', width: cut.width, height: cut.height, duration: 1, hasAudio: cut.hasAudio });
          if (!cut.hasAudio && st.audio) toast('This clip has no sound that could be kept.');
        }
        entry = {
          kind: 'clip',
          clip: { mediaId, view: st.view, audio: st.audio, sourceId: st.sourceId, start: st.start },
          thumb: await thumbFrom(video, video.videoWidth, video.videoHeight, st.view),
        };
      } else if (st.mode === 'photos') {
        const photos = [];
        for (let i = 0; i < st.photos.length; i++) {
          const p = st.photos[i];
          let mediaId = p.mediaId;
          if (!mediaId) {
            prog.update(i / st.photos.length, `Preparing photo ${i + 1}…`);
            const item = await M.getInbox(p.sourceId);
            const prepared = await M.preparePhoto(item.blob);
            mediaId = M.uid();
            await M.putAssetBlob(mediaId, prepared.blob);
            P.addMedia({ id: mediaId, kind: 'photo', name: `${key}_photo_${mediaId}.jpg`, mime: 'image/jpeg', width: prepared.width, height: prepared.height });
          }
          photos.push({ mediaId, view: p.view, motion: p.motion, sourceId: p.sourceId || null });
        }
        const p0 = st.photos[0];
        entry = { kind: 'photos', photos, thumb: await thumbFrom(p0.bitmap, p0.bitmap.width, p0.bitmap.height, p0.view) };
      } else return;
      const oldIds = mediaIdsOf(existing);
      await P.setDay(key, entry);
      await removeUnused(oldIds);
      st.dirty = false;
      toast('Saved ✓');
      prog.close();
      if (next) {
        const target = await nextDayToFill(key);
        if (target) reload(`#/day/${target}`);
        else {
          toast('All caught up: no more days with clips waiting.');
          reload('#/');
        }
      } else reload(`#/day/${key}`);
    } catch (err) {
      prog.close();
      errorToast(err);
    }
  }

  // ---------- candidates (what you can pick from) ----------
  let showAll = params.get('all') === '1';
  async function renderCandidates() {
    const items = await M.inboxItems();
    const used = usedSourceIds();
    const isSel = (it) => (st.mode === 'video' && st.sourceId === it.id && !st.isCut) ||
      (st.mode === 'photos' && st.photos.some((p) => p.sourceId === it.id));
    const sameDay = items.filter((i) => i.dayKey === key);
    const others = items.filter((i) => i.dayKey !== key);
    const tiles = (list) => h('div', { class: 'tiles' }, list.map((it) => thumbTile(it, {
      selected: isSel(it), used: used.has(it.id), onclick: () => pickInboxItem(it),
    })));
    const groups = new Map();
    for (const it of others) {
      if (!groups.has(it.dayKey)) groups.set(it.dayKey, []);
      groups.get(it.dayKey).push(it);
    }
    fill(candidates, 
      h('h3', {}, 'From this day'),
      sameDay.length ? tiles(sameDay) : h('p', { class: 'muted small' }, 'Nothing in your inbox from this day.'),
      importButtons(() => renderCandidates()),
      h('button', { class: 'btn', onclick: () => { showAll = !showAll; renderCandidates(); } },
        showAll ? 'Hide other days' : `Pick from another day (${others.length})`),
      showAll && [...groups].map(([k, its]) => h('section', { class: 'group' },
        h('h4', {}, dayLabel(k)), tiles(its))),
    );
  }

  // ---------- initial state ----------
  if (existing?.clip) {
    try {
      const blob = await S.assetBlob(existing.clip.mediaId);
      await loadVideo(blob, { isCut: true, sourceId: existing.clip.sourceId, start: existing.clip.start, view: existing.clip.view, audio: existing.clip.audio !== false });
    } catch (err) { errorToast(err); }
  } else if (existing?.photos) {
    try {
      st.mode = 'photos';
      for (const p of existing.photos) {
        st.photos.push({ ...p, bitmap: await M.loadBitmap(await S.assetBlob(p.mediaId)) });
      }
    } catch (err) { st.mode = 'none'; st.photos = []; errorToast(err); }
  }
  const pick = params.get('pick');
  if (pick) {
    const item = await M.getInbox(pick);
    if (item) await pickInboxItem(item);
  } else if (!existing) {
    // Only one thing waiting for this day? Select it straight away.
    const used = usedSourceIds();
    const waiting = (await M.inboxItems()).filter((i) => i.dayKey === key && !used.has(i.id));
    const motionOnly = waiting.filter((i) => i.kind === 'video');
    const only = waiting.length === 1 ? waiting[0]
      : waiting.length === 2 && motionOnly.length === 1 && motionOnly[0].live ? motionOnly[0] // photo + its Live video
        : null;
    if (only) await pickInboxItem(only);
  }
  renderControls();
  renderCandidates();

  const prev = addDays(key, -1), next = addDays(key, 1);
  const el = h('div', { class: 'day pad' },
    h('div', { class: 'day-head' },
      h('a', { class: 'icon-btn', href: `#/day/${prev}`, title: 'Previous day' }, '‹'),
      h('div', { class: 'center' },
        h('h2', {}, dayLabel(key)),
        h('p', { class: 'muted small' }, inRange ? `Day ${dayNum} of ${length}` : 'Outside the diary dates')),
      h('a', { class: 'icon-btn', href: `#/day/${next}`, title: 'Next day' }, '›')),
    editorWrap,
    video,
    candidates,
  );

  const beforeUnload = (e) => { if (st.dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  return {
    el,
    cleanup: () => {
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
  const waiting = new Set((await M.inboxItems()).filter((i) => !used.has(i.id)).map((i) => i.dayKey));
  const days = [...waiting].filter((k) => k >= startDate && k <= last && !P.getDay(k)).sort();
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
