// Auto-fill: puts waiting inbox items straight into empty days, so files you
// have already picked (e.g. ones named by date) don't need each day opened.
//  - A day with a video gets its first video, cut at the best moment.
//  - A day with only photos gets up to 4 of them, in order, with the slow zoom.
// Each day goes through the background save queue (jobs.js), exactly like
// pressing Save in the day editor. Anything can be changed afterwards.
import * as P from './project.js';
import * as M from './media.js';
import * as J from './jobs.js';
import { addDays, fromKey, monthName } from './dates.js';
import { DEFAULT_VIEW, drawSource } from './compose.js';
import { momentsFor, loadStrip } from './moments.js';

const MAX_PHOTOS = 4;
const shortDay = (k) => { const d = fromKey(k); return `${d.getDate()} ${monthName(d.getMonth(), true)}`; };

function usedIds() {
  const used = new Set();
  for (const d of Object.values(P.get().days)) {
    if (d.deleted) continue;
    if (d.clip?.sourceId) used.add(d.clip.sourceId);
    for (const p of d.photos || []) if (p.sourceId) used.add(p.sourceId);
  }
  return used;
}

async function thumbOf(blobOrBitmap) {
  const bmp = blobOrBitmap instanceof Blob ? await createImageBitmap(blobOrBitmap) : blobOrBitmap;
  const t = await M.makeDayThumb((c, w, h) => drawSource(c, bmp, bmp.width, bmp.height, w, h, DEFAULT_VIEW));
  if (blobOrBitmap instanceof Blob) bmp.close();
  return t;
}

/**
 * Which empty days could be filled, and with what. `onlyIds` limits it to
 * those inbox items (e.g. what was just imported). Returns [{ key, kind, items }].
 */
export async function planAutofill({ onlyIds = null } = {}) {
  const s = P.get().settings;
  if (!s.startDate) return [];
  const first = s.startDate, last = addDays(s.startDate, s.length - 1);
  const used = usedIds();
  const byDay = new Map();
  for (const it of await M.datedInboxItems()) {
    if (used.has(it.id) || (onlyIds && !onlyIds.has(it.id))) continue;
    if (it.dayKey < first || it.dayKey > last || P.getDay(it.dayKey) || J.isPending(it.dayKey)) continue;
    if (!byDay.has(it.dayKey)) byDay.set(it.dayKey, []);
    byDay.get(it.dayKey).push(it);
  }
  const plan = [];
  for (const [key, its] of [...byDay].sort(([a], [b]) => (a < b ? -1 : 1))) {
    its.sort((a, b) => a.takenAt - b.takenAt);
    // A Live/Motion photo's video counts as a video, but plain videos come first.
    const videos = its.filter((i) => i.kind === 'video').sort((a, b) => (a.live - b.live) || (a.takenAt - b.takenAt));
    if (videos.length) plan.push({ key, kind: 'clip', items: [videos[0]] });
    else plan.push({ key, kind: 'photos', items: its.filter((i) => i.kind === 'photo').slice(0, MAX_PHOTOS) });
  }
  return plan.filter((p) => p.items.length);
}

/** Queues every planned day for saving in the background. Returns how many. */
export async function runAutofill(plan) {
  const { width: outW, height: outH } = P.get().settings;
  let n = 0;
  for (const { key, kind, items } of plan) {
    if (P.getDay(key) || J.isPending(key)) continue;
    const label = shortDay(key);
    const thumb = await thumbOf(items[0].thumb).catch(() => null);
    if (kind === 'clip') {
      const item = items[0];
      J.enqueue({
        key, label, thumb,
        run: async (onProgress) => {
          if (P.getDay(key)) return; // filled by hand in the meantime
          const m = await momentsFor(item, { onProgress: (p) => onProgress(p * 0.5) }).catch(() => null);
          if (P.getDay(key)) return;
          const start = m?.moments?.[0]?.t ?? 0;
          const cut = await M.cutClip(item.blob, start, { outW, outH, onProgress: (p) => onProgress(0.5 + p * 0.5) });
          // a thumbnail from the chosen second, if the filmstrip stills are saved
          let dayThumb = thumb;
          const strip = await loadStrip(item.id).catch(() => null);
          if (strip?.frames?.length) {
            const f = strip.frames.reduce((a, b) => (Math.abs(b.t - start) < Math.abs(a.t - start) ? b : a));
            dayThumb = await thumbOf(f.bmp).catch(() => thumb);
            for (const x of strip.frames) x.bmp.close();
          }
          if (P.getDay(key)) return;
          const mediaId = M.uid();
          await M.putAssetBlob(mediaId, cut.blob);
          P.addMedia({ id: mediaId, kind: 'clip', name: `${key}_clip_${mediaId}.mp4`, mime: 'video/mp4', width: cut.width, height: cut.height, duration: 1, hasAudio: cut.hasAudio });
          await P.setDay(key, {
            kind: 'clip',
            clip: { view: { ...DEFAULT_VIEW }, audio: true, sourceId: item.id, start, mediaId },
            thumb: dayThumb,
          });
        },
      });
    } else {
      J.enqueue({
        key, label, thumb,
        run: async (onProgress) => {
          if (P.getDay(key)) return;
          const preparedList = [];
          for (let i = 0; i < items.length; i++) {
            if (P.getDay(key)) return;
            onProgress(i / items.length);
            const prepared = await M.preparePhoto(items[i].blob);
            preparedList.push({ prepared, sourceId: items[i].id });
          }
          onProgress(1);
          if (P.getDay(key)) return;
          const photos = [];
          for (const { prepared, sourceId } of preparedList) {
            const mediaId = M.uid();
            await M.putAssetBlob(mediaId, prepared.blob);
            P.addMedia({ id: mediaId, kind: 'photo', name: `${key}_photo_${mediaId}.jpg`, mime: 'image/jpeg', width: prepared.width, height: prepared.height });
            photos.push({ mediaId, view: { ...DEFAULT_VIEW }, motion: 'in', sourceId });
          }
          await P.setDay(key, { kind: 'photos', photos, thumb });
        },
      });
    }
    n++;
  }
  return n;
}
