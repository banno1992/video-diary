// Renders the diary to an MP4 in the browser using WebCodecs (Mediabunny).
import {
  Input, Output, BlobSource, BufferTarget, StreamTarget, Mp4OutputFormat, ALL_FORMATS,
  CanvasSink, AudioBufferSink, CanvasSource, AudioBufferSource, QUALITY_HIGH, QUALITY_MEDIUM,
  canEncodeAudio, canEncodeVideo,
} from 'mediabunny';
import { rangeKeys, diffDays } from './dates.js';
import { drawSource, drawOverlay, drawEmpty, ensureFont, kenBurnsZoom, photoAt } from './compose.js';
import { loadBitmap } from './media.js';

const SAMPLE_RATE = 48000;

// Loads everything needed to draw one day.
export async function loadDay(day, getBlob, { audio = true } = {}) {
  if (!day) return null;
  if (day.clip) {
    const blob = await getBlob(day.clip.mediaId);
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    const first = await track.getFirstTimestamp();
    const sink = new CanvasSink(track, { poolSize: 2 });
    let audioTrack = null;
    if (audio && day.clip.audio !== false) audioTrack = await input.getPrimaryAudioTrack();
    return {
      kind: 'clip', day, input, sink, first, audioTrack,
      width: await track.getDisplayWidth(), height: await track.getDisplayHeight(),
      dispose: () => input.dispose?.(),
    };
  }
  if (day.photos?.length) {
    const bitmaps = [];
    for (const p of day.photos) bitmaps.push(await loadBitmap(await getBlob(p.mediaId)));
    return { kind: 'photos', day, bitmaps, dispose: () => bitmaps.forEach((b) => b.close()) };
  }
  return null;
}

// Draws a photos day at time t (0..1).
export function drawPhotosFrame(ctx, loaded, t, W, H, kenBurns) {
  const { index, progress } = photoAt(loaded.day.photos, t);
  const p = loaded.day.photos[index];
  const bmp = loaded.bitmaps[index];
  const zoom = kenBurnsZoom(p.view, p.motion || 'in', kenBurns, progress, loaded.day.photos.length);
  drawSource(ctx, bmp, bmp.width, bmp.height, W, H, { ...p.view, zoom });
}

// Decodes a day's 1 second of audio into an AudioBuffer at 48 kHz stereo.
async function dayAudio(loaded, dur) {
  const length = Math.round(SAMPLE_RATE * dur);
  const ctx = new OfflineAudioContext(2, length, SAMPLE_RATE);
  if (loaded?.audioTrack) {
    const sink = new AudioBufferSink(loaded.audioTrack);
    const first = await loaded.audioTrack.getFirstTimestamp();
    const gain = ctx.createGain();
    // short fades stop clicks between days
    gain.gain.setValueAtTime(0, 0);
    gain.gain.linearRampToValueAtTime(1, 0.015);
    gain.gain.setValueAtTime(1, dur - 0.02);
    gain.gain.linearRampToValueAtTime(0, dur);
    gain.connect(ctx.destination);
    for await (const { buffer, timestamp } of sink.buffers(first, first + dur)) {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(gain);
      const at = timestamp - first;
      if (at >= 0) src.start(at);
      else src.start(0, -at);
    }
  }
  return ctx.startRendering();
}

// Ask where to save (desktop Chrome) so long videos stream straight to disk.
export async function pickSaveFile(name) {
  if (!window.showSaveFilePicker) return null;
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: name,
      types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
    });
    return handle.createWritable();
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    return null;
  }
}

/**
 * Render days [from..to] to MP4.
 * opts: project, from, to, getBlob(id), onProgress(done,total,eta), signal, writable,
 *       preview (half size, lighter quality: for watching in the app)
 * Returns a Blob, or null when it streamed to a file.
 */
export async function renderMp4({ project, from, to, getBlob, onProgress, signal, writable, preview = false }) {
  const { settings, overlay, days } = project;
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  const W = preview ? even(settings.width / 2) : settings.width;
  const H = preview ? even(settings.height / 2) : settings.height;
  const fps = settings.fps;
  const quality = preview ? QUALITY_MEDIUM : QUALITY_HIGH;
  const keys = rangeKeys(from, diffDays(from, to) + 1).filter(
    (k) => !settings.skipEmpty || (days[k] && !days[k].deleted),
  );
  if (!keys.length) throw new Error('There are no days with clips or photos in that range.');

  if (!(await canEncodeVideo('avc', { width: W, height: H }))) {
    throw new Error('This browser can\'t encode H.264 video. Try Chrome on a computer.');
  }
  const audioCodec = !settings.audio ? null : (await canEncodeAudio('aac')) ? 'aac' : (await canEncodeAudio('opus')) ? 'opus' : null;

  await ensureFont(overlay);
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');

  const target = writable ? new StreamTarget(writable, { chunked: true }) : new BufferTarget();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' }),
    target,
  });
  const videoSource = new CanvasSource(canvas, { codec: 'avc', quality, keyFrameInterval: 1 });
  output.addVideoTrack(videoSource, { frameRate: fps });
  let audioSource = null;
  if (audioCodec) {
    audioSource = new AudioBufferSource({ codec: audioCodec, quality });
    output.addAudioTrack(audioSource);
  }
  await output.start();

  const started = performance.now();
  const dur = 1;
  try {
    for (let i = 0; i < keys.length; i++) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const key = keys[i];
      const day = days[key] && !days[key].deleted ? days[key] : null;
      let loaded;
      try {
        loaded = await loadDay(day, getBlob, { audio: !!audioCodec });
      } catch (err) {
        const msg = err?.message || String(err);
        throw new Error(msg.includes(key) ? msg : `${key}: ${msg}`);
      }
      try {
        const times = Array.from({ length: fps }, (_, f) => f / fps);
        const frames = loaded?.kind === 'clip'
          ? loaded.sink.canvasesAtTimestamps(times.map((t) => loaded.first + t))
          : null;
        let last = null;
        for (let f = 0; f < fps; f++) {
          const t = times[f];
          drawEmpty(ctx, W, H);
          if (loaded?.kind === 'clip') {
            const wc = (await frames.next()).value || last;
            if (wc) {
              drawSource(ctx, wc.canvas, wc.canvas.width, wc.canvas.height, W, H, day.clip.view);
              last = wc;
            }
          } else if (loaded?.kind === 'photos') {
            drawPhotosFrame(ctx, loaded, t, W, H, settings.kenBurns);
          }
          drawOverlay(ctx, overlay, key, settings.startDate, W, H);
          await videoSource.add(i * dur + t, 1 / fps);
        }
        if (frames) await frames.return?.();
        if (audioSource) await audioSource.add(await dayAudio(loaded, dur));
      } finally {
        loaded?.dispose();
      }
      const elapsed = (performance.now() - started) / 1000;
      onProgress?.(i + 1, keys.length, (elapsed / (i + 1)) * (keys.length - i - 1), canvas);
    }
    await output.finalize();
  } catch (err) {
    await output.cancel().catch(() => {});
    throw err;
  }
  return writable ? null : new Blob([target.buffer], { type: 'video/mp4' });
}
