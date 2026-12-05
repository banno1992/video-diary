// Date style: curated presets, visual font cards, readable tokens,
// quick position anchors, colour swatches, and live drag-with-snap preview.
import * as P from '../project.js';
import * as S from '../sync.js';
import { FONTS } from '../project.js';
import { appState } from '../state.js';
import { h, fill, toggleSwitch } from '../ui.js';
import { icon } from '../icons.js';
import { TOKENS, rangeKeys, todayKey, addDays, formatTemplate } from '../dates.js';
import { drawOverlay, drawSource, ensureFont, loadAllFontStylesheets } from '../compose.js';
import { loadDay } from '../render.js';
import { CanvasSink } from 'mediabunny';

const PW = 540, PH = 960;

const PRESETS = [
  {
    id: 'editorial', name: 'Editorial',
    patch: { template: '{Do} {MMMM} {YYYY}', font: 'Playfair Display', weight: 700, size: 0.045, x: 0.5, y: 0.89, align: 'center', color: '#ffffff', shadow: true, backdrop: false, uppercase: false, letterSpacing: 0 },
  },
  {
    id: 'milestone', name: 'Baby Milestone',
    patch: { template: '{Do} {MMM}\n{age}', font: 'Inter', weight: 700, size: 0.04, x: 0.5, y: 0.87, align: 'center', color: '#fffdf9', shadow: false, backdrop: true, uppercase: false, letterSpacing: 0 },
  },
  {
    id: 'mono', name: 'Minimal Mono',
    patch: { template: 'DAY {N} · {DD}.{MM}.{YY}', font: 'Space Mono', weight: 700, size: 0.03, x: 0.08, y: 0.91, align: 'left', color: '#f7ead9', shadow: true, backdrop: false, uppercase: true, letterSpacing: 0.04 },
  },
  {
    id: 'handwritten', name: 'Handwritten',
    patch: { template: '{ddd}, {Do} {MMMM}', font: 'Caveat', weight: 700, size: 0.056, x: 0.5, y: 0.14, align: 'center', color: '#ffffff', shadow: true, backdrop: false, uppercase: false, letterSpacing: 0 },
  },
  {
    id: 'cinema', name: 'Bold Cinema',
    patch: { template: '{MMMM} {D}', font: 'Bebas Neue', weight: 400, size: 0.062, x: 0.5, y: 0.9, align: 'center', color: '#ffffff', shadow: true, backdrop: false, uppercase: true, letterSpacing: 0.06 },
  },
];

const QUICK_TOKENS = [
  ['{Do}', 'Day'],
  ['{MMMM}', 'Month'],
  ['{MMM}', 'Short'],
  ['{YYYY}', 'Year'],
  ['{ddd}', 'Weekday'],
  ['Day {N}', 'Count'],
  ['{age}', 'Age'],
];

const SWATCHES = ['#ffffff', '#faf4eb', '#f2caa8', '#f2d06b', '#27241e'];

