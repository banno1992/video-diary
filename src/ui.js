// Small DOM helpers: h() builds elements, plus queued toasts, toggle switches, and accessible dialogs.
import { logError } from './errors.js';

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false || k === 'value') continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...nodes(children));
  // set value last so <select> options exist first
  if (props && props.value != null) el.value = props.value;
  return el;
}

// Flattens children and drops null/false/0-length so conditionals are easy.
function nodes(children) {
  return children.flat(Infinity)
    .filter((c) => c != null && c !== false && c !== '')
    .map((c) => (c instanceof Node ? c : document.createTextNode(String(c))));
}

// Replace an element's contents, with the same rules as h().
export function fill(el, ...children) {
  el.replaceChildren(...nodes(children));
  return el;
}

// Olive toggle switch button (accessible role="switch").
export function toggleSwitch({ checked = false, onchange, ariaLabel = '', dark = false } = {}) {
  let state = !!checked;
  const btn = h('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': String(state),
    'aria-label': ariaLabel || undefined,
    class: `switch${state ? ' on' : ''}${dark ? ' on-sage' : ''}`,
    onclick: () => {
      state = !state;
      btn.classList.toggle('on', state);
      btn.setAttribute('aria-checked', String(state));
      onchange?.(state);
    },
  });
  btn.setChecked = (v) => {
    state = !!v;
    btn.classList.toggle('on', state);
    btn.setAttribute('aria-checked', String(state));
  };
  return btn;
}

// Separate normal and error toast slots so a routine "Added N items" or
// "Saved day ✓" toast never wipes out an active error message before it's read.
let activeToast = null;
let toastTimer = null;
let activeErrorToast = null;
let errorToastTimer = null;

export function toast(msg, { error = false, ms, log = true, source = 'Toast', context = null } = {}) {
  const duration = ms ?? (error ? 10000 : 3200);
  if (error) {
    if (log) logError(msg, { source, context });
    if (activeErrorToast) {
      activeErrorToast.remove();
      activeErrorToast = null;
    }
    clearTimeout(errorToastTimer);
    const dismiss = () => {
      clearTimeout(errorToastTimer);
      el.classList.remove('show');
      setTimeout(() => {
        if (activeErrorToast === el) activeErrorToast = null;
        el.remove();
      }, 260);
    };
    const el = h('div', { class: 'toast error', role: 'alert', 'aria-live': 'assertive' },
      h('span', { class: 'toast-msg' }, msg),
      h('button', {
        type: 'button',
        class: 'toast-act',
        onclick: () => {
          dismiss();
          location.hash = '#/settings?logs=1';
        },
      }, 'Log ›'),
      h('button', {
        type: 'button',
        class: 'toast-close',
        'aria-label': 'Dismiss error',
        onclick: dismiss,
      }, '✕'),
    );
    document.body.append(el);
    activeErrorToast = el;
    requestAnimationFrame(() => el.classList.add('show'));
    errorToastTimer = setTimeout(dismiss, duration);
    return;
  }

  if (activeToast) {
    activeToast.remove();
    activeToast = null;
  }
  clearTimeout(toastTimer);
  const el = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }, msg);
  document.body.append(el);
  activeToast = el;
  requestAnimationFrame(() => el.classList.add('show'));
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => {
      if (activeToast === el) activeToast = null;
      el.remove();
    }, 260);
  }, duration);
}

export function errorToast(err, opts = {}) {
  console.error(err);
  if (err?.name === 'AbortError') return;
  logError(err, { source: opts.source || 'App', context: opts.context || null });
  toast(err?.message || String(err), { error: true, ms: opts.ms ?? 10000, log: false });
}

// A modal with a progress bar (and optional live 9:16 preview thumbnail).
// Returns { update(fraction, text, previewSource), close(), signal }.
export function progressDialog(title, { cancellable = false, withPreview = false } = {}) {
  const ctrl = new AbortController();
  const bar = h('div', { class: 'bar-fill' });
  const text = h('p', { class: 'muted small' }, '');
  const thumb = withPreview ? h('canvas', { width: 54, height: 96, class: 'prog-thumb' }) : null;
  const thumbCtx = thumb ? thumb.getContext('2d') : null;
  const dlg = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-card' },
      h('div', { class: 'prog-head' },
        thumb,
        h('div', { class: 'prog-meta' }, h('h3', {}, title), text),
      ),
      h('div', { class: 'bar' }, bar),
      cancellable && h('button', { class: 'btn full', onclick: () => ctrl.abort() }, 'Cancel'),
    ),
  );
  document.body.append(dlg);
  return {
    signal: ctrl.signal,
    update(f, t, previewCanvas) {
      bar.parentElement.classList.toggle('indeterminate', f === null);
      if (f != null) bar.style.width = `${Math.round(Math.min(1, Math.max(0, f)) * 100)}%`;
      if (t != null) text.textContent = t;
      if (thumbCtx && previewCanvas) {
        thumbCtx.drawImage(previewCanvas, 0, 0, thumb.width, thumb.height);
      }
    },
    close: () => dlg.remove(),
  };
}

// Progress pills for background work (saves, imports) stack in one container
// floating at the top of the screen (see .strip-stack in styles.css).
let stack = null;
export function stripStack() {
  if (!stack) {
    stack = h('div', { class: 'strip-stack' });
    document.body.append(stack);
  }
  return stack;
}

