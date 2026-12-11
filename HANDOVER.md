# Handover Notes — Sage & Linen UX/UI Redesign

This document summarizes the UX, UI, and visual redesign applied to **Video Diary** so future work (especially Google Sign-in & Google Drive backup) integrates cleanly without regressions.

---

## 1. Visual System & App Shell

- **Theme**: Warm **Sage Olive & Linen Cream** palette defined in `src/styles.css` (`:root`):
  - `--sage: #839562`, `--sage-dark: #6b7d4b`, `--sage-deep: #556639`, `--sage-tint: rgba(131, 149, 98, 0.15)`
  - `--cream: #faf4eb` (main sheet), `--paper: #fffdf9` (cards/nav), `--sand: #f1e8da` (secondary surfaces)
  - `--ink: #27241e`, `--muted: #7c7568`
  - Status accents: `--apricot: #e6924f` (waiting/today), `--lavender: #8463cc` (status pill), `--danger: #c9524c`
- **PWA Chrome**:
  - `index.html` `<meta name="theme-color">` and `public/manifest.webmanifest` `theme_color` updated to `#839562`; `background_color` updated to `#faf4eb`.
  - `public/sw.js` cache bumped from `video-diary-v1` → `video-diary-v2` so installed PWAs refresh cleanly.
- **Two-Tone Shell (`src/main.js`)**:
  - `#app` consists of `.topbar` (sage), `#hero.sage-hero` (per-view hero populated via `appState.setHero(...)`), `#sheet.sheet` (curved cream sheet `border-radius: 28px 28px 0 0` wrapping `#view`), and `.bottomnav` (mobile only; replaced by `.desknav` top pill bar at `≥ 860px`).
  - When `!P.isSetUp()` (first-run Welcome screen), `#app.is-welcome` hides the header/hero/nav so the full linen cream onboarding screen fills the viewport.
  - Views may return `{ el, fab, cleanup }` (the optional `fab` element is mounted on `#sheet` and cleaned up automatically on route change).

---

## 2. New & Modified Files

| File | Summary of Changes |
| --- | --- |
| `src/icons.js` *(new)* | Inline SVG icon library (`icon(name, size, cls)`) replacing raw Unicode symbols across nav, buttons, and badges. |
| `src/views/watch.js` *(new)* | Instant in-app **Watch Diary** keepsake player modal (`openWatchModal({ keys, title })`) playing saved 1s clips & Ken Burns photo days back-to-back on a 9:16 canvas without needing an MP4 render. |
| `src/styles.css` | Complete Sage & Linen responsive stylesheet (CSS Grid 2-col desktop months, dark gradient cell scrims, pill-outlined inputs, olive toggle switches, desktop top pill nav, bottom sheets, Watch modal). |
| `src/ui.js` | Single non-overlapping toast slot, `toggleSwitch()` helper, accessible `confirmDialog()` (Escape/backdrop close + optional 3rd action via `altLabel`), and `progressDialog(..., { withPreview: true })` for live frame previews. |
| `src/state.js` | Tracks `waitingCount` (unassigned inbox items for nav badges), `badges[]` (mobile + desktop), `setHero`, `setBrandTitle`, `beforeRoute` (unsaved-edit route guard), `lastEditedDay` (preserves calendar focus when backfilling), and `installPrompt` (`beforeinstallprompt`). |
| `src/project.js` | Backward-compatible defaults added in `defaultProject()`: `settings.title` (`'Video Diary'`) and `overlay.backdrop` (`false`). Existing IndexedDB/Drive projects merge cleanly in `P.load()`. |
| `src/compose.js` | Supports `o.backdrop` (soft dark pill behind overlay text) and lazy Google Font loading (`loadFontStylesheet` on startup; `loadAllFontStylesheets` only when opening Date Style). |
| `src/main.js` | New Sage & Linen shell, `routeSeq` guard against concurrent async route renders, `appState.beforeRoute` unsaved-edit check, honest **Sync status pill** (`Local only` / `Unsaved` / `Syncing…` / `Backed up`), and `beforeinstallprompt` capture. |
| `src/scrubber.js` | 36px minimum touch target, sage grab handles, floating timestamp drag tooltip, `setSuggested(t)` pin marker, and `setAudioLevels(bins)` bottom waveform bars. |
| `src/suggest.js` | Backward-compatible optional 5th argument `{ onAudioLevels }` to forward normalized audio loudness bins to the scrubber. |
| `src/render.js` | Passes current `OffscreenCanvas` as optional 4th argument to `onProgress(done, total, eta, canvas)` for the live render preview thumbnail. |
| `src/views/calendar.js` | Editorial Welcome setup screen (with diary name + pre-filled today start date), sage hero with **Watch** button & month-jump pills, Today/Waiting banner card, per-month Watch button & counts, CSS Grid months, cell scrims, and floating olive `+` FAB. |
| `src/views/day.js` | Compact empty-day card (keeps clips above the fold), tap-to-play preview + bottom loop bar + rule-of-thirds framing guides, auto-loop on scrubber release, collapsible fine-tune steps, thumbnail multi-photo strip with left/right reorder, olive sound toggle, framing reset, dynamic `Save & next (<date>)` label, bottom-sheet "Other days" picker, desktop drag-and-drop, `?pick=` replace confirmation, and in-app unsaved-changes guard. |
| `src/views/inbox.js` | Segmented `Waiting / All / Used` filter tabs, one-tap `Clear N used` cleanup, dismissible tip banner (`localStorage.hideInboxTip`), desktop drag-and-drop, and warm card grouping. |
| `src/views/design.js` | Calls `loadAllFontStylesheets()`, adds 5 one-tap style presets, visual font cards, human-readable token chips, 6 quick position anchors, colour swatches + `Pill backdrop` toggle, and live centre-snap + safe-zone drag guides. |
| `src/views/export.js` | One-tap date range preset chips, structured list-row card with olive switches, live preview frame in render progress modal, fixed video Blob URL leak (now uses `objectUrl(blob)`), diary title slug in export filenames, and collapsible After Effects accordion. |
| `src/views/settings.js` | Diary title, dates, and Photo zoom amount (`kenBurns`, moved here from Date Style), preserved Google Drive backup section, live IndexedDB storage breakdown bar (`1s Clips` / `Photos` / `Inbox`), and smart PWA Install card (hidden when already installed; uses `installPrompt` when available). |

---

## 3. Integration Hooks for Upcoming Google Sign-In & Drive Backup

No changes were made to `src/google.js`, `src/sync.js`, `src/config.js`, `src/db.js`, or `src/ae.js`. All Google/Drive UI hooks remain intact and ready:

1. **Topbar Sync Status Pill (`src/main.js` — `updateSyncStatus()` & `runSync()`)**:
   - Checks `G.isConfigured()`, `G.isSignedIn()`, `S.isDirty()`, and `S.lastSync()`.
   - Displays `Local only` when `!G.isConfigured()`, `Unsaved` (warm apricot) when dirty or never synced, `Syncing…` while active, and `Backed up` when synced.
   - Tapping calls `runSync(true)` (or directs to `#/settings` if unconfigured).
2. **Settings Google Drive Card (`src/views/settings.js`)**:
   - Reads `GOOGLE_CLIENT_ID` from `src/config.js` (shows Client ID input only when `GOOGLE_CLIENT_ID` is empty).
   - Displays status badge (`Connected` / `Ready to sync` / `Not configured`), `Sync now`, `Sign out`, and the `autoSync` toggle (`localStorage.autoSync`).
