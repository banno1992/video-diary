// A strip of stills under the preview, with a box showing the chosen second.
// Low-res frames are decoded once in the background, so dragging shows a
// picture straight away instead of waiting for the full video to seek.
import { Input, BlobSource, ALL_FORMATS, CanvasSink, EncodedPacketSink } from 'mediabunny';
import { h } from './ui.js';

const STRIP_H = 56;
const FRAME_MAX = 240; // longest side of the cached frames, px
const MAX_FRAMES = 400;

export function createScrubber({ blob, duration, start = 0, windowLen = 1, onScrub, onCommit, onFrames }) {
  const frames = []; // sorted { t, bmp }
  let aspect = 16 / 9;
  let startT = start;
  let playhead = null;
  let disposed = false;
  let firstTs = 0;

  const strip = h('canvas', { class: 'strip-canvas' });
  const win = h('div', { class: 'strip-window' });
  const head = h('div', { class: 'strip-head' });
  const shadeL = h('div', { class: 'strip-shade' });
  const shadeR = h('div', { class: 'strip-shade' });
  const el = h('div', { class: 'strip', style: { height: `${STRIP_H}px` } }, strip, shadeL, shadeR, win, head);

  const maxStart = () => Math.max(0, duration - windowLen);
  const width = () => el.clientWidth || 300;

  function layout() {
    const w = width();
    const left = duration ? (startT / duration) * w : 0;
    const ww = Math.max(14, duration ? (windowLen / duration) * w : w);
    Object.assign(win.style, { left: `${left}px`, width: `${ww}px` });
    Object.assign(shadeL.style, { left: '0', width: `${left}px` });
    Object.assign(shadeR.style, { left: `${left + ww}px`, right: '0' });
    head.style.display = playhead == null ? 'none' : 'block';
    if (playhead != null) head.style.left = `${(playhead / duration) * w}px`;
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
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, W, H);
      if (!frames.length) return;
      const tileW = Math.max(16, H * aspect);
      const n = Math.ceil(W / tileW);
      for (let i = 0; i < n; i++) {
        const f = frameAt(((i + 0.5) / n) * duration);
        if (!f) continue;
        // cover-fit each still into its tile
        const s = Math.max(tileW / f.width, H / f.height);
        const sw = tileW / s, sh = H / s;
        ctx.drawImage(f, (f.width - sw) / 2, (f.height - sh) / 2, sw, sh, i * tileW, 0, tileW, H);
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
    const r = el.getBoundingClientRect();
    return ((clientX - r.left) / r.width) * duration;
  }
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    const t = timeAt(e.clientX);
    const inside = t >= startT && t <= startT + windowLen;
    drag = { offset: inside ? t - startT : windowLen / 2 };
    move(e);
  });
  el.addEventListener('pointermove', (e) => drag && move(e));
  const end = () => {
    if (!drag) return;
    drag = null;
    onCommit?.(startT);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  function move(e) {
    setStart(timeAt(e.clientX) - drag.offset);
    onScrub?.(startT);
  }

  function setStart(t) {
    startT = Math.max(0, Math.min(maxStart(), t));
    layout();
  }

  const ro = new ResizeObserver(() => { layout(); drawStrip(); });
  ro.observe(el);

  // ---------- background decoding ----------
  (async () => {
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
      }

      // Pass 2: frames every 0.2s (fewer for long videos) for smooth dragging.
      const every = Math.max(0.2, duration / MAX_FRAMES);
      const times = [];
      for (let t = 0; t < duration; t += every) times.push(firstTs + t);
      let n = 0;
      for await (const wc of sink.canvasesAtTimestamps(times)) {
        if (disposed) break;
        await grab(wc);
        if (++n % 10 === 0) drawStrip();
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
