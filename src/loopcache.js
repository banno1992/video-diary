// Decodes one second of a video into memory (pictures + sound) so the
// preview can loop it with no seeking, no black frames and no gap.
import { Input, BlobSource, ALL_FORMATS, CanvasSink, AudioBufferSink } from 'mediabunny';

const SAMPLE_RATE = 48000;
const MAX_PIXELS = 540 * 960; // about the size of the preview, keeps memory near 60 MB

export async function buildLoop(blob, start, { len = 1, withAudio = true, isCancelled = () => false } = {}) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const frames = [];
  try {
    const track = await input.getPrimaryVideoTrack();
    const w = await track.getDisplayWidth();
    const h = await track.getDisplayHeight();
    const s = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
    const sink = new CanvasSink(track, { width: Math.round(w * s), height: Math.round(h * s), fit: 'fill' });
    const first = await track.getFirstTimestamp();
    const t0 = first + start;
    // include the frame showing at t0 even if it started slightly earlier
    const lead = await sink.getCanvas(t0);
    if (lead) frames.push({ t: 0, bmp: await createImageBitmap(lead.canvas) });
    for await (const wc of sink.canvases(t0, t0 + len)) {
      if (isCancelled()) throw new Error('cancelled');
      const t = wc.timestamp - t0;
      if (t <= 0.001) continue;
      frames.push({ t, bmp: await createImageBitmap(wc.canvas) });
    }

    let audio = null;
    const audioTrack = withAudio ? await input.getPrimaryAudioTrack() : null;
    if (audioTrack) {
      const firstA = await audioTrack.getFirstTimestamp();
      const a0 = firstA + start;
      const ctx = new OfflineAudioContext(2, Math.round(SAMPLE_RATE * len), SAMPLE_RATE);
      const gain = ctx.createGain();
      // tiny fades so the loop point doesn't click
      gain.gain.setValueAtTime(0, 0);
      gain.gain.linearRampToValueAtTime(1, 0.008);
      gain.gain.setValueAtTime(1, len - 0.01);
      gain.gain.linearRampToValueAtTime(0, len);
      gain.connect(ctx.destination);
      for await (const { buffer, timestamp } of new AudioBufferSink(audioTrack).buffers(a0, a0 + len)) {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(gain);
        const at = timestamp - a0;
        if (at >= 0) src.start(at); else src.start(0, -at);
      }
      audio = await ctx.startRendering();
    }

    return {
      blob, start, len, frames, audio,
      frameAt(t) {
        let lo = 0, hi = frames.length - 1;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (frames[mid].t <= t + 1e-4) lo = mid; else hi = mid - 1;
        }
        return frames[lo]?.bmp || null;
      },
      dispose() {
        for (const f of frames) f.bmp.close();
        frames.length = 0;
      },
    };
  } catch (err) {
    for (const f of frames) f.bmp.close();
    throw err;
  } finally {
    input.dispose?.();
  }
}

// Plays a decoded loop's sound on repeat, in step with the pictures.
let audioCtx = null;
export function loopClock() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

export function startLoopAudio(loop, muted) {
  const ctx = loopClock();
  const gain = ctx.createGain();
  gain.gain.value = muted ? 0 : 1;
  gain.connect(ctx.destination);
  let src = null;
  if (loop.audio) {
    src = ctx.createBufferSource();
    src.buffer = loop.audio;
    src.loop = true;
    src.connect(gain);
  }
  const startedAt = ctx.currentTime + 0.03;
  const startedPerf = performance.now() + 30;
  src?.start(startedAt);
  return {
    // Seconds into the loop, 0..len. Follows the sound clock when it's
    // running (keeps picture and sound together), else the normal clock.
    position: () => {
      const t = ctx.state === 'running' && loop.audio
        ? ctx.currentTime - startedAt
        : (performance.now() - startedPerf) / 1000;
      return Math.max(0, t % loop.len);
    },
    setMuted: (m) => { gain.gain.value = m ? 0 : 1; },
    stop: () => { try { src?.stop(); } catch { /* already stopped */ } gain.disconnect(); },
  };
}
