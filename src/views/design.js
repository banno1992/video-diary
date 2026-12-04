// Date style: font, size, position, colour and wording of the date.
import * as P from '../project.js';
import * as S from '../sync.js';
import { FONTS } from '../project.js';
import { h, fill } from '../ui.js';
import { TOKENS, rangeKeys, todayKey, addDays } from '../dates.js';
import { drawOverlay, drawSource, ensureFont } from '../compose.js';
import { loadDay } from '../render.js';
import { CanvasSink } from 'mediabunny';

const PW = 540, PH = 960;

export async function designView() {
  const project = P.get();
  const o = project.overlay;
  const { startDate, length } = project.settings;
  const keys = rangeKeys(startDate, length);
  const filled = keys.filter((k) => P.getDay(k));
  let sampleIdx = Math.max(0, filled.findLastIndex((k) => k <= todayKey()));
  let sampleKey = filled[sampleIdx] || startDate;
  let background = null; // canvas or bitmap for the sample day

  const canvas = h('canvas', { width: PW, height: PH, class: 'preview-canvas' });
  const ctx = canvas.getContext('2d');

  async function loadSample() {
    background = null;
    const day = P.getDay(sampleKey);
    if (day) {
      try {
        const loaded = await loadDay(day, S.assetBlob, { audio: false });
        if (loaded?.kind === 'clip') {
          const sink = new CanvasSink(await loaded.input.getPrimaryVideoTrack());
          const wc = await sink.getCanvas(loaded.first + 0.5);
          background = { src: wc.canvas, w: wc.canvas.width, h: wc.canvas.height, view: day.clip.view };
        } else if (loaded?.kind === 'photos') {
          const b = loaded.bitmaps[0];
          background = { src: b, w: b.width, h: b.height, view: day.photos[0].view };
        }
      } catch { /* not available on this device yet */ }
    }
    sampleLabel.textContent = sampleKey;
    draw();
  }

  function draw() {
    if (background) drawSource(ctx, background.src, background.w, background.h, PW, PH, background.view);
    else {
      const g = ctx.createLinearGradient(0, 0, 0, PH);
      g.addColorStop(0, '#9bb7d4');
      g.addColorStop(1, '#e8c7b8');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, PW, PH);
    }
    drawOverlay(ctx, o, sampleKey, startDate, PW, PH);
  }

  let saveTimer = null;
  let changed = false;
  async function change(patch) {
    changed = true;
    Object.assign(o, patch);
    if ('font' in patch || 'weight' in patch) await ensureFont(o);
    draw();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => P.updateOverlay({}), 400);
  }

  // drag the text around the picture
  let dragging = false;
  canvas.addEventListener('pointerdown', (e) => { dragging = true; canvas.setPointerCapture(e.pointerId); move(e); });
  canvas.addEventListener('pointermove', (e) => dragging && move(e));
  canvas.addEventListener('pointerup', () => (dragging = false));
  function move(e) {
    const r = canvas.getBoundingClientRect();
    const snap = (v) => (Math.abs(v - 0.5) < 0.02 ? 0.5 : v);
    change({ x: snap(+((e.clientX - r.left) / r.width).toFixed(3)), y: +((e.clientY - r.top) / r.height).toFixed(3) });
    xSlider.value = o.x;
    ySlider.value = o.y;
  }

  const sampleLabel = h('span', { class: 'muted small' });
  const slider = (prop, min, max, step) => h('input', {
    type: 'range', min, max, step, value: o[prop], class: 'slider',
    oninput: (e) => change({ [prop]: Number(e.target.value) }),
  });
  const xSlider = slider('x', 0.05, 0.95, 0.005);
  const ySlider = slider('y', 0.03, 0.97, 0.005);
  const template = h('textarea', {
    class: 'input', rows: 2, value: o.template,
    oninput: (e) => change({ template: e.target.value }),
  });
  const weightSel = h('select', { class: 'input', onchange: (e) => change({ weight: Number(e.target.value) }) });
  function fillWeights() {
    const ws = FONTS.find(([f]) => f === o.font)?.[1] || [400];
    if (!ws.includes(o.weight)) o.weight = ws.at(-1) >= 700 ? 700 : ws[0];
    fill(weightSel, ...ws.map((w) => h('option', { value: String(w) }, { 400: 'Regular', 700: 'Bold', 900: 'Black' }[w])));
    weightSel.value = String(o.weight);
  }
  fillWeights();

  const field = (label, ...ctrl) => h('label', { class: 'field' }, h('span', {}, label), ...ctrl);

  const el = h('div', { class: 'design pad' },
    h('h2', {}, 'Date style'),
    h('section', { class: 'editor' },
      h('div', { class: 'preview-wrap' }, canvas,
        h('div', { class: 'row center' },
          h('button', { class: 'btn small', onclick: () => { if (!filled.length) return; sampleIdx = (sampleIdx - 1 + filled.length) % filled.length; sampleKey = filled[sampleIdx]; loadSample(); } }, '‹'),
          sampleLabel,
          h('button', { class: 'btn small', onclick: () => { if (!filled.length) return; sampleIdx = (sampleIdx + 1) % filled.length; sampleKey = filled[sampleIdx]; loadSample(); } }, '›')),
        h('p', { class: 'muted small center' }, 'Drag on the picture to move the date.')),
      h('div', { class: 'controls' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: o.visible, onchange: (e) => change({ visible: e.target.checked }) }), 'Show the date'),
        field('Wording', template,
          h('div', { class: 'chips' }, TOKENS.map(([t, help]) => h('button', {
            class: 'chip', title: help,
            onclick: () => {
              const s = template.selectionStart ?? template.value.length;
              template.value = template.value.slice(0, s) + t + template.value.slice(template.selectionEnd ?? s);
              change({ template: template.value });
            },
          }, t))),
          h('p', { class: 'muted small' }, 'Tap a code to add it. New line = second line of text. e.g. "Day {N}" or "{age}".')),
        field('Font',
          h('select', {
            class: 'input', value: o.font,
            onchange: (e) => { o.font = e.target.value; fillWeights(); change({ font: o.font, weight: o.weight }); },
          }, FONTS.map(([f]) => h('option', { value: f, style: { fontFamily: `"${f}"` } }, f))),
          weightSel),
        field('Size', slider('size', 0.015, 0.15, 0.001)),
        field('Across', xSlider),
        field('Down', ySlider),
        field('Align', h('select', { class: 'input', value: o.align, onchange: (e) => change({ align: e.target.value }) },
          h('option', { value: 'left' }, 'Left'), h('option', { value: 'center' }, 'Centre'), h('option', { value: 'right' }, 'Right'))),
        field('Letter spacing', slider('letterSpacing', -0.05, 0.5, 0.005)),
        h('div', { class: 'row wrap' },
          field('Colour', h('input', { type: 'color', class: 'color', value: o.color, oninput: (e) => change({ color: e.target.value }) })),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: o.shadow, onchange: (e) => change({ shadow: e.target.checked }) }), 'Shadow'),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: o.uppercase, onchange: (e) => change({ uppercase: e.target.checked }) }), 'CAPITALS')),
        h('hr'),
        field(`Photo zoom amount (${Math.round(project.settings.kenBurns * 100)}%)`, h('input', {
          type: 'range', min: 0, max: 0.25, step: 0.01, value: project.settings.kenBurns, class: 'slider',
          onchange: (e) => { P.updateSettings({ kenBurns: Number(e.target.value) }); e.target.previousSibling.textContent = `Photo zoom amount (${Math.round(e.target.value * 100)}%)`; },
        })),
      ),
    ),
  );
  await ensureFont(o);
  if (!filled.length) sampleKey = addDays(startDate, 0);
  loadSample();
  return { el, cleanup: () => { clearTimeout(saveTimer); if (changed) P.updateOverlay({}); } };
}