3. **Inbox & Export Drive Hooks**:
   - `src/views/inbox.js` (`importButtons`) shows the `Google Photos` button automatically whenever `G.isConfigured()` is true.
   - `src/views/export.js` shows the unbacked-media reminder and `Save to Google Drive` button automatically whenever `G.isConfigured()` is true.
4. **Sync Schema Compatibility**:
   - New fields `settings.title` and `overlay.backdrop` live inside `project.settings` and `project.overlay`, so `P.merge(local, remote)` syncs them automatically with zero changes needed in `sync.js`.

---

## 4. Verification Performed

- `npm run build` passes cleanly (`dist/` generated in ~1.1s).
- Verified live production bundle (`vite preview`) in headless Chrome at both mobile (`390×844`) and desktop (`1180×820`) viewports across Welcome, Calendar, Day Editor, Inbox, Date Style, Export, and Settings with zero console errors or warnings.

---

## 5. Seamless preview loop (Claude, 6 Dec 2026)

- `src/loopcache.js` *(new)*: `buildLoop(blob, start, { len })` decodes the chosen second (frames as ImageBitmaps capped near 540×960, plus an AudioBuffer with tiny edge fades) into memory. `startLoopAudio(loop, muted)` plays the sound on repeat and gives `position()` for the pictures (audio clock when running, `performance.now()` otherwise).
- `src/views/day.js`: `ensureLoop()` builds the loop when playback starts; the `<video>` element plays only until the loop is ready, then `frame()` draws from memory. `dropLoop()` frees it when the start changes, a new video loads, or the screen closes. Video frames are no longer cleared to black while the `<video>` element is seeking.
- Saved clips (`isCut`) now load with `start: 0` (the cut file begins at 0); saving keeps the original `clip.start`.
- If you change playback in `day.js`, keep `stopPlay()` stopping `loopPlayer` and keep `dropLoop()` in `cleanup`.

## 6. Background saving (Claude, 6 Dec 2026)

- `src/jobs.js` *(new)*: a one-at-a-time queue. `enqueue({ key, label, thumb, run })`, `isPending(key)`, `pendingDays()`. Shows a progress strip above the bottom nav, adds `body.jobs-active` (lifts toasts and `.sheet-fab`), fires `vd-jobs` events (`queued` / `done` / `failed`), and warns before closing the app mid-save.
- `src/views/day.js` `save()`: thumbnail and framing are captured straight away; cutting the clip / preparing photos runs in the background job, which calls `P.setDay` when finished. **Save** now returns to the calendar; **Save & next** moves on immediately. The unsaved-changes guard calls `save({ navigate: false })`. Opening a day that is still saving shows a short "Saving…" card that reopens the day by itself.
- `src/views/calendar.js`: cells have `data-key`; a pending day shows its thumbnail with a small spinner (`.cell.saving`), updated in place on `vd-jobs`.

## 7. Share progress (Claude, 6 Dec 2026)

- `public/sw.js`: the share-target POST now redirects straight away to `./?shared=<id>#/inbox`, and the upload is read in `event.waitUntil(receiveShare(req, id))`. Bytes are counted through a `TransformStream`; status goes to IndexedDB `kv` key `share:<id>` and is broadcast to pages as `share-progress` / `share-done` / `share-failed`. Cache name bumped to `video-diary-v3`.
- `src/main.js`: `start()` routes first, then `handleShare()` shows a "Receiving from Google Photos" progress dialog (`waitForShare`) before `receiveShared()` adds the files. The old `?shared=1` link still works.

## 8. Fine-tune keeps looping (Claude, 6 Dec 2026)

- `src/views/day.js`: `seekTo()` no longer stops playback; if playing it restarts from the new start. The fine-tune buttons also start playback when paused. `ensureLoop()` waits 250 ms so quick taps don't each decode a loop. While the in-memory loop is being built, `frame()` restarts the `<video>` element if the browser paused it (end of file or an interrupted `play()`).

## 9. Mislabelled .HEIC photos + inbox refresh after sharing (Claude, 6 Dec 2026)

- `src/media.js`: `readablePhoto()` checks a photo's first bytes (`sniffImageType`) instead of trusting its name. Google Photos can hand over a JPEG still named `IMG_xxxx.HEIC`; that used to go to the HEIC decoder and fail with "HEIF image not found". Only real HEIF data is converted now; other files just get their true type and extension.
- `src/main.js` `handleShare()`: if the app is already on the target screen (usually the inbox, which opens while files arrive), it calls `route()` so the list redraws with the new items.

## 10. Skip duplicate imports (Claude, 6 Dec 2026)

