// A strip of stills under the preview, with a draggable 1s window, tactile
// sage handles, floating timestamp tooltip, optional audio activity waveform,
// and a marker for the auto-suggested second.
import { Input, BlobSource, ALL_FORMATS, CanvasSink, EncodedPacketSink } from 'mediabunny';
import { h } from './ui.js';

const STRIP_H = 58;
const FRAME_MAX = 240; // longest side of the cached frames, px
const MAX_FRAMES = 400;

// `cached` ({ aspect, frames }) are stills saved when the video was imported:
// with them the strip is ready at once and nothing needs decoding.
export function createScrubber({ blob, duration, start = 0, windowLen = 1, onScrub, onCommit, onFrames, onProgress, cached = null }) {
  const frames = []; // sorted { t, bmp }
  let aspect = 16 / 9;
  let startT = start;
  let playhead = null;
  let moments = []; // best-moment start times, best first
  let audioBins = null;
  let disposed = false;
  let firstTs = 0;

  const strip = h('canvas', { class: 'strip-canvas' });
  const win = h('div', { class: 'strip-window' });
  const head = h('div', { class: 'strip-head' });
  const shadeL = h('div', { class: 'strip-shade' });
  const shadeR = h('div', { class: 'strip-shade' });
  const pins = h('div', { class: 'strip-pins' });
  const tooltip = h('div', { class: 'strip-tooltip', hidden: true });
  const bar = h('div', { class: 'strip', style: { height: `${STRIP_H}px` } }, strip, shadeL, shadeR, pins, win, head);
  const el = h('div', { class: 'strip-wrap' }, tooltip, bar);

  const maxStart = () => Math.max(0, duration - windowLen);
  const width = () => bar.clientWidth || 300;

  function layout() {
    const w = width();
    const ww = Math.max(36, duration ? (windowLen / duration) * w : w);
    const rawLeft = duration ? (startT / duration) * w : 0;
    const left = Math.min(Math.max(0, w - ww), Math.max(0, rawLeft));
    Object.assign(win.style, { left: `${left}px`, width: `${ww}px` });
    Object.assign(shadeL.style, { left: '0', width: `${left}px` });
    Object.assign(shadeR.style, { left: `${left + ww}px`, right: '0' });
    head.style.display = playhead == null ? 'none' : 'block';
    if (playhead != null && duration) {
      const frac = Math.max(0, Math.min(1, (playhead - startT) / windowLen));
      head.style.left = `${left + frac * ww}px`;
    }
    if (pins.childElementCount !== moments.length) {
      pins.replaceChildren(...moments.map((_, i) => h('div', { class: 'strip-pin' }, moments.length > 1 ? String(i + 1) : '')));
    }
    moments.forEach((t, i) => {
      pins.children[i].style.left = `${duration ? ((t + windowLen / 2) / duration) * w : 0}px`;
    });
    tooltip.style.left = `${Math.min(w - 28, Math.max(28, left + ww / 2))}px`;
    tooltip.textContent = `${startT.toFixed(2)}s`;
  }

  let drawQueued = false;
  function drawStrip() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      const dpr = window.devicePixelRatio || 1;
      const W = Math.round(width() * dpr);
      const H = Math.round(STRIP_H * dpr);
      if (strip.width !== W) strip.width = W;
      if (strip.height !== H) strip.height = H;
      const ctx = strip.getContext('2d');
      ctx.fillStyle = '#23201b';
      ctx.fillRect(0, 0, W, H);
      if (frames.length) {
        const tileW = Math.max(16, H * aspect);
        const n = Math.ceil(W / tileW);
        for (let i = 0; i < n; i++) {
          const f = frameAt(((i + 0.5) / n) * duration);
          if (!f) continue;
          const s = Math.max(tileW / f.width, H / f.height);
          const sw = tileW / s, sh = H / s;
          ctx.drawImage(f, (f.width - sw) / 2, (f.height - sh) / 2, sw, sh, i * tileW, 0, tileW, H);
        }
      }
      // Draw subtle audio activity bars along the bottom when available.
      if (audioBins?.length) {
        ctx.fillStyle = 'rgba(255, 253, 249, 0.58)';
        const barStep = Math.max(4 * dpr, W / Math.min(audioBins.length, 90));
        const barW = Math.max(2 * dpr, barStep * 0.45);
        for (let x = 2 * dpr; x < W - 2 * dpr; x += barStep) {
          const idx = Math.min(audioBins.length - 1, Math.floor((x / W) * audioBins.length));
          const bh = (3 + audioBins[idx] * 14) * dpr;
          ctx.fillRect(x, H - bh - 2 * dpr, barW, bh);
        }
      }
    });
  }

  // nearest cached frame at or before t
  function frameAt(t) {
    if (!frames.length) return null;
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (frames[mid].t <= t + 1e-3) lo = mid; else hi = mid - 1;
    }
    return frames[lo].bmp;
  }

  function addFrame(t, bmp) {
    let i = frames.length;
    while (i > 0 && frames[i - 1].t > t) i--;
    if (frames[i - 1]?.t === t) { bmp.close(); return; }
    frames.splice(i, 0, { t, bmp });
  }

  // ---------- dragging ----------
  let drag = null;
  function timeAt(clientX) {
    const r = bar.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * duration;
  }
  bar.addEventListener('pointerdown', (e) => {
    bar.setPointerCapture(e.pointerId);
    const t = timeAt(e.clientX);
    const inside = t >= startT && t <= startT + windowLen;
    drag = { offset: inside ? t - startT : windowLen / 2 };
    tooltip.hidden = false;
    move(e);
  });
  bar.addEventListener('pointermove', (e) => drag && move(e));
  const end = () => {
    if (!drag) return;
    drag = null;
    tooltip.hidden = true;
    onCommit?.(startT);
  };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);
  function move(e) {
    setStart(timeAt(e.clientX) - drag.offset);
    onScrub?.(startT);
  }

  function setStart(t) {
    startT = Math.max(0, Math.min(maxStart(), t));
    layout();
  }

  const ro = new ResizeObserver(() => { layout(); drawStrip(); });
  ro.observe(bar);

  // ---------- background decoding ----------
  if (cached?.frames?.length) {
    aspect = cached.aspect || aspect;
    for (const f of cached.frames) frames.push(f);
    drawStrip();
    queueMicrotask(() => { if (!disposed) { onProgress?.(1); onFrames?.(frames); } });
  } else (async () => {
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    try {
      const track = await input.getPrimaryVideoTrack();
      const w = await track.getDisplayWidth();
      const hh = await track.getDisplayHeight();
      aspect = w / hh;
      const s = FRAME_MAX / Math.max(w, hh);
      const sink = new CanvasSink(track, { width: Math.round(w * s), height: Math.round(hh * s), fit: 'fill' });
      firstTs = await track.getFirstTimestamp();
      const grab = async (wc) => {
        if (!wc || disposed) return;
        addFrame(wc.timestamp - firstTs, await createImageBitmap(wc.canvas));
      };

      // Pass 1: key frames only. Each decodes on its own, so this is quick.
      const keyTimes = [];
      const packets = new EncodedPacketSink(track);
      for await (const p of packets.packets(undefined, undefined, { metadataOnly: true })) {
        if (p.type === 'key') keyTimes.push(p.timestamp);
        if (disposed) return;
      }
      const step = Math.max(1, Math.ceil(keyTimes.length / 40));
      for (let i = 0; i < keyTimes.length && !disposed; i += step) {
        await grab(await sink.getCanvas(keyTimes[i]));
        drawStrip();
        onProgress?.(0.15 * (i + 1) / keyTimes.length);
      }

      // Pass 2: frames every 0.2s (fewer for long videos) for smooth dragging.
      const every = Math.max(0.2, duration / MAX_FRAMES);
      const times = [];
      for (let t = 0; t < duration; t += every) times.push(firstTs + t);
      let n = 0;
      for await (const wc of sink.canvasesAtTimestamps(times)) {
        if (disposed) break;
        await grab(wc);
        if (++n % 10 === 0) { drawStrip(); onProgress?.(0.15 + 0.85 * n / times.length); }
      }
      drawStrip();
      if (!disposed) onFrames?.(frames);
    } catch (err) {
      console.warn('Filmstrip failed', err);
    } finally {
      input.dispose?.();
    }
  })();

  layout();
  return {
    el,
    frameAt,
    setStart,
    setMoments(ts) { moments = ts || []; layout(); },
    setAudioLevels(bins) { audioBins = bins; drawStrip(); },
    get start() { return startT; },
    get dragging() { return !!drag; },
    setPlayhead(t) { playhead = t; layout(); },
    dispose() {
      disposed = true;
      ro.disconnect();
      for (const f of frames) f.bmp.close();
      frames.length = 0;
    },
  };
}
