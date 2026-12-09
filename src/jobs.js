// Background saving: heavy work (cutting a clip, preparing photos) runs one
// job at a time while you carry on, with a floating progress pill.
import { h, toast, errorToast, stripStack, keepAwake } from './ui.js';
import { logError } from './errors.js';

const queue = [];
const pending = new Map(); // dayKey -> { label, thumb }
let running = null;
let progress = 0;
let wakeRelease = null;

const label = h('span', { class: 'job-label' });
const pct = h('span', { class: 'job-pct' });
const bar = h('div', { class: 'job-bar-fill' });
const strip = h('div', { class: 'job-strip', role: 'status', 'aria-live': 'polite', hidden: true },
  h('div', { class: 'job-row' }, h('span', { class: 'job-spinner', 'aria-hidden': 'true' }), label, pct),
  h('div', { class: 'job-bar' }, bar),
);
stripStack().append(strip);

function render() {
  if (!running) { strip.hidden = true; return; }
  strip.hidden = false;
  const more = queue.length ? ` +${queue.length} more` : '';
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
  // Replace any not-yet-started job for the same day so we don't encode twice.
  const waitingIdx = queue.findIndex((q) => q.key === key);
  if (waitingIdx >= 0) queue[waitingIdx] = { key, label: text, run };
  else queue.push({ key, label: text, run });
  window.dispatchEvent(new CustomEvent('vd-jobs', { detail: { key, state: 'queued' } }));
  if (!running) next();
  else render();
}

async function next() {
  running = queue.shift() || null;
  progress = 0;
  render();
  if (!running) {
    wakeRelease?.();
    wakeRelease = null;
    return;
  }
  if (!wakeRelease) wakeRelease = await keepAwake();
  const job = running;
  let state = 'done';
  try {
    await job.run((p) => { progress = p; render(); });
    toast(`Saved ${job.label} ✓`);
  } catch (err) {
    state = 'failed';
    logError(err, { source: 'Day Save', context: { day: job.key, label: job.label } });
    toast(`Couldn't save ${job.label}: ${err?.message || err}`, { error: true, ms: 10000, log: false });
  } finally {
    const stillQueued = queue.some((q) => q.key === job.key);
    if (!stillQueued) {
      pending.delete(job.key);
      window.dispatchEvent(new CustomEvent('vd-jobs', { detail: { key: job.key, state } }));
    }
    next();
  }
}

// Closing the app mid-save would lose the work, so ask first.
window.addEventListener('beforeunload', (e) => {
  if (running || queue.length) { e.preventDefault(); e.returnValue = ''; }
});