- `src/media.js`: each imported file gets a fingerprint (`fingerprint()`: size + SHA-256 of the first 256 KB and last 64 KB), saved on the inbox item as `fp`. `importFiles()` skips a file whose fingerprint is already in the inbox or earlier in the same batch, and returns `{ skipped: true, id, dayKey }` for it. Older inbox items get a fingerprint the next time anything is imported.
- `importSummary(added)` builds the one toast line (added / skipped / couldn't read) used by `views/inbox.js` and `main.js`. After a share, skipped items still count when deciding which day to open.

## 11. Best moments: up to 3 picks, scanned in the background (Claude, 7 Dec 2026)

- **How a moment is scored** (`src/suggest.js`): frames every 0.2 s are scored for movement (50%), sharpness (25%) and loudness (25%), averaged over each possible 1 s window, with a penalty in the first 0.4 s and last 0.3 s. `pickMoments(scored, loud, duration, count)` returns the best windows, best first, kept at least `max(2.5 s, duration / (count × 2.5))` apart so they are different moments. The old `suggestSecond()` is gone.
- **How many**: `momentCount(duration)` in `src/moments.js` gives 1 under 20 s, 2 for 20–30 s, and 3 for 30 s and over.
- **Background scan** (`src/moments.js`, new): `importFiles()` calls `queueMoments()` for new videos; `main.js` calls `queueUnscanned()` 4 s after start for older inbox videos. Scans run one at a time on small (64 px) frames and are saved in IndexedDB `kv` as `moments:<inboxId>` = `{ v, duration, moments: [{ t, score }], audio }`. `momentsFor(item, { frames, onProgress })` returns saved results or joins a running scan. `removeInbox()` also deletes the saved moments. Bump `VERSION` if the scoring changes, so old results are re-scanned.
- **Day editor** (`src/views/day.js`): the single "Best second" button is replaced by a `.moments` row. While scanning it shows a spinner, a percentage and roughly how many seconds are left; when done it shows numbered chips (tap = jump there and play; the current one is highlighted). If a video has no saved result and no scan running, the filmstrip's own frames are used (no second decode), and its progress drives the indicator. The best moment is auto-selected when a video is first picked.
- **Filmstrip** (`src/scrubber.js`): `setSuggested(t)` → `setMoments([t…])` with numbered pins; new `onProgress(fraction)` option.

## 12. Smile & laugh detection for best moments, and clearing unused uploads (Claude, 7 Dec 2026)

- **New dependencies:** `@mediapipe/tasks-vision` and `@mediapipe/tasks-audio` (1.3.0). `vite.config.js` has a small `copyMediapipe()` plugin that copies their `*_module_internal.{js,wasm}` files into `dist/mediapipe/{vision,audio}/` at build time. Nothing large is committed. These files are not served by `vite dev`, so test smile detection with `vite build && vite preview`. `worker.format` is `'es'`.
- **`src/moments.worker.js` (new)** does the whole scan off the main thread:
  - Frames every 0.25 s (at most 240), at 480 px. Each frame gets movement and sharpness, plus the **Face Landmarker** (GPU delegate, falling back to CPU, up to 3 faces, blendshapes). A frame's smile is the highest `(mouthSmileLeft + mouthSmileRight) / 2` among its faces; face size comes from the landmark x-spread.
  - Sound is mixed to mono and averaged down to 16 kHz for **YAMNet** (`AudioClassifier`). Laughter is any category matching `/laugh|giggle|chuckle|chortle|snicker/`. Crying matches `/cry|sob|whimper|wail/`; screams are left out on purpose. Loudness is also kept per 0.2 s for the waveform.
  - Window score = `1.2·smile + 1.0·laugh + 0.15·face size + 0.15·movement + 0.1·sharpness + 0.05·loudness − 0.8·crying − edge penalty`. Picks are spread apart as before. Each pick is `{ t, score, smile, laugh }`; the flags turn on above 0.45 and 0.25.
  - Models load at runtime from `storage.googleapis.com/mediapipe-models/...` (about 4 MB each). The WebAssembly is about 15 MB for vision and 23 MB for audio. Everything is loaded once per worker. Only model files are downloaded; no media leaves the device.
- **`src/moments.js`** now talks to the worker. `VERSION` is 3, so older results get re-scanned. Results carry `smart` (both models ran). `queueUnscanned()` re-queues `smart:false` results when online. Progress has a `'models'` stage while the models first load. `src/suggest.js` was removed; the scoring lives in the worker.
- **`public/sw.js`**: the cache is now `video-diary-v4`. A separate `video-diary-models-v1` cache (cache-first) holds the mediapipe wasm and the model files, and it is not deleted when `CACHE` is bumped.
- **Day editor:** the moment chips show 😊 / 😂. The scanning text shows "Getting smile & laugh detection ready (first time only)…" while the models load. Under "From <day>", a filled day shows **"Clear N unused from this day"**, which keeps whatever is selected in the editor.
- **Inbox:** each filled day's group has **"Clear N unused"**, and the toolbar has **"Clear N unused on filled days"**. Both confirm first. The shared helper is `clearUnusedForDay(key, { keep })` in `views/inbox.js`.

## 13. Filmstrip stills prepared on import too, and scan marks on tiles (Claude, 7 Dec 2026)

- `src/moments.worker.js`: the background scan now samples frames at the filmstrip's spacing (`max(0.2 s, duration / 400)`). It saves a 240 px JPEG still of every frame, and the result message carries `strip: { aspect, times, blobs }`. The face model still looks at no more than about 200 frames (`faceEvery`); the frames in between reuse the last smile value.
- `src/moments.js`: `VERSION` is now 4, so everything is re-scanned once to get stills. Stills are saved in `kv` as `strip:<inboxId>`, and `loadStrip(id)` returns `{ aspect, frames: [{ t, bmp }] }`. `forgetMoments()` deletes them too. `scanState(id)` returns `'ready'`, `'scanning'`, `'queued'` or `null`, and `vd-moments` window events (`{ id, state }`) fire on changes. Storage cost is roughly 300 KB of stills for a 36 s video.
- `src/scrubber.js`: a new `cached` option. Given the saved stills, it draws them at once and skips both decoding passes.
- `src/views/day.js`: `loadVideo()` passes `loadStrip(sourceId)` to the scrubber. If no stills are saved yet, the scrubber decodes the video itself as before.
- `src/views/inbox.js`: `thumbTile()` has `data-id` and a top-right `.badge-tr` mark: a spinner while queued or scanning, ✨ when ready. `watchScanBadges(root)` keeps these marks live and is used by the inbox and the day editor. `inboxView` now returns `{ el, cleanup }`.

## 14. Unused clips from the neighbouring days in the day editor (Claude, 7 Dec 2026)

- `src/views/day.js`: `nearbySection(items, used, isSel)` adds an "Unused from <day before> & <day after>" row below "From <day>" in `renderCandidates()`. It shows inbox items dated one day either side that no saved day uses yet (or that are selected in the editor), each labelled with its own date (`badgeText`). Tapping a tile uses it for this day through `pickInboxItem()`, the same as any other candidate. The section is hidden when both neighbouring days have nothing unused. "Other days (N)" is unchanged.

## 15. Watch the film in the app (Claude, 7 Dec 2026)

- `src/render.js`: `renderMp4({ preview: true })` renders at half size (540×960 for the default 1080×1920) with `QUALITY_MEDIUM`, always into memory.
- `src/views/export.js`: the main button is now **"Watch N in the app"** (`watchNow()`). It renders a preview and shows it in a player card (`.export-player`) directly below the button, playing straight away. **"Render & save N MP4"** (`renderNow()`, unchanged) is the secondary button.
  - The preview lives in a module-level `preview` object (`{ url, from, to, size }`, made with `URL.createObjectURL`, not `objectUrl()`, so it survives tab switches).
  - `P.onChange(clearPreview)` frees it as soon as anything in the project changes. Being memory-only, it is also gone when the app closes. Nothing is downloaded or saved.
  - Pressing Watch again for the same range just replays it.
  - `exportView` now returns `{ el, cleanup }`.

## 16. Preview player without side bars (Claude, 7 Dec 2026)

- `src/views/export.js` / `src/styles.css`: the preview `<video>` box now has the film's exact shape. It gets an inline `aspect-ratio` of settings width / height, a width of `min(100%, 360px, 70vh × 9/16)`, `height: auto` and `object-fit: cover`. Previously, width 100% combined with `max-height: 70vh` gave a box wider than the video, which showed as thin black bars down both sides.

## 17. Day editor layout tidy-up (Claude, 7 Dec 2026)

- `src/views/day.js`:
  - The save buttons ("Save & next" / "Save & finish" plus "Save", from `saveRow()`) now sit directly under the preview, above the scrubber and photo cards. "Clear this day" moved to its own `clearRow()` at the bottom.
  - The "Tap preview to play · Drag to frame" hint under the preview is gone (`previewHint` removed).
  - On touch screens (`pointer: coarse`), the zoom slider is hidden, because pinching the preview zooms. The zoom value and a "Reset framing" link stay. Mouse users still get the slider.

## 18. Photo zoom split across the photos in a day (Claude, 7 Dec 2026)

- `src/compose.js`: `kenBurnsZoom(view, motion, amount, t, count = 1)` divides the zoom amount by `count`, the number of photos in the day. Before, each photo did the full zoom (default 8%) in its 1/n s slice, so 4 photos zoomed 4× faster than 1. Now 4 photos each zoom 2%, which keeps the same speed as a single photo across the second.
- Every caller passes the count: `render.js` (`drawPhotosFrame`), `ae.js` (keyframes), `views/day.js` (editor preview) and `views/watch.js`. Any new caller must pass it too.

## 19. Diary end date in Settings (Claude, 7 Dec 2026)

- `src/views/settings.js`: "Your diary" now has **Start date** and **End date** pickers instead of a raw "Days" number. Below them is a summary line ("1 Jan 2025 – 31 Dec 2025 · 365 days (about 1 year)") and **Extend by +1 month / +6 months / +1 year** buttons, which move the end date. The data model is unchanged: the end date is saved as `settings.length = diffDays(start, end) + 1`, capped at 3660 days (10 years).
- Saving asks first if any saved days would fall outside the new dates. Those days are not deleted; they are only hidden from the calendar and exports until the dates are widened again.

## 20. Import files already named by date (Claude, 7 Dec 2026)

- **Settings › "Import files named by date"** (`namedImportCard()` in `src/views/settings.js`): a "Choose files" button, plus "Choose a folder" (`webkitdirectory`) on mouse devices. Only image and video files are taken. It calls `importWithProgress(files, { nameFirst: true })` (`views/inbox.js`, which now passes options through), then shows how many were dated from names and opens the inbox. On Android, the system picker can browse Google Drive.
- `src/media.js`:
  - `importFiles(files, { nameFirst })`: with `nameFirst`, the date from the file name (`dateFromOwnName`) is used before EXIF or video metadata. Without a date in the name, it falls back to metadata as before.
  - `dateFromOwnName()` reads `YYYYMMDD` / `YYYY-MM-DD` plus an optional sequence number (`_02`, ` (2)`). The sequence number is stored as minutes past 12:00, so numbered files from one day keep their order.
  - Every inbox item now records `dateFrom`: `'name'`, `'metadata'`, `'photo'` (the date of the photo a Live/Motion video came from) or `'file'` (last-modified time).
- Inbox day groups and the day editor's "From <day>" row now list that day's items oldest first (by `takenAt`), so `_01` comes before `_02`.

## 21. Auto-fill empty days (Claude, 7 Dec 2026)

- **`src/autofill.js` (new):**
  - `planAutofill({ onlyIds })` looks at waiting (unused) inbox items whose day is inside the diary range, not filled and not already saving. For each such day it plans either:
    - `clip`: the day's first plain video (Live/Motion videos are only used if there is nothing else), or
    - `photos`: up to 4 photos, oldest first.
  - `runAutofill(plan)` queues each day on the background save queue (`jobs.js`), the same as pressing Save in the day editor. A clip job waits for `momentsFor()` (best moment; 0 if none), runs `cutClip`, `addMedia` and `setDay` (`view: DEFAULT_VIEW`, `audio: true`, `start` = best moment), and takes its thumbnail from the saved filmstrip still nearest that moment. A photo job runs `preparePhoto` for each photo (`motion: 'in'`). Every job re-checks `P.getDay(key)` so it never overwrites a day filled by hand in the meantime.
- **Settings › Import files named by date** (`views/settings.js`):
  - New "Fill empty days automatically" switch, on by default and stored in `localStorage.autoFillNamed`. When on, the files just imported are auto-filled and the app opens the calendar, where the save strip and cell spinners show progress.
  - New "Fill empty days from what's already in the inbox" link: it runs `planAutofill()` over the whole inbox after a confirm dialog. This is also how to finish a run that was cut short by closing the app, since the queue lives in memory.
- Sharing from Google Photos and the inbox's own Add button do not auto-fill.

## 22. Named-file importer opens the Files picker on Android (Claude, 7 Dec 2026)

- `src/views/settings.js` `namedImportCard()`: the "Choose files" input no longer has `accept="image/*,video/*"`. On Android, Chrome opens the Photos picker for a media-only `accept`, and that picker can't reach Google Drive. With no `accept`, the system Files picker opens instead, and Drive is in its menu. Non-media files are still filtered out by `MEDIA_RE` / MIME type. The inbox's own Add button keeps its `accept`, because the Photos picker suits it.

## 23. "Getting your files…" while Android fetches picked files (Claude, 8 Dec 2026)

- `src/ui.js`:
  - New `watchPicker(input, title)`. After a file input is clicked, if the app comes back into view (`focus` / `visibilitychange`) and no `change` has fired within 350 ms, it shows a cancellable progressDialog: "Getting your files… Your phone is fetching the files you picked…". The dialog closes on `change`, on `cancel`, or when the user taps Cancel. This is needed because Android only fires `change` after it has downloaded the picked files (e.g. from Google Drive), which can take a long time with nothing on screen.
  - `progressDialog().update(null, …)` now shows an indeterminate sliding bar (`.bar.indeterminate`).
- `watchPicker` is used by the named-file importer (files and folder inputs, `views/settings.js`), the inbox Add input (`views/inbox.js`) and the day editor's Add input (`views/day.js`).

## 24. Google Client ID built in; example dates made generic (Claude, 8 Dec 2026)

- `src/config.js`: `GOOGLE_CLIENT_ID` is now set to the project's OAuth web client ID. This ID is public by design (Google's sign-in sends it in the browser anyway). It is protected by the Authorised JavaScript origin `https://banno1992.github.io` set in Google Cloud Console, so it only works from that site. Never commit a client **secret**; this app has no backend and doesn't need one.
- Example file names and dates in comments/docs now use neutral values (e.g. `20250131`, `1 Jan 2025`). Keep personal dates, names and media out of the repo; it is public.

