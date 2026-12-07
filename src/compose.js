// Drawing code shared by the editor preview, the design screen and the
// final render, so what you see is what you export.
import { formatTemplate } from './dates.js';
import { FONTS } from './project.js';

// A "view" frames a picture or video inside the 9:16 output.
//   zoom: 1 = fills the frame exactly (cover), 2 = twice as close
//   cx, cy: centre of the view, as a fraction of the source (0..1)
export const DEFAULT_VIEW = { zoom: 1, cx: 0.5, cy: 0.5 };

// Returns the source rectangle to draw, in source pixels.
export function viewRect(srcW, srcH, outW, outH, view = DEFAULT_VIEW) {
  const cover = Math.max(outW / srcW, outH / srcH);
  const s = cover * Math.max(1, view.zoom || 1);
  const w = outW / s;
  const h = outH / s;
  const cx = clamp(view.cx * srcW, w / 2, srcW - w / 2);
  const cy = clamp(view.cy * srcH, h / 2, srcH - h / 2);
  return { sx: cx - w / 2, sy: cy - h / 2, sw: w, sh: h, scale: s, cx, cy };
}

// Pull the centre back inside the picture after a pan or zoom.
export function clampView(srcW, srcH, outW, outH, view) {
  const r = viewRect(srcW, srcH, outW, outH, view);
  return { zoom: Math.max(1, view.zoom), cx: r.cx / srcW, cy: r.cy / srcH };
}

export function clamp(v, lo, hi) {
  return lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v));
}

const ease = (t) => t * t * (3 - 2 * t) * 0.35 + t * 0.65; // gentle ease, mostly linear

// Zoom for a still at progress t (0..1) through its time on screen.
// `count` is how many photos share the day's second: the zoom is split
// between them, so 4 photos each move a quarter as far (same speed as one).
export function kenBurnsZoom(view, motion, amount, t, count = 1) {
  const z = view.zoom || 1;
  amount /= Math.max(1, count);
  if (motion === 'none' || !amount) return z;
  const e = ease(t);
  return motion === 'out' ? z * (1 + amount * (1 - e)) : z * (1 + amount * e);
}

export function drawSource(ctx, source, srcW, srcH, outW, outH, view) {
  const r = viewRect(srcW, srcH, outW, outH, view);
  ctx.drawImage(source, r.sx, r.sy, r.sw, r.sh, 0, 0, outW, outH);
}

// For a photos day: which photo is showing at time t (0..1 s), and how far through it.
export function photoAt(photos, t) {
  const n = photos.length;
  const i = Math.min(n - 1, Math.floor(t * n));
  return { index: i, progress: t * n - i };
}

export function fontString(o, px) {
  return `${o.weight || 400} ${px}px "${o.font}"`;
}

const loadedFonts = new Set();
export function loadFontStylesheet(fontName) {
  if (!fontName || loadedFonts.has(fontName)) return;
  const spec = FONTS.find(([name]) => name === fontName);
  if (!spec) return;
  loadedFonts.add(fontName);
  const [name, weights] = spec;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${name.replace(/ /g, '+')}:wght@${weights.join(';')}&display=swap`;
  document.head.append(link);
}

export function loadAllFontStylesheets() {
  const missing = FONTS.filter(([name]) => !loadedFonts.has(name));
  if (!missing.length) return;
  missing.forEach(([name]) => loadedFonts.add(name));
  const fam = missing.map(([name, weights]) =>
    `family=${name.replace(/ /g, '+')}:wght@${weights.join(';')}`).join('&');
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?${fam}&display=swap`;
  document.head.append(link);
}

export async function ensureFont(o) {
  loadFontStylesheet(o.font);
  try {
    await document.fonts.load(fontString(o, 48), 'AaBb0123');
  } catch {
    /* falls back to a system font */
  }
}

export function overlayText(o, key, startKey) {
  const text = formatTemplate(o.template, key, startKey);
  return o.uppercase ? text.toUpperCase() : text;
}

export function drawOverlay(ctx, o, key, startKey, outW, outH) {
  if (!o.visible) return;
  const text = overlayText(o, key, startKey);
  if (!text.trim()) return;
  const px = Math.round(o.size * outH);
  const lines = text.split('\n');
  ctx.save();
  ctx.font = fontString(o, px);
  ctx.textAlign = o.align || 'center';
  ctx.textBaseline = 'middle';
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${(o.letterSpacing || 0) * px}px`;
  const lh = px * (o.lineHeight || 1.15);
  const x = o.x * outW;
  const y0 = o.y * outH - ((lines.length - 1) * lh) / 2;

  if (o.backdrop) {
    const widths = lines.map((l) => ctx.measureText(l).width);
    const maxW = Math.max(...widths, px);
    const padX = px * 0.65;
    const padY = px * 0.36;
    const boxW = maxW + padX * 2;
    const boxH = lines.length * lh + padY * 1.5;
    let bx = x - boxW / 2;
    if (o.align === 'left') bx = x - padX;
    if (o.align === 'right') bx = x - maxW - padX;
    const by = y0 - lh / 2 - padY * 0.75;
    ctx.fillStyle = 'rgba(26, 24, 20, 0.54)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, boxW, boxH, Math.min(boxH / 2, px * 0.9));
    else ctx.rect(bx, by, boxW, boxH);
    ctx.fill();
  }

  ctx.fillStyle = o.color;
  if (o.shadow && !o.backdrop) {
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = px * 0.25;
    ctx.shadowOffsetY = px * 0.04;
  }
  lines.forEach((line, i) => ctx.fillText(line, x, y0 + i * lh));
  ctx.restore();
}

export function drawEmpty(ctx, outW, outH) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, outW, outH);
}
