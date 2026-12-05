// Picks a lively, sharp second from a video: lots of movement in the
// picture, some sound, not blurry, and not the shaky first/last moments.
import { Input, BlobSource, ALL_FORMATS, AudioBufferSink } from 'mediabunny';

const SW = 48; // analysis size, px

function analyseFrames(frames) {
  const c = new OffscreenCanvas(SW, SW);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  let prev = null;
  return frames.map(({ t, bmp }) => {
    const sh = Math.max(8, Math.round((SW * bmp.height) / bmp.width));
    if (c.height !== sh) c.height = sh;
    ctx.drawImage(bmp, 0, 0, SW, sh);
    const d = ctx.getImageData(0, 0, SW, sh).data;
    const g = new Float32Array(SW * sh);
    for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    let motion = 0;
    if (prev && prev.length === g.length) {
      for (let i = 0; i < g.length; i++) motion += Math.abs(g[i] - prev[i]);
      motion /= g.length;
    }
    let sharp = 0;
    for (let y = 1; y < sh - 1; y++) {
      for (let x = 1; x < SW - 1; x++) {
        const i = y * SW + x;
        sharp += Math.abs(4 * g[i] - g[i - 1] - g[i + 1] - g[i - SW] - g[i + SW]);
      }
    }
    prev = g;
    return { t, motion, sharp: sharp / g.length };
  });
}

// Loudness per 0.2 s, for videos up to 3 minutes.
async function audioLevels(blob, duration) {
  if (duration > 180) return null;
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    const first = await track.getFirstTimestamp();
    const bins = new Float32Array(Math.ceil(duration / 0.2) + 1);
    const counts = new Float32Array(bins.length);
    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
      const ch = buffer.getChannelData(0);
      const step = Math.max(1, Math.floor(buffer.sampleRate / 1000)); // ~1 kHz is plenty
      for (let i = 0; i < ch.length; i += step) {
        const b = Math.floor((timestamp - first + i / buffer.sampleRate) / 0.2);
        if (b >= 0 && b < bins.length) { bins[b] += ch[i] * ch[i]; counts[b]++; }
      }
    }
    return Array.from(bins, (v, i) => (counts[i] ? Math.sqrt(v / counts[i]) : 0));
  } catch {
    return null;
  } finally {
    input.dispose?.();
  }
}

const norm = (arr) => {
  const sorted = [...arr].sort((a, b) => a - b);
  const hi = sorted[Math.floor(sorted.length * 0.9)] || 1; // ignore the wildest 10%
  return arr.map((v) => Math.min(1, v / (hi || 1)));
};

/** Returns the suggested start time (seconds) for a 1 s window. */
export async function suggestSecond(blob, frames, duration, len = 1, { onAudioLevels } = {}) {
  if (!frames?.length || duration <= len + 0.1) return 0;
  const a = analyseFrames(frames);
  const motion = norm(a.map((f) => f.motion));
  const sharp = norm(a.map((f) => f.sharp));
  const levels = await audioLevels(blob, duration);
  const loud = levels ? norm(levels) : null;
  if (loud && onAudioLevels) onAudioLevels(loud);

  let best = 0, bestScore = -Infinity;
  for (let i = 0; i < a.length; i++) {
    const t0 = a[i].t;
    if (t0 > duration - len) break;
    let m = 0, s = 0, l = 0, n = 0;
    for (let j = i; j < a.length && a[j].t < t0 + len; j++) {
      m += motion[j]; s += sharp[j]; n++;
      if (loud) l += loud[Math.min(loud.length - 1, Math.round(a[j].t / 0.2))];
    }
    if (!n) continue;
    m /= n; s /= n; l /= n;
    // edges of a clip are often the phone being raised or lowered
    const edge = t0 < 0.4 || t0 > duration - len - 0.3 ? 0.25 : 0;
    const score = 0.5 * m + 0.25 * s + (loud ? 0.25 * l : 0) - edge;
    if (score > bestScore) { bestScore = score; best = t0; }
  }
  return best;
}