## 25. Sync no longer rolls back days edited while it runs (Claude, 8 Dec 2026)

- **Bug:** `doSync()` worked on a copy of the project (`merged`) and wrote it back with `P.replace()` after each upload and at the end. A day edited during a sync (common on the first, long backup) was rolled back to its old version, but the edit had already deleted the old clip/photo (`removeUnused` in `views/day.js`, locally and in Drive). The day then pointed at a file that no longer existed: "Google: File not found: …".
- **Fix (`src/sync.js`, `src/project.js`):**
  - Drive's project.json is merged into the live project once at the start (`P.replace(P.merge(P.get(), remote))`, no await between read and write). After that, sync never replaces the project.
  - Uploads record their Drive id with new `P.setMediaDriveId(id, driveId)`. It returns false if the item was removed meanwhile, and sync then deletes the just-uploaded Drive file.
  - New `P.revision()` (bumped on every save). Sync only clears the `dirty` flag if nothing changed while project.json was uploading and no used media is still waiting for upload.
  - `assetBlob()` turns a Drive 404 into a plain message.
- **Repair (`views/day.js`, initial state):** if a saved clip or photo can't be loaded, the editor falls back to the original in the inbox (by `sourceId`), marks the day unsaved and shows "…originals were reloaded. Tap Save to fix the day." Photos reloaded this way have no `mediaId`, so saving prepares them again.
- Tested: node unit test with stubbed Drive (edit during upload and during project.json write; old code rolled the day back, new code keeps it) and headless Chrome (deleted a saved photo blob, editor reloaded the original, Save made a new one).

## 26. Imports run in the background with a floating pill (Claude, 8 Dec 2026)

- Adding files no longer blocks the app with a modal. Progress shows as small dark **pills floating at the top centre** of the screen. They stack, and the app stays usable underneath.
- `src/ui.js`:
  - `stripStack()` is the fixed `.strip-stack` container the pills live in.
  - `backgroundProgress(title)` has the same `update(f, text)` / `close()` interface as `progressDialog`.
  - `keepAwake()` holds a Screen Wake Lock while long work runs (re-requested when the app becomes visible again) and returns a release function.
  - `watchPicker()` now shows a "Getting files" pill instead of a modal, and gives up after 10 minutes.
- `src/jobs.js`: the background save strip is now a pill in the same stack ("Saving 13 Feb +2 more"). The old bottom offsets for toasts and the FAB (`body.jobs-active …`) were removed.
- `src/views/inbox.js` `importWithProgress()`:
  - Uses a pill ("Adding 3/12").
  - Batches run one at a time through a promise chain.
  - Fires `vd-inbox-changed` when done. The inbox view listens to that, so it refreshes even if the import was started elsewhere.
  - Warns on `beforeunload` while importing. New `isImporting()`.
