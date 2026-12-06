// Background saving: heavy work (cutting a clip, preparing photos) runs one
// job at a time while you carry on, with a thin progress strip at the bottom.
import { h, toast, errorToast } from './ui.js';

const queue = [];
const pending = new Map(); // dayKey -> { label, thumb }
let running = null;
let progress = 0;

const label = h('span', { class: 'job-label' });
const pct = h('span', { class: 'job-pct' });
const bar = h('div', { class: 'job-bar-fill' });
const strip = h('div', { class: 'job-strip', role: 'status', 'aria-live': 'polite', hidden: true },
  h('div', { class: 'job-row' }, h('span', { class: 'job-spinner', 'aria-hidden': 'true' }), label, pct),
  h('div', { class: 'job-bar' }, bar),
);
document.body.append(strip);

function render() {
  document.body.classList.toggle('jobs-active', !!running);
  if (!running) { strip.hidden = true; return; }
  strip.hidden = false;
  const more = queue.length ? ` · ${queue.length} more waiting` : '';
  label.textContent = `Saving ${running.label}${more}`;
  pct.textContent = `${Math.round(progress * 100)}%`;
  bar.style.width = `${Math.round(progress * 100)}%`;
}

export function isPending(key) {
  return pending.has(key);
}

export function pendingDays() {
  return pending;
}

/**
 * Queue work for a day. `run(onProgress)` does the heavy lifting and saves
 * the day when finished. The day shows as "saving" until then.
 */
export function enqueue({ key, label: text, thumb, run }) {
  pending.set(key, { label: text, thumb });
  queue.push({ key, label: text, run });
  window.dispatchEvent(new CustomEvent('vd-jobs', { detail: { key, state: 'queued' } }));
  if (!running) next();
  else render();
}

async function next() {
  running = queue.shift() || null;
  progress = 0;
  render();
  if (!running) return;
  const job = running;
  try {
    await job.run((p) => { progress = p; render(); });
    toast(`Saved ${job.label} ✓`);
    window.dispatchEvent(new CustomEvent('vd-jobs', { detail: { key: job.key, state: 'done' } }));
  } catch (err) {
    errorToast(new Error(`Couldn't save ${job.label}: ${err.message || err}`));
    window.dispatchEvent(new CustomEvent('vd-jobs', { detail: { key: job.key, state: 'failed' } }));
  } finally {
    pending.delete(job.key);
    next();
  }
}

// Closing the app mid-save would lose the work, so ask first.
window.addEventListener('beforeunload', (e) => {
  if (running || queue.length) { e.preventDefault(); e.returnValue = ''; }
});
