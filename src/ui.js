// Small DOM helpers: h() builds elements, plus toasts and a progress dialog.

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

export function toast(msg, { error = false, ms = 3500 } = {}) {
  const el = h('div', { class: `toast${error ? ' error' : ''}`, role: 'status' }, msg);
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

export function errorToast(err) {
  console.error(err);
  if (err?.name === 'AbortError') return;
  toast(err?.message || String(err), { error: true, ms: 6000 });
}

// A modal with a progress bar. Returns { update(fraction, text), close(), signal }.
export function progressDialog(title, { cancellable = false } = {}) {
  const ctrl = new AbortController();
  const bar = h('div', { class: 'bar-fill' });
  const text = h('p', { class: 'muted' }, '');
  const dlg = h('div', { class: 'modal' },
    h('div', { class: 'modal-card' },
      h('h3', {}, title),
      h('div', { class: 'bar' }, bar),
      text,
      cancellable && h('button', { class: 'btn', onclick: () => ctrl.abort() }, 'Cancel'),
    ),
  );
  document.body.append(dlg);
  return {
    signal: ctrl.signal,
    update(f, t) {
      if (f != null) bar.style.width = `${Math.round(Math.min(1, Math.max(0, f)) * 100)}%`;
      if (t != null) text.textContent = t;
    },
    close: () => dlg.remove(),
  };
}

export function confirmDialog(message, okLabel = 'OK') {
  return new Promise((resolve) => {
    const close = (v) => { dlg.remove(); resolve(v); };
    const dlg = h('div', { class: 'modal' },
      h('div', { class: 'modal-card' },
        h('p', {}, message),
        h('div', { class: 'row end' },
          h('button', { class: 'btn', onclick: () => close(false) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => close(true) }, okLabel),
        ),
      ),
    );
    document.body.append(dlg);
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