export async function designView() {
  // Load all 16 Google Fonts on demand when opening Date style.
  loadAllFontStylesheets();

  const project = P.get();
  const o = project.overlay;
  const { startDate, length } = project.settings;
  const keys = rangeKeys(startDate, length);
  const filled = keys.filter((k) => P.getDay(k));
  let sampleIdx = Math.max(0, filled.findLastIndex((k) => k <= todayKey()));
  let sampleKey = filled[sampleIdx] || addDays(startDate, 0);
  let background = null;
  let dragging = false;
  let showFinePos = false;
  let showAllTokens = false;

  const canvas = h('canvas', { width: PW, height: PH, class: 'preview-canvas design-canvas' });
  const ctx = canvas.getContext('2d');
  const sampleLabel = h('span', { class: 'muted small' }, sampleKey);

  // ---------- sage hero band ----------
  const visSwitch = toggleSwitch({
    checked: o.visible,
    dark: true,
    ariaLabel: 'Show date overlay',
    onchange: (on) => change({ visible: on }),
  });

  appState.setHero(
    h('div', { class: 'hero-row' },
      h('div', {},
        h('h2', { class: 'hero-title' }, 'Date style'),
        h('p', { class: 'hero-sub' }, 'Applies to every day in your film'),
      ),
      h('div', { class: 'row' },
        h('span', { class: 'hero-sub', style: { margin: 0 } }, 'Show'),
        visSwitch,
      ),
    ),
  );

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
    if (background) {
      drawSource(ctx, background.src, background.w, background.h, PW, PH, background.view);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, PH);
      g.addColorStop(0, '#c89a78');
      g.addColorStop(1, '#554759');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, PW, PH);
    }

    // Live safe-zone margins & centre snap guide while dragging
    if (dragging) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.34)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([8, 8]);
      ctx.strokeRect(PW * 0.06, PH * 0.09, PW * 0.88, PH * 0.82);
      ctx.setLineDash([]);
      if (Math.abs(o.x - 0.5) < 0.005) {
        ctx.strokeStyle = '#d4e6b5';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(PW / 2, 0);
        ctx.lineTo(PW / 2, PH);
        ctx.stroke();
      }
      ctx.restore();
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

  // Drag date directly on preview (with centre snap)
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    move(e);
  });
  canvas.addEventListener('pointermove', (e) => dragging && move(e));
  const stopDrag = () => {
    if (!dragging) return;
    dragging = false;
    draw();
  };
  canvas.addEventListener('pointerup', stopDrag);
  canvas.addEventListener('pointercancel', stopDrag);

  function move(e) {
    const r = canvas.getBoundingClientRect();
    const rawX = Math.max(0.05, Math.min(0.95, (e.clientX - r.left) / r.width));
    const rawY = Math.max(0.04, Math.min(0.96, (e.clientY - r.top) / r.height));
    const x = Math.abs(rawX - 0.5) < 0.025 ? 0.5 : +rawX.toFixed(3);
    const y = +rawY.toFixed(3);
    change({ x, y });
    xSlider.value = o.x;
    ySlider.value = o.y;
  }

  // ---------- controls ----------
  const sizeVal = h('strong', {}, `${Math.round(o.size * 1920)}px`);
  const sizeSlider = h('input', {
    type: 'range', min: 0.015, max: 0.14, step: 0.001, value: o.size, class: 'slider',
    oninput: (e) => {
      const v = Number(e.target.value);
      sizeVal.textContent = `${Math.round(v * 1920)}px`;
      change({ size: v });
    },
  });
  const xSlider = h('input', {
    type: 'range', min: 0.05, max: 0.95, step: 0.005, value: o.x, class: 'slider',
    oninput: (e) => change({ x: Number(e.target.value) }),
  });
  const ySlider = h('input', {
    type: 'range', min: 0.04, max: 0.96, step: 0.005, value: o.y, class: 'slider',
    oninput: (e) => change({ y: Number(e.target.value) }),
  });
  const spacingSlider = h('input', {
    type: 'range', min: -0.05, max: 0.4, step: 0.005, value: o.letterSpacing || 0, class: 'slider',
    oninput: (e) => change({ letterSpacing: Number(e.target.value) }),
  });
  const alignSel = h('select', {
    class: 'select-compact', value: o.align,
    onchange: (e) => change({ align: e.target.value }),
  }, h('option', { value: 'left' }, 'Left'), h('option', { value: 'center' }, 'Centre'), h('option', { value: 'right' }, 'Right'));

  const template = h('textarea', {
    class: 'pill-textarea', rows: 2, value: o.template,
    oninput: (e) => change({ template: e.target.value }),
  });

  const weightSel = h('select', {
    class: 'select-compact',
    'aria-label': 'Font weight',
    onchange: (e) => change({ weight: Number(e.target.value) }),
  });
  function fillWeights() {
    const ws = FONTS.find(([f]) => f === o.font)?.[1] || [400];
    if (!ws.includes(o.weight)) o.weight = ws.at(-1) >= 700 ? 700 : ws[0];
    fill(weightSel, ...ws.map((w) => h('option', { value: String(w) }, { 400: 'Regular', 700: 'Bold', 900: 'Black' }[w])));
    weightSel.value = String(o.weight);
  }
  fillWeights();

  const colorInput = h('input', {
    type: 'color', class: 'color-dot', value: o.color, title: 'Custom colour',
    oninput: (e) => { change({ color: e.target.value }); renderSwatches(); },
  });
  const backdropChk = h('input', { type: 'checkbox', checked: !!o.backdrop, onchange: (e) => change({ backdrop: e.target.checked }) });
  const shadowChk = h('input', { type: 'checkbox', checked: !!o.shadow, onchange: (e) => change({ shadow: e.target.checked }) });
  const capsChk = h('input', { type: 'checkbox', checked: !!o.uppercase, onchange: (e) => change({ uppercase: e.target.checked }) });

  const presetStrip = h('div', { class: 'h-strip' });
  const fontStrip = h('div', { class: 'h-strip' });
  const tokenHost = h('div', { class: 'stack-xs' });
  const swatchHost = h('div', { class: 'row' });
  const fineHost = h('div');

  function insertToken(t) {
    const s = template.selectionStart ?? template.value.length;
    const e = template.selectionEnd ?? s;
    const before = template.value.slice(0, s);
    const pad = before && !before.endsWith(' ') && !before.endsWith('\n') ? ' ' : '';
    template.value = before + pad + t + template.value.slice(e);
    change({ template: template.value });
  }

  function renderPresets() {
    fill(presetStrip, PRESETS.map((p) => {
      const active = o.font === p.patch.font && o.template === p.patch.template && !!o.backdrop === !!p.patch.backdrop;
      return h('button', {
        class: `preset-card${active ? ' active' : ''}`,
        onclick: async () => {
          Object.assign(o, p.patch);
          template.value = o.template;
          sizeSlider.value = o.size;
          sizeVal.textContent = `${Math.round(o.size * 1920)}px`;
          xSlider.value = o.x;
          ySlider.value = o.y;
          spacingSlider.value = o.letterSpacing || 0;
          alignSel.value = o.align;
          colorInput.value = o.color;
          backdropChk.checked = !!o.backdrop;
          shadowChk.checked = !!o.shadow;
          capsChk.checked = !!o.uppercase;
          fillWeights();
          await change({ ...p.patch });
          renderPresets();
          renderFonts();
          renderSwatches();
        },
      },
      h('span', { class: 'preset-name', style: { fontFamily: `"${p.patch.font}", serif` } }, p.name),
      h('span', { class: 'preset-sub' }, p.patch.font));
    }));
  }

  function renderFonts() {
    fill(fontStrip, FONTS.map(([f]) => {
      const active = o.font === f;
      return h('button', {
        class: `font-card${active ? ' active' : ''}`,
        onclick: async () => {
          o.font = f;
          fillWeights();
          await change({ font: f, weight: o.weight });
          renderFonts();
          renderPresets();
        },
      },
      h('span', { class: 'font-sample', style: { fontFamily: `"${f}", sans-serif` } }, 'Aa 12'),
      h('span', { class: 'font-label' }, f.split(' ')[0]));
    }));
  }

  function renderTokens() {
    fill(tokenHost,
      h('div', { class: 'chips' },
        QUICK_TOKENS.map(([tok, desc]) => h('button', {
          class: 'chip-readable',
          onclick: () => insertToken(tok),
        },
        h('strong', {}, formatTemplate(tok, sampleKey, startDate)),
        h('span', {}, desc))),
      ),
      h('div', { class: 'row between' },
        h('span', { class: 'muted small' }, 'Tap to insert · New line = 2nd line'),
        h('button', {
          class: 'link-btn small',
          onclick: () => { showAllTokens = !showAllTokens; renderTokens(); },
        }, showAllTokens ? 'Fewer codes' : 'All codes'),
      ),
      showAllTokens && h('div', { class: 'chips' },
        TOKENS.map(([t, help]) => h('button', {
          class: 'chip',
          title: help,
          onclick: () => insertToken(t),
        }, `${t} · ${formatTemplate(t, sampleKey, startDate)}`)),
      ),
    );
  }

  function renderSwatches() {
    fill(swatchHost,
      SWATCHES.map((hex) => h('button', {
        class: `swatch${o.color.toLowerCase() === hex ? ' active' : ''}`,
        style: { background: hex },
        'aria-label': `Colour ${hex}`,
        onclick: () => { colorInput.value = hex; change({ color: hex }); renderSwatches(); },
      })),
      colorInput,
    );
  }

  function renderFinePos() {
    if (!showFinePos) { fineHost.replaceChildren(); return; }
    fill(fineHost,
      h('div', { class: 'stack-sm', style: { paddingTop: '10px', borderTop: '1px solid var(--border)' } },
        h('label', { class: 'field' }, h('span', {}, 'Across'), xSlider),
        h('label', { class: 'field' }, h('span', {}, 'Down'), ySlider),
        h('label', { class: 'field' }, h('span', {}, 'Letter spacing'), spacingSlider),
        h('div', { class: 'row between' }, h('span', { class: 'small muted' }, 'Alignment'), alignSel),
      ),
    );
  }

  renderPresets();
  renderFonts();
  renderTokens();
  renderSwatches();
  renderFinePos();

  const anchors = [
    ['Top Left', 0.08, 0.12, 'left'], ['Top Centre', 0.5, 0.12, 'center'], ['Top Right', 0.92, 0.12, 'right'],
    ['Bot Left', 0.08, 0.9, 'left'], ['Bot Centre', 0.5, 0.9, 'center'], ['Bot Right', 0.92, 0.9, 'right'],
  ];

  const el = h('div', { class: 'design stack' },
    h('div', { class: 'stack-xs' },
      h('span', { class: 'section-kicker' }, 'Quick styles'),
      presetStrip,
    ),
    h('section', { class: 'editor' },
      h('div', { class: 'preview-wrap' },
        h('div', { class: 'preview-frame' }, canvas),
        h('div', { class: 'row center' },
          h('button', {
            class: 'btn small sand',
            'aria-label': 'Previous sample day',
            onclick: () => { if (!filled.length) return; sampleIdx = (sampleIdx - 1 + filled.length) % filled.length; sampleKey = filled[sampleIdx]; loadSample(); renderTokens(); },
          }, icon('chevLeft', 15)),
          sampleLabel,
          h('button', {
            class: 'btn small sand',
            'aria-label': 'Next sample day',
            onclick: () => { if (!filled.length) return; sampleIdx = (sampleIdx + 1) % filled.length; sampleKey = filled[sampleIdx]; loadSample(); renderTokens(); },
          }, icon('chevRight', 15)),
        ),
        h('p', { class: 'muted small center' }, 'Drag date on picture · Snaps to centre'),
      ),
      h('div', { class: 'controls stack' },
        h('div', { class: 'card stack-sm' },
          h('strong', { class: 'small' }, 'Wording'),
          template,
          tokenHost,
        ),
        h('div', { class: 'card stack-sm' },
          h('div', { class: 'row between' },
            h('strong', { class: 'small' }, 'Font & size'),
            weightSel,
          ),
          fontStrip,
          h('div', { class: 'row between' },
            h('span', { class: 'small muted' }, 'Size'),
            sizeVal,
          ),
          sizeSlider,
        ),
        h('div', { class: 'card stack-sm' },
          h('div', { class: 'row between' },
            h('strong', { class: 'small' }, 'Position & style'),
            h('button', {
              class: 'link-btn small',
              onclick: () => { showFinePos = !showFinePos; renderFinePos(); },
            }, 'Fine tune'),
          ),
          h('div', { class: 'anchor-grid' }, anchors.map(([lbl, x, y, align]) => h('button', {
            class: 'btn small sand',
            onclick: () => {
              xSlider.value = x;
              ySlider.value = y;
              alignSel.value = align;
              change({ x, y, align });
            },
          }, lbl))),
          h('hr', { class: 'hairline' }),
          h('div', { class: 'row between wrap' },
            swatchHost,
            h('div', { class: 'row wrap' },
              h('label', { class: 'check small' }, backdropChk, 'Pill backdrop'),
              h('label', { class: 'check small' }, shadowChk, 'Shadow'),
              h('label', { class: 'check small' }, capsChk, 'CAPS'),
            ),
          ),
          fineHost,
        ),
      ),
    ),
  );

  await ensureFont(o);
  loadSample();
  return {
    el,
    cleanup: () => {
      clearTimeout(saveTimer);
      if (changed) P.updateOverlay({});
    },
  };
}