- Callers no longer act on stale screens:
  - The day editor returns early if it was left during the import (`el.isConnected`).
  - The named-file importer only navigates if the user is still on Settings.
  - `handleShare` (main.js) only jumps to the day/inbox if the user hasn't moved on; otherwise it shows a toast.
- Share flow (main.js `waitForShare` / `receiveShared`): both use pills now ("Receiving 3.2/40 MB", "Adding 2/5").
- **Limitation:** Android pauses web apps that are minimised or have the screen locked. Work resumes when the app is reopened, unless Android has closed it in the meantime. In that case, re-add the files: duplicates are skipped. A web app can't run a foreground service, so a true background upload isn't possible.

## 27. Bug-fix & reliability pass (Antigravity, 8 Dec 2026)

- **Auto-sync infinite 8 s loop & Export preview wipe (`src/project.js`, `src/sync.js`, `src/main.js`, `src/views/export.js`):**
  - `P.save()` now passes `{ dirty, fromSync, contentChanged }` to `P.onChange` listeners. `P.setMediaDriveId()` saves with `{ dirty: false, fromSync: true, contentChanged: false }`.
  - `doSync()` only calls `P.replace()` when the merged remote state actually differs from local, marking `fromSync: true` and computing `contentChanged` (`settings` / `overlay` / `days`). It also checks `M.getAssetBlob(m.id)` when deciding whether any unuploaded media remains on *this* device (`leftLocal`), so remote-only pending entries don't keep `dirty` stuck `true`.
  - `main.js`: `P.onChange` no longer arms the 8 s `syncTimer` for `info.fromSync` saves; `runSync(false)` exits early when `!(await S.isDirty())`, and re-schedules one follow-up timer only if new local edits arrived while a sync was running.
  - `views/export.js`: `P.onChange` ignores `info.fromSync && !info.contentChanged`, so recording `driveId`s in the background no longer destroys an active in-app preview video.
- **Live Calendar updates during background saves & Auto-fill (`src/views/calendar.js`):**
  - `vd-jobs` (`queued` / `done` / `failed`) and `vd-inbox-changed` now live-update the hero progress text & bar, the `Watch` button enabled state, per-month counts/play buttons/completion dots, the Today/Waiting banner & FAB, and full cell state (new pending thumbnail overriding any old thumbnail while saving, plus photo-day badge and cleared `.missed`/`.dot` markers on completion).
  - `nextDayToFill` is now imported statically, removing the Vite `[INEFFECTIVE_DYNAMIC_IMPORT]` build warning.
- **Background save queue wake lock & duplicate-key race (`src/jobs.js`):**
  - Holds `keepAwake()` while the background save queue is active so Android doesn't lock the screen and pause long Auto-fill runs.
  - Replaces any not-yet-started queued job for the same `dayKey`, and avoids deleting `pending` / firing `'done'` prematurely if a newer job for the same day is still queued behind the running one.
- **Orphaned blob guard in Auto-fill (`src/autofill.js`):**
  - Both clip and photo jobs now check `if (P.getDay(key)) return;` *before* calling `M.putAssetBlob()` and `P.addMedia()`, so manually filling a day while Auto-fill is running never leaks orphaned media blobs in IndexedDB `assets`.
- **Date, timestamp, audio, thumbnail & storage fixes:**
  - `views/day.js`: fixed `fmtT(59.96)` producing `"0:60.0"` (rounds to tenths before `floor`/`%`); calls `loopClock()` synchronously inside `startPlay()` to unlock Web Audio inside the user gesture on mobile (and clears `loopTimer` in `dropLoop()`); falls back to `loop.frameAt(0)` or `scrubber.frameAt(st.start)` when capturing the calendar thumbnail if `<video>` is still mid-seek on a quick Save.
  - `views/settings.js` & `styles.css`: clamped day-of-month in `addMonths()` (`31 Jan + 1 month → 28 Feb` instead of `3 Mar`), and included browser-reported cache usage (`App & AI cache` for filmstrip stills + MediaPipe models) in the Device Storage bar.
  - `moments.js`: records `triedOnline` on saved moment records (and respects `navigator.connection.saveData`) so devices where MediaPipe fails while online don't endlessly delete and re-scan every inbox video on startup.
  - `media.js`: `dateFromName()` accepts `.` separators (`2025.01.31`), `dateFromOwnName()` stores sequence numbers in seconds instead of clamping at 59 minutes, and `sniffImageType()` checks explicit HEIF `ftyp` brands so extensionless MP4/MOV files from the Android Files picker aren't misidentified as HEIC.
  - `public/sw.js`: closes `IDBDatabase` handles after `storeShared` and `setShareStatus` transactions; bumped `CACHE` to `video-diary-v5`.
  - `vite.config.js`: serves `/mediapipe/{vision,audio}/*_module_internal.{js,wasm}` directly from `node_modules` during `vite dev` so smile/laugh detection works in development too.

## 28. UI/UX polish pass (Antigravity, 8 Dec 2026)

- **Floating background pills repositioned (`src/styles.css`):**
  - Mobile: `.strip-stack` now sits cleanly above the bottom toast/FAB zone (`bottom: calc(var(--nav-h) + env(safe-area-inset-bottom) + 70px); max-width: min(92vw, 340px)`) so background save/import pills never cover the top bar, hero titles, bottom tab bar, FAB, or per-day saved toasts.
  - Desktop (`≥ 860px`): `.strip-stack` anchors bottom-left (`bottom: 24px; left: 24px`), completely clear of the top-center `.desknav`, bottom-center `.toast`, and bottom-right `.sheet-fab`.
  - Individual `"Saved <day> ✓"` progress toasts in `src/jobs.js` are intentionally preserved per user preference.
- **Gapless double-buffered Watch player & clearer Export hierarchy (`src/views/watch.js`, `src/views/export.js`):**
  - `openWatchModal()` now uses a two-slot double buffer (`[makeVideo(), makeVideo()]` + pre-decoded `ImageBitmap`s): while the active day plays its 1-second window, the standby slot fetches and decodes frame 0 of the next day so transitions swap synchronously in the same `requestAnimationFrame` tick without black flashes. Pause/resume also preserves `pausedElapsed`.
  - `views/export.js`: restored **`Render & save <duration> MP4`** as the primary CTA (`btn primary full lg`), clarified the half-size render as **`Quick 540p preview (<duration>)`** (`btn sand full`) plus **`Open instant player (no render)`**, and kept `blob` on `preview` so the 540p preview card offers **`Save 540p MP4`** and **`Share…`** directly.
- **Day Editor control order, touch framing hint & scrubber pins (`src/views/day.js`, `src/scrubber.js`, `src/styles.css`):**
  - Reordered `controls` to `scrubCard / photoCard → saveRow() → optionsCard → clearRow()` so trimming/arranging sits directly beside the preview and Save follows naturally.
  - Shows `"· pinch or drag picture"` next to `Zoom 1.00×` on coarse-pointer touchscreens, and keeps `zoomSlider` visible whenever `!coarse || matchMedia('(any-pointer: fine)').matches` (supporting desktop, VMs, and hybrid touchscreen laptops).
  - Moved `.strip-pins` above `.strip-window` (`z-index: 2` + crisp dark ring/shadow) so the sage window border never covers numbered best-moment badges, and formatted `.moment-chip` timestamps (`4.2s` / `1m 04.2s`) consistently with the `startLabel` readout above them.