// A non-blocking progress strip: same interface as progressDialog, but the
// app stays usable while it runs.
export function backgroundProgress(title) {
  const label = h('span', { class: 'job-label' }, title);
  const pct = h('span', { class: 'job-pct' });
  const bar = h('div', { class: 'job-bar-fill' });
  const barWrap = h('div', { class: 'job-bar' }, bar);
  const el = h('div', { class: 'job-strip', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'job-row' }, h('span', { class: 'job-spinner', 'aria-hidden': 'true' }), label, pct),
    barWrap,
  );
  stripStack().append(el);
  return {
    signal: new AbortController().signal,
    update(f, t) {
      barWrap.classList.toggle('indeterminate', f === null);
      if (f != null) {
        const v = Math.round(Math.min(1, Math.max(0, f)) * 100);
        bar.style.width = `${v}%`;
        pct.textContent = `${v}%`;
      } else pct.textContent = '';
      if (t != null) label.textContent = t ? `${title} ${t}` : title;
    },
    close: () => el.remove(),
  };
}

// Keep the screen from sleeping while long work runs (Android pauses web
// apps that are minimised or locked). Returns a release function.
export async function keepAwake() {
  let lock = null;
  const get = async () => { try { lock = await navigator.wakeLock?.request('screen'); } catch { /* not allowed */ } };
  const again = () => { if (document.visibilityState === 'visible' && lock?.released !== false) get(); };
  await get();
  document.addEventListener('visibilitychange', again);
  return () => { document.removeEventListener('visibilitychange', again); lock?.release?.().catch(() => {}); };
}

// Android hands picked files back only once it has downloaded them (e.g. from
// Google Drive), which can take a while with nothing on screen. When the app
// comes back into view after a file picker and no files have arrived yet, show
// a "getting your files" dialog until they do (or the picker is cancelled).
export function watchPicker(input, title = 'Getting files') {
  let armed = false, dlg = null, timer = 0, giveUp = 0;
  const done = () => { armed = false; clearTimeout(timer); clearTimeout(giveUp); dlg?.close(); dlg = null; };
  const back = () => {
    if (!input.isConnected) { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); return; }
    if (!armed || dlg || document.visibilityState !== 'visible') return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!armed || dlg) return;
      // A pill at the top, so the app stays usable while the phone fetches.
      dlg = backgroundProgress(title);
      dlg.update(null, '');
      giveUp = setTimeout(done, 10 * 60 * 1000); // in case Android never reports back
    }, 350);
  };
  input.addEventListener('click', () => { armed = true; });
  input.addEventListener('change', done);
  input.addEventListener('cancel', done);
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', back);
  return input;
}

export function confirmDialog(message, okLabel = 'OK', { danger = false, title = null, cancelLabel = 'Cancel', altLabel = null } = {}) {
  return new Promise((resolve) => {
    const close = (v) => {
      window.removeEventListener('keydown', onKey);
      dlg.remove();
      resolve(v);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(false); };
    window.addEventListener('keydown', onKey);
    const dlg = h('div', {
      class: 'modal',
      role: 'dialog',
      'aria-modal': 'true',
      onclick: (e) => { if (e.target === dlg) close(false); },
    },
    h('div', { class: 'modal-card' },
      title && h('h3', {}, title),
      h('p', { class: 'modal-msg' }, message),
      h('div', { class: 'row end wrap' },
        h('button', { class: 'btn', onclick: () => close(false) }, cancelLabel),
        altLabel && h('button', { class: 'btn danger-soft', onclick: () => close('alt') }, altLabel),
        h('button', { class: `btn ${danger ? 'danger-solid' : 'primary'}`, onclick: () => close(true) }, okLabel),
      ),
    ));
    document.body.append(dlg);
  });
}

// Ask for a day. Resolves to 'YYYY-MM-DD', or null if cancelled.
export function dateDialog(message, { title = 'Set date', value = '', okLabel = 'Set date', image = null } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'date', class: 'pill-input date-dlg-input', value, max: new Date().toISOString().slice(0, 10) });
    const close = (v) => { window.removeEventListener('keydown', onKey); dlg.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    window.addEventListener('keydown', onKey);
    const dlg = h('div', {
      class: 'modal', role: 'dialog', 'aria-modal': 'true',
      onclick: (e) => { if (e.target === dlg) close(null); },
    },
    h('div', { class: 'modal-card' },
      h('h3', {}, title),
      image && h('img', { class: 'date-dlg-img', src: image, alt: '' }),
      message && h('p', { class: 'modal-msg' }, message),
      input,
      h('div', { class: 'row end wrap', style: { marginTop: '14px' } },
        h('button', { class: 'btn', onclick: () => close(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => close(/^\d{4}-\d\d-\d\d$/.test(input.value) ? input.value : null) }, okLabel),
      ),
    ));
    document.body.append(dlg);
    input.focus();
  });
}

export function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

export function fmtBytes(b) {
  if (b > 1e9) return `${(b / 1e9).toFixed(1)} GB`;
  if (b > 1e6) return `${(b / 1e6).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(b / 1e3))} KB`;
}

export function objectUrl(blob) {
  const url = URL.createObjectURL(blob);
  urls.push(url);
  return url;
}
const urls = [];
// Free blob URLs when the screen changes.
export function releaseUrls() {
  while (urls.length) URL.revokeObjectURL(urls.pop());
}

export function downloadBlob(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
}