- **Settings info dropdown, Welcome date range & Calendar Auto-fill (`src/views/settings.js`, `src/views/calendar.js`, `src/icons.js`, `src/styles.css`):**
  - `namedImportCard()` in Settings now tucks all instructional prose & Android Drive picker tips inside an on-demand **`How it works`** (`icon('info')`) `.info-drawer` dropdown (collapsed by default).
  - First-run `setupView()` in `views/calendar.js` now uses neutral placeholder text (`"e.g. Our Year in Seconds"`) and **Start date + End date** pickers with a live day-span readout (matching Settings).
  - Calendar's Today / Waiting banner now surfaces a quick **`Auto-fill`** pill button whenever 2 or more empty days have media waiting in the inbox.
- **Sage & Linen PWA icons & After Effects pill backdrop (`public/icons/*`, `public/sw.js`, `src/ae.js`):**
  - Regenerated `icon-192.png`, `icon-512.png`, and `maskable-512.png` (4× supersampled) in the Sage & Linen palette (`#839562` sage field, `#faf4eb` 9:16 diary card, `#e6924f` apricot play badge, `#27241e` `1s` mark) matching `manifest.webmanifest`, and bumped `CACHE` in `public/sw.js` to `'video-diary-v6'`.
  - Updated `buildAeScript()` in `src/ae.js` to export `overlay.backdrop`, add a `"Pill Backdrop"` checkbox to `"Date Controls"`, suppress Drop Shadow when active (matching `compose.js`), and create a parametric `"Date Pill Backdrop"` shape layer auto-sized via `sourceRectAtTime(time, false)`.
- **Note for next session:** `src/views/inbox.js` (including video `✨` badges and broader Inbox UX rework) was intentionally left untouched for a separate dedicated discussion.

## 29. Items with no capture date: stronger detection, "No date found" group (Claude, 8 Dec 2026)

- **Problem:** videos shared from Google Photos that came from someone else's iPhone often have no date inside the file. The importer fell back to the file's time (download time), so they landed on today.
- **Detection (`src/media.js`):**
  - `videoDate()` combines mediabunny's tags with a new `scanVideoDates()`. That walks the top-level MP4/MOV boxes (skipping `mdat`) and collects:
    - mvhd/tkhd/mdhd times;
    - any ISO date text (XMP CreateDate, ©day, Apple creationdate).
  - The earliest believable date wins (after 2000, not in the future).
  - `fixVideoDate()` repairs files whose encoder wrote Unix-epoch seconds where MP4 expects 1904-epoch. These read as the 1950s/60s and were dropped before.
  - `photoDate()` now also reads XMP.
- **Undated items:**
  - If nothing is found, the item gets `undated: true` (`dateFrom: 'file'`) and keeps the file time as a placeholder.
  - New `M.datedInboxItems()` excludes them. The calendar, day editor, autofill and "clear unused" now use it, so undated items never appear on (or get cleared from) today.
  - `importSummary()` mentions how many had no date.
- **Fixing dates:**
  - New `M.setItemDates(ids, Date | 'YYYY-MM-DD', {from})`.
  - New `dateDialog()` in `ui.js`.
  - The Inbox shows a dashed "No date found (N)" group first. Tapping a tile asks for its day.
  - Select mode has a new "Set date" action, for any items.
  - "Find in Google Photos" (`datesFromGooglePhotos()` in `views/inbox.js`) opens the Photos Picker. It matches the picked items to undated items by file-name stem (extension and " (1)" ignored) and copies Google's `createTime` across, without downloading anything.
  - The Google Photos import button does the same matching first, via the new `skip` option of `G.pickFromGooglePhotos()`.
  - `google.js` now splits picking from downloading. `pickGooglePhotosItems()` returns `{ items, close }`; `pickedName()` and `pickedTime()` read the picked items.
- **Existing items:** `M.redateInbox()` runs once at startup (main.js). Items with `dateFrom: 'file'` are checked again with the new detection, and the ones still without a date are flagged `undated` (`redated: 1` stops repeats).
- Tested in headless Chrome with an MP4 without metadata, an MP4 with a Unix-epoch mvhd (correctly dated) and a JPEG without EXIF. Also tested: setting a date by hand and re-dating an old item. The Google Photos matching is untested here (it needs a real Google sign-in).

## 30. Adjacent-day calendar indicators, Dark Mode & WebAPK icon refresh (Antigravity, 8 Dec 2026)

- **Empty calendar slot adjacent-day unused media indicators (`src/views/calendar.js`, `src/styles.css`):**
  - When a calendar cell has no clip/photo assigned (`!day`), `renderCellContent()` checks `inboxByDay.get(addDays(k, -1))` (`nearPrev`) and `inboxByDay.get(addDays(k, 1))` (`nearNext`), adding `.near-l` and/or `.near-r` classes that render a soft ambient sage inner edge glow via `.cell::before` (`inset ±8px 0 10px -5px var(--near-glow)`, with no hard vertical bar) and adding `"Unused media on …"` to `cell.title`.
  - Tapping the empty cell opens Day Editor where `nearbySection()` already surfaces those unused clips/photos ready to pick.
  - `onJob` now refreshes `[k, addDays(k, -1), addDays(k, 1)]` so saving a day immediately updates neighbouring empty slots' edge indicators.
- **Dark Mode toggle (`index.html`, `src/state.js`, `src/icons.js`, `src/views/settings.js`, `src/styles.css`):**
  - Added `isDarkMode()` and `setDarkMode(on)` in `src/state.js` (`localStorage.getItem('theme') === 'dark'`), syncing `document.documentElement.dataset.theme` and `<meta name="theme-color">` (`#23291e` in dark mode, `#839562` in light mode), plus an inline boot script in `index.html` `<head>` to prevent first-paint flashes.
  - Added an **Appearance → Dark mode** toggle card (`icon('moon')`) at the top of `views/settings.js`.
  - Added `:root[data-theme="dark"]` ("Nocturnal Moss & Espresso") tokens (`--shell-bg: #23291e`, `--cream: #161814`, `--paper: #20231d`, `--sand: #2a2e26`, `--ink: #f0ebe1`, `color-scheme: dark`) and component refinements in `src/styles.css`.
- **PWA icon refresh & WebAPK cache-busting (`public/icons/*-v2.png`, `public/manifest.webmanifest`, `index.html`, `public/sw.js`):**
  - Generated refined 4× supersampled Sage & Linen icons (upright geometric `1s` + 9:16 diary card with top calendar dots + apricot play badge) to versioned filenames (`icon-192-v2.png`, `icon-512-v2.png`, `maskable-512-v2.png`, alongside updated canonical files) so Android Chrome WebAPK and iOS refresh installed launcher icons immediately.
  - Updated `public/sw.js` to switch `.webmanifest` requests to network-first (with cache fallback offline).

## 31. Inbox UX rework (Antigravity, 8 Dec 2026)

- **Removed dangerous bulk `Clear …` trash buttons from Inbox (`src/views/inbox.js`):**
  - Removed `Clear N unused on filled days` and `Clear N used` from the primary Inbox toolbar, as well as per-day `Clear N unused` links on group headers, so originals and spare takes aren't a single mis-tap away from deletion. Bulk storage cleanup stays in **Settings → Device storage**, while intentional removal in Inbox uses **Select → Remove** or the single-item preview sheet's **Remove from inbox** action.
- **Actionable `To fill` vs `Extras` vs `Used` (+ `All`) & smarter nav badge (`src/views/inbox.js`, `src/state.js`, `src/main.js`):**
  - Partitioned inbox items cleanly into **`To fill`** (undated items + unused items on unfilled in-range diary days), **`Extras`** (unused spare takes on already-filled days or outside diary dates), **`Used`** (originals currently used by saved days), and **`All`**.
  - `appState.refreshInboxCount()` in `src/state.js` now badges **Inbox** with `toFillCount` (actionable items only, live-refreshed on `vd-jobs` too), dropping cleanly to zero once all days with uploads are filled and dated without forcing users to delete spare takes.
- **One-tap adjacent-day borrowing (`src/views/inbox.js`):**
  - Filled (or out-of-range) day cards with unused spares automatically check `emptyAdjacentDays(key)` (`day ± 1` inside diary bounds) and render **`Use for <day> ›`** pill CTAs right on the card header (pre-selecting the spare clip/photo when there's a single spare).
- **Collapsible Month sections & Newest / Oldest sort toggle (`src/views/inbox.js`, `src/styles.css`):**
  - Grouped dated day cards under collapsible **Month headers** (`December 2026` + day/item count pill + rotating chevron), with a **`Newest ↓` / `Oldest ↑`** sort toggle persisted in `localStorage.getItem('inboxSort')`. Claude's `"No date found (N)"` group stays pinned above all months when present.
- **Tap-to-preview lightbox sheet (`openInboxPreviewModal` in `src/views/inbox.js`, `src/styles.css`):**
  - Tapping a tile on an unfilled day still jumps straight into Day Editor for speed, whereas tapping any tile on an already-filled or out-of-range day (`Extras` / `Used`) opens a preview bottom sheet with full video/photo playback and explicit actions: **Use for empty `<adjacent day>` ›**, **Open `<day>` in editor** / **Use for `<day>` instead**, **Move to date…** (via `dateDialog`), and **Remove from inbox**.
  - Bumped `CACHE` in `public/sw.js` to `'video-diary-v9'`.

## 32. Persistent diagnostic Error Log & non-clobbered error toasts (Antigravity, 9 Dec 2026)

- **Why error messages flashed away unread (`src/ui.js`, `src/styles.css`):**
  - Previously `toast()` shared a single `activeToast` slot for both status and `{ error: true }` toasts. When an import or Google Photos pick failed on one item (`toast("1 couldn't be downloaded…", { error: true })`), the subsequent `"Added N items"` or `"Saved <day> ✓"` status toast fired ~200ms later and immediately removed the red error toast.
  - Separated `activeErrorToast` / `errorToastTimer` from `activeToast` / `toastTimer` so routine status toasts never overwrite an active error toast; when both are on screen simultaneously, `body:has(.toast:not(.error)) .toast.error` lifts the error toast cleanly above the status pill.
  - Extended default error toast duration to `10000ms` and added **`Log ›`** (navigating straight to `#/settings?logs=1`) and **`✕`** dismiss buttons.
- **Privacy-safe persistent Error Log (`src/errors.js`):**
  - New `logError()`, `getErrorLog()`, `clearErrorLog()`, `formatErrorLog()`, and `redact()` persisted in `localStorage['vd_error_log']` (capped at 60 entries, with in-memory fallback if storage quota is full) and broadcasting `'vd-error-log'`.
  - `redact()` automatically strips OAuth bearer tokens (`Bearer …`, `ya29.*`), Google Photos secret `googleusercontent.com` media capability paths (preserving hostname and `=dv` / `=d` suffix), and Drive `upload_id` parameters so copied logs are safe to paste directly into chat.
  - Deduplicates via `err._vdLogId` when an error is logged with rich context at a catch site and then surfaced via `errorToast(err)`.
- **Rich diagnostic capture across upload, Google Photos, save & sync (`src/google.js`, `src/media.js`, `src/views/inbox.js`, `src/jobs.js`, `src/main.js`):**
  - `gfetch()` in `src/google.js` attaches `err.endpoint` (via `safeEndpointLabel()`, e.g. `GET lh3.googleusercontent.com/[media]=dv` or `POST photospicker.googleapis.com/v1/sessions`) and `err.status`.
  - `pickFromGooglePhotos()` now logs every per-item failure to `Google Photos Picker` with `{ file, itemType, mime, processingStatus, endpoint, httpStatus, note }` and translates browser `Failed to fetch` / CORS rejections on `baseUrl` into actionable copy explaining the Share-sheet workaround.
  - `importFiles()` in `src/media.js` logs per-file decode/import failures to `File Import` with `{ file, mime, size }`; `src/jobs.js` logs `Day Save` failures with stack + `{ day, label }`; `src/main.js` logs `Drive Sync`, `Background Sync`, `Share Target`, global `Uncaught Error`, and `Unhandled Promise` rejections.
- **Settings Error Log card (`src/views/settings.js`, `src/styles.css`):**
  - Added an **Error log** card in Settings (live-updated on `'vd-error-log'` without resetting unsaved diary form inputs, and auto-scrolled into view when opened via `#/settings?logs=1`) with **Copy log** (formatted header with PWA/Browser mode, online state, User-Agent, timestamps, sources, routes, messages, and redacted context/stacks), **Share…** (via `navigator.share` when supported), **Clear**, and per-entry copy buttons.
  - Bumped `CACHE` in `public/sw.js` to `'video-diary-v10'`.

## 33. Google Photos Picker video download proxy & date retention (Antigravity, 9 Dec 2026)

- **Root cause confirmed from live Android PWA Error Log:**
  - Picking `.MOV` / `.MP4` videos in the Google Photos Picker succeeded (`POST photospicker.googleapis.com/v1/sessions` + `GET .../v1/mediaItems` with `processingStatus: READY` and real `createTime`), but `GET lh3.googleusercontent.com/...=dv` threw `TypeError: Failed to fetch` because `=dv` redirects (`302`) to `video-downloads.googleusercontent.com`, which omits `Access-Control-Allow-Origin` headers for browser `fetch()`. Meanwhile, sharing iPhone `.MOV` videos via Android Share loses their embedded capture timestamp in Google Photos' exported file.
- **Stateless Cloudflare Worker CORS proxy (`worker/google-photos-proxy.js`, `worker/wrangler.toml`):**
  - Added a zero-storage, streaming Cloudflare Worker (~145 lines) locked to `https://banno1992.github.io` (+ localhost dev ports) and `*.googleusercontent.com` / `*.googlevideo.com` targets.
  - Accepts `X-Target-Url` + `Authorization: Bearer …`, follows Google's `302` redirect to `video-downloads.googleusercontent.com` manually while stripping the OAuth Bearer token across cross-origin redirect hops (with fallback retry if challenged on an allowlisted Google media host), and streams video bytes straight back with CORS headers. Exposes `GET /` (`{ ok: true, service: 'video-diary-google-photos-proxy' }`) for live health testing.
- **Client integration & Settings setup (`src/config.js`, `src/google.js`, `src/views/settings.js`, `src/errors.js`):**
  - Added `GOOGLE_PHOTOS_PROXY = 'https://small-dew-e99a.jordanpbannister.workers.dev'` and `photosProxyUrl()` in `src/config.js`, plus `fetchPhotosMedia()` and `testPhotosProxy()` in `src/google.js`. `pickFromGooglePhotos()` downloads `${mf.baseUrl}=dv` / `=d` through it while keeping `it.createTime` (`file.takenAtHint`) intact in a single step.
  - Added **Google Photos video proxy** inside **Settings → Google Drive & Photos** (`photosProxySubSection()`) with **Save & test**, **2-min setup** instructions, and a one-tap **Copy Worker code** button (via `?raw` import of `worker/google-photos-proxy.js`).
- **Automatic Google Photos date retention & quiet popup cancellation (`src/google.js`, `src/media.js`):**
  - `pickGooglePhotosItems()` now caches `stem(filename) -> createTime` in IndexedDB (`kv` `'googleDates'`), and `importFiles()` in `src/media.js` checks `'googleDates'` whenever a file lacks embedded date metadata.
  - Closing the Google sign-in popup (`popup_closed` / `Popup window closed` / `access_denied`) or cancelling the Picker dialog now throws an `AbortError` so user cancellations close quietly without flashing red error toasts or cluttering the Error log.
  - Bumped `CACHE` in `public/sw.js` to `'video-diary-v12'`.

## 34. Drive clip sync pre-download, missing-clip recovery & Inbox best-second progress bar (Antigravity, 9 Dec 2026)

- **Automatic remote clip download during Sync & coded `assetBlob()` errors (`src/sync.js`, `src/google.js`, `src/render.js`):**
  - `doSync()` now includes step 4: after saving `project.json`, it downloads any used remote clips/photos (`m.driveId` present, missing in local IndexedDB `assets`) onto the device so Watch and Export play locally and offline without mid-playback Google sign-in prompts. Missing Drive files (`404`) are recorded once in `missingDriveIds` and logged to `Drive Sync` with the affected day key rather than crashing the rest of the sync.
  - `S.assetBlob(id, { interactive })` now supports `interactive: false` (via `G.downloadFile(fileId, { interactive })`) so background preloads never trigger popup-blocked OAuth windows, and attaches `err.code` (`'DRIVE_MISSING'`, `'AUTH_REQUIRED'`, `'UNSYNCED_DEVICE'`).
  - `renderMp4()` in `src/render.js` prefixes any `loadDay` error with the failing `YYYY-MM-DD` date key.
- **Watch player & Day Editor missing-clip recovery (`src/views/watch.js`, `src/views/day.js`, `src/styles.css`):**
  - `openWatchModal()` passes `{ interactive: false }` to `S.assetBlob()`, renders the true cause on the canvas (`"Saved clip missing from Google Drive"` / `"Backed up in Google Drive"` / `"Clip stored on another device"`), logs unexpected decode failures to `Watch Player`, and surfaces a one-tap `.watch-missing-btn` pill (`Open <day> to fix ›` / `Open Settings to sync ›`).
  - Opening a day whose Drive file is missing (`DRIVE_MISSING`) in `dayView()` tries `sourceId` in the inbox first, then auto-loads a single waiting same-day inbox upload if available, or shows a dedicated recovery card (`Saved clip missing from Google Drive` with **Add replacement**, **Other days**, and **Clear broken day**) instead of firing a circular `"Open that day…"` error toast.
  - `clearCurrentDay()` now also calls `removeUnused(mediaIdsOf(existing))` so clearing a broken or unwanted day removes orphaned `project.media` records and blobs.
- **Live best-second calculation progress bar in Inbox (`src/moments.js`, `src/views/inbox.js`, `src/styles.css`):**
  - Added `scanProgress()` and throttled `'vd-moments-progress'` events in `src/moments.js` tracking batch queue progress (`currentIndex` of `total`) blended with per-frame worker progress (`0..1`) and `'models'` download stage.
  - Added a compact live `.scan-prog-card` progress bar at the top of `inboxView()` (`✨ Finding best seconds · 2 of 5` + percentage + smooth sage bar, or indeterminate shimmer while loading the smile/laugh detector, fading out 1.2 s after completion).
  - Bumped `CACHE` in `public/sw.js` to `'video-diary-v13'`.




## 35. Add / Google Photos buttons float on the calendar (Claude, 10 Dec 2026)

- `src/views/inbox.js` `importButtons(onAdded, { compact: 'fab' })` gives a new floating variant: a `.import-fab` pill group holding "Photos" (Google Photos picker, only when a Client ID is configured) and "+ Add" (file picker). It uses the same import code as the Inbox, so undated matching, background pills and `vd-inbox-changed` all apply.
- `src/views/calendar.js`:
  - Returns `fab: [importFab, fab]`. The import group sits bottom-left and the existing Fill/Today FAB bottom-right, so both stay visible wherever you've scrolled to.
  - The right FAB is now hidden when there's nothing to fill and today is done; its old "Add clip" fallback is covered by the new buttons.
  - The calendar already refreshes on `vd-inbox-changed`.
- `src/main.js`: `view.fab` may be an array; on route change it removes `.sheet-fab, .import-fab`.
- `src/styles.css`: `.import-fab`, `.import-fab-btn`, `.sheet-fab[hidden]`. On desktop (≥860px) the group is sticky, bottom-left.

## 36. Google Photos downloads survive long batches and dropped connections (Claude, 11 Dec 2026)

- **What the error log showed:** one long Picker download run (about an hour). It had a few "Failed to fetch" errors along the way, then every remaining item failed with 403 within a second. Picker `baseUrl`s expire 60 minutes after listing. A single dropped connection also failed an item outright. All files were held in memory until the end, then imported in one go.
- **`src/google.js`:**
  - `pickGooglePhotosItems()` now also returns `refresh()`, which re-lists the session's media items to get fresh `baseUrl`s.
  - `pickFromGooglePhotos({ onStatus, signal, skip, onFile, onPicked })`:
    - Re-lists every 45 minutes, and once straight away on a 401/403, then retries that item.
    - Retries network errors twice (3 s, then 6 s).
    - With `onFile(file)`, hands each file over as it arrives instead of collecting them. `onPicked(n)` fires when picking ends.
    - `onStatus(text, fraction)` now passes a fraction.
    - The network-failure message no longer blames the proxy URL.
- **`src/views/inbox.js` Photos button (also used by the calendar's floating Photos button):**
  - The modal shows only while picking. Downloading shows as a "Downloading 3/40" pill and holds a wake lock.
  - Files are imported 4 at a time with `importWithProgress`, so memory stays low and partial progress is kept if something fails.
- Tested in headless Chrome with mocked Picker/proxy endpoints: one item's connection dropped once and one item returned 403 until re-listed. All 6 imported with Google's dates, the items were re-listed once, and there were no errors.

## 37. "Other days" sheet: Nearest / By date toggle (Claude, 11 Dec 2026)

- `src/views/day.js` `openOtherDaysModal()` has a new segmented toggle (`.other-sort`) next to "Hide items already used".
  - **Nearest** (default) sorts day groups by distance from the day being edited, after before before on ties (editing 10 Aug gives 11, 9, 12, 8, 13, 7…). Each header gets "· N days after/before".
  - **By date** sorts oldest to newest.
- The choice is remembered in `localStorage.otherDaysSort` (`'near' | 'date'`). Within a day, items are listed oldest first.
- `src/styles.css`: `.other-tools`, `.other-sort`, `.group h4 .away`.
