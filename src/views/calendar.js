import * as P from '../project.js';
import * as M from '../media.js';
import { appState } from '../state.js';
import { h, fill, toast, errorToast, confirmDialog } from '../ui.js';
import { icon } from '../icons.js';
import { rangeKeys, fromKey, diffDays, monthName, weekdayName, todayKey, addDays } from '../dates.js';
import { usedSourceIds, importButtons } from './inbox.js';
import { nextDayToFill } from './day.js';
import { openWatchModal } from './watch.js';
import { planAutofill, runAutofill } from '../autofill.js';
import * as J from '../jobs.js';

function welcomeIllustration() {
  const wrap = h('div', { class: 'welcome-art', 'aria-hidden': 'true' });
  wrap.innerHTML = `<svg viewBox="0 0 280 200" width="248" height="176">
    <rect x="24" y="18" width="232" height="160" rx="22" fill="#f1e8da"/>
    <rect x="48" y="38" width="78" height="86" rx="12" fill="#fffdf9" stroke="#e0d4c3" stroke-width="1.5"/>
    <rect x="48" y="38" width="78" height="22" rx="10" fill="#839562"/>
    <circle cx="68" cy="78" r="7" fill="#e6924f" opacity="0.88"/>
    <circle cx="90" cy="78" r="7" fill="#839562" opacity="0.42"/>
    <circle cx="110" cy="78" r="7" fill="#839562" opacity="0.85"/>
    <circle cx="68" cy="100" r="7" fill="#839562" opacity="0.85"/>
    <circle cx="90" cy="100" r="7" fill="#8463cc" opacity="0.52"/>
    <circle cx="110" cy="100" r="7" fill="#e6924f" opacity="0.4"/>
    <rect x="148" y="28" width="84" height="136" rx="16" fill="#27241e"/>
    <rect x="154" y="34" width="72" height="124" rx="11" fill="#e09164"/>
    <circle cx="182" cy="66" r="14" fill="#ffe8c2" opacity="0.9"/>
    <path d="M154 128 Q 186 110 226 126 L 226 158 L 154 158 Z" fill="#503d5e" opacity="0.82"/>
    <circle cx="190" cy="96" r="13" fill="rgba(255,255,255,0.9)"/>
    <polygon points="187,90 197,96 187,102" fill="#6b7d4b"/>
    <rect x="114" y="134" width="48" height="24" rx="12" fill="#e6924f"/>
    <text x="138" y="150" text-anchor="middle" fill="#fff" font-size="11.5" font-weight="700" font-family="system-ui, sans-serif">1 sec</text>
  </svg>`;
  return wrap;
}

function setupView() {
  const titleInput = h('input', {
    type: 'text',
    class: 'pill-input',
    placeholder: 'e.g. Our Year in Seconds',
    value: P.get().settings.title === 'Video Diary' ? '' : P.get().settings.title,
  });
  const initialStart = todayKey();
  const startInput = h('input', {
    type: 'date',
    class: 'pill-input',
    required: true,
    value: initialStart,
    onchange: () => {
      if (startInput.value && (!endInput.value || endInput.value < startInput.value)) {
        endInput.value = addDays(startInput.value, 364);
      }
      updateSpan();
    },
  });
  const endInput = h('input', {
    type: 'date',
    class: 'pill-input',
    required: true,
    value: addDays(initialStart, 364),
    onchange: () => updateSpan(),
  });
  const spanNote = h('p', { class: 'muted small' });
  const calcLength = () => (startInput.value && endInput.value ? diffDays(startInput.value, endInput.value) + 1 : 0);
  function updateSpan() {
    const n = calcLength();
    if (!startInput.value || !endInput.value) { spanNote.textContent = ''; return; }
    if (n < 1) { spanNote.textContent = 'End date must be on or after the start date.'; return; }
    const years = n / 365.25;
    const approx = years >= 0.95
      ? ` (about ${years.toFixed(years % 1 < 0.05 || years % 1 > 0.95 ? 0 : 1)} year${Math.round(years) === 1 ? '' : 's'})`
      : '';
    spanNote.textContent = `${n} day${n === 1 ? '' : 's'}${approx} · change or extend anytime in Settings`;
  }
  updateSpan();

  return h('section', { class: 'welcome' },
    welcomeIllustration(),
    h('div', { class: 'welcome-copy' },
      h('h1', {}, 'One Second,', h('br'), 'Every Day.'),
      h('p', { class: 'muted' }, 'Collect a single favourite second each day and stitch your memories into a keepsake film.'),
    ),
    h('div', { class: 'welcome-form' },
      h('label', { class: 'field' }, h('span', {}, 'Diary name (optional)'), titleInput),
      h('div', { class: 'grid-2' },
        h('label', { class: 'field' }, h('span', {}, 'Start date'), startInput),
        h('label', { class: 'field' }, h('span', {}, 'End date'), endInput),
      ),
      spanNote,
    ),
    h('div', { class: 'welcome-cta' },
      h('button', {
        class: 'btn primary full lg',
        onclick: async () => {
          if (!startInput.value || !endInput.value) return errorToast(new Error('Pick a start and end date first.'));
          const len = calcLength();
          if (len < 1) return errorToast(new Error('The end date must be on or after the start date.'));
          if (len > 3660) return errorToast(new Error("That's more than 10 years — pick an earlier end date."));
          await P.updateSettings({
            title: titleInput.value.trim() || 'Video Diary',
            startDate: startInput.value,
            length: len,
          });
          if (location.hash !== '#/') location.hash = '#/';
          else window.dispatchEvent(new HashChangeEvent('hashchange'));
        },
      }, "Let's Go"),
      h('p', { class: 'muted small center' },
        'Already backed up on another device? ',
        h('a', { href: '#/settings' }, 'Restore from Google Drive'),
      ),
    ),
  );
}

export async function calendarView() {
  const project = P.get();
  if (!P.isSetUp()) return setupView();

  const { startDate, length } = project.settings;
  const keys = rangeKeys(startDate, length);
  const keySet = new Set(keys);
  let inbox = await M.datedInboxItems();
  const today = todayKey();
  const todayInRange = keySet.has(today);

  function computeWaiting() {
    const used = usedSourceIds();
    const waitingItems = inbox.filter((i) => !used.has(i.id));
    const inboxByDay = new Map();
    for (const it of waitingItems) inboxByDay.set(it.dayKey, (inboxByDay.get(it.dayKey) || 0) + 1);
    const waitingDaysCount = new Set(
      waitingItems.map((i) => i.dayKey).filter((k) => keySet.has(k) && !P.getDay(k) && !J.isPending(k)),
    ).size;
    return { waitingItems, inboxByDay, waitingDaysCount };
  }

  let { waitingItems, inboxByDay, waitingDaysCount } = computeWaiting();

  // Group into months
  const months = [];
  for (const k of keys) {
    const d = fromKey(k);
    const id = `${d.getFullYear()}-${d.getMonth()}`;
    if (!months.length || months.at(-1).id !== id) {
      months.push({ id, y: d.getFullYear(), m: d.getMonth(), keys: [] });
    }
    months.at(-1).keys.push(k);
  }

  // Pick initial focus month (last edited day -> today -> first month)
  const focusKey = (appState.lastEditedDay && keySet.has(appState.lastEditedDay))
    ? appState.lastEditedDay
    : (todayInRange ? today : keys[0]);
  const focusDate = fromKey(focusKey);
  const focusMonthId = `${focusDate.getFullYear()}-${focusDate.getMonth()}`;
  const focusMonth = months.find((m) => m.id === focusMonthId) || months[0];
  let activeMonthId = focusMonth.id;

  // ---------- Sage Hero Band ----------
  const heroSubEl = h('p', { class: 'hero-sub' });
  const heroTitle = h('h2', { class: 'hero-title' }, `${monthName(focusMonth.m)} ${focusMonth.y}`);
  const heroProgFill = h('div');
  const watchBtn = h('button', {
    class: 'hero-btn',
    onclick: () => openWatchModal({ keys, title: project.settings.title || 'Video Diary' }),
  }, icon('play', 14), h('span', {}, 'Watch'));

  const monthPills = new Map();
  const pillStrip = h('div', { class: 'month-pills' }, months.map((mo) => {
    const isCurrent = mo.id === activeMonthId;
    const btn = h('button', {
      class: `month-pill${isCurrent ? ' active' : ''}`,
      onclick: () => {
        activeMonthId = mo.id;
        heroTitle.textContent = `${monthName(mo.m)} ${mo.y}`;
        syncMonthChrome();
        monthDomMap.get(mo.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    }, h('span', {}, monthName(mo.m, true)));
    monthPills.set(mo.id, btn);
    return btn;
  }));

  appState.setHero(
    h('div', { class: 'hero-row' },
      h('div', {}, heroSubEl, heroTitle),
      watchBtn,
    ),
    h('div', { class: 'hero-progress' }, heroProgFill),
    pillStrip,
  );

  // ---------- Today / Action Banner & FAB ----------
  const bannerHost = h('div');
  const fabText = h('span', {});
  const fab = h('button', {
    class: 'sheet-fab',
    onclick: async () => {
      const todayReady = todayInRange && !P.getDay(today) && !J.isPending(today);
      if (todayReady) {
        location.hash = `#/day/${today}`;
        return;
      }
      const k = await nextDayToFill('0000-00-00');
      if (k) { location.hash = `#/day/${k}`; return; }
      location.hash = '#/inbox';
    },
  }, icon('plus', 18), fabText);

  async function promptAutofill() {
    const plan = await planAutofill();
    if (!plan.length) return toast('No empty days have media waiting in the inbox');
    const clips = plan.filter((p) => p.kind === 'clip').length;
    if (!(await confirmDialog(
      `Auto-fill ${plan.length} empty day${plan.length === 1 ? '' : 's'} from your inbox? ` +
      `${clips ? `${clips} get${clips === 1 ? 's' : ''} its video's best moment` : ''}${clips && plan.length - clips ? ', ' : ''}` +
      `${plan.length - clips ? `${plan.length - clips} get${plan.length - clips === 1 ? 's' : ''} up to 4 photos` : ''}. ` +
      'Saved days are left untouched, and you can adjust any day afterwards.',
      `Auto-fill ${plan.length}`,
      { title: 'Auto-fill empty days' },
    ))) return;
    const n = await runAutofill(plan);
    toast(`Filling ${n} day${n === 1 ? '' : 's'} in the background…`, { ms: 5000 });
  }

  function renderBannerAndFab() {
    const todayFilled = !!P.getDay(today) || J.isPending(today);
    const todayWaiting = inboxByDay.get(today) || 0;
    const missingPast = keys.filter((k) => k < today && !P.getDay(k) && !J.isPending(k)).length;
    const autoFillBtn = waitingDaysCount >= 2
      ? h('button', { class: 'pill-cta sand', onclick: promptAutofill, title: 'Auto-fill all waiting empty days' }, icon('sparkle', 12), h('span', {}, 'Auto-fill'))
      : null;

    let bannerCard = null;
    if (todayInRange && !todayFilled) {
      const td = fromKey(today);
      const label = `${weekdayName(td.getDay(), true)} ${td.getDate()} ${monthName(td.getMonth(), true)}`;
      bannerCard = h('div', { class: 'card today-banner' },
        h('div', { class: 'today-banner-left' },
          h('span', { class: 'status-dot apricot' }),
          h('div', { class: 'today-banner-text' },
            h('strong', {}, `Today · ${label}`),
            h('span', { class: 'muted small' }, waitingDaysCount >= 2
              ? `${waitingDaysCount} days ready from your inbox`
              : todayWaiting
                ? `${todayWaiting} clip${todayWaiting === 1 ? '' : 's'} waiting in your inbox`
                : missingPast ? `${missingPast} past day${missingPast === 1 ? '' : 's'} still empty` : "Ready for today's second"),
          ),
        ),
        h('div', { class: 'today-banner-actions' },
          autoFillBtn,
          h('a', { class: 'pill-cta apricot', href: `#/day/${today}` }, 'Pick second'),
        ),
      );
    } else if (waitingDaysCount > 0) {
      bannerCard = h('div', { class: 'card today-banner' },
        h('div', { class: 'today-banner-left' },
          h('span', { class: 'status-dot sage' }),
          h('div', { class: 'today-banner-text' },
            h('strong', {}, `${waitingDaysCount} day${waitingDaysCount === 1 ? '' : 's'} ready from inbox`),
            h('span', { class: 'muted small' }, `${waitingItems.length} waiting item${waitingItems.length === 1 ? '' : 's'} sorted by date`),
          ),
        ),
        h('div', { class: 'today-banner-actions' },
          autoFillBtn,
          h('button', {
            class: 'pill-cta sage',
            onclick: async () => {
              const k = await nextDayToFill('0000-00-00');
              if (k) location.hash = `#/day/${k}`;
            },
          }, 'Fill next ›'),
        ),
      );
    } else if (missingPast > 0) {
      bannerCard = h('div', { class: 'card today-banner' },
        h('div', { class: 'today-banner-left' },
          h('span', { class: 'status-dot sage' }),
          h('div', { class: 'today-banner-text' },
            h('strong', {}, todayFilled ? 'Today is filled ✓' : 'Diary in progress'),
            h('span', { class: 'muted small' }, `${missingPast} past day${missingPast === 1 ? '' : 's'} still empty`),
          ),
        ),
        h('a', { class: 'pill-cta sage', href: '#/inbox' }, 'Add media'),
      );
    }
    fill(bannerHost, bannerCard);

    fabText.textContent = waitingDaysCount > 0
      ? `Fill (${waitingDaysCount})`
      : (todayInRange && !todayFilled ? 'Today' : 'Add clip');
    // Adding media has its own floating buttons now, so only show this one
    // when there's a day to fill.
    fab.hidden = !(waitingDaysCount > 0 || (todayInRange && !todayFilled));
    fab.title = waitingDaysCount > 0
      ? 'Fill next day from inbox'
      : (todayInRange && !todayFilled ? "Pick today's second" : 'Add media to inbox');
  }

  // ---------- Months Grid ----------
  let scrollTargetEl = null;
  const monthDomMap = new Map();
  const monthChrome = new Map(); // mo.id -> { mo, countEl, playBtn }

  const shortNear = (key) => {
    const d = fromKey(key);
    return `${d.getDate()} ${monthName(d.getMonth(), true)}`;
  };

  function renderCellContent(cell, k) {
    const pend = J.pendingDays().get(k);
    const saved = P.getDay(k);
    const day = pend ? { ...saved, thumb: pend.thumb || saved?.thumb } : saved;
    const n = inboxByDay.get(k) || 0;
    const prevK = !day ? addDays(k, -1) : null;
    const nextK = !day ? addDays(k, 1) : null;
    const nearPrev = prevK ? (inboxByDay.get(prevK) || 0) : 0;
    const nearNext = nextK ? (inboxByDay.get(nextK) || 0) : 0;
    const isPastEmpty = !day && k < today;
    cell.className = `cell${day ? ' filled' : ''}${pend ? ' saving' : ''}${isPastEmpty ? ' missed' : ''}${k === today ? ' today' : ''}${k > today ? ' future' : ''}${nearPrev ? ' near-l' : ''}${nearNext ? ' near-r' : ''}`;
    if (!day && (nearPrev || nearNext)) {
      const sides = [nearPrev && shortNear(prevK), nearNext && shortNear(nextK)].filter(Boolean).join(' & ');
      cell.title = `${k} · Unused media on ${sides}`;
    } else {
      cell.title = k;
    }
    fill(cell,
      day?.thumb ? h('img', { src: day.thumb, alt: '', class: 'cell-img', loading: 'lazy' }) : null,
      day ? h('div', { class: 'cell-scrim', 'aria-hidden': 'true' }) : null,
      pend ? h('span', { class: 'cell-saving', 'aria-label': 'Saving' }) : null,
      h('span', { class: 'num' }, fromKey(k).getDate()),
      !day && n ? h('span', { class: 'dot', title: `${n} waiting in inbox` }, n) : null,
      !pend && saved?.kind === 'photos' ? h('span', { class: 'kind', title: 'Photo day' }, icon('photos', 12)) : null,
    );
  }

  const monthEls = months.map((mo) => {
    const first = fromKey(mo.keys[0]);
    const lead = (first.getDay() + 6) % 7; // Monday first
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h('div', { class: 'cell blank' }));
    for (const k of mo.keys) {
      const cell = h('a', { href: `#/day/${k}`, 'data-key': k, title: k });
      renderCellContent(cell, k);
      if (k === focusKey) scrollTargetEl = cell;
      cells.push(cell);
    }
    const playBtn = h('button', {
      class: 'month-play',
      title: `Watch ${monthName(mo.m)}`,
      onclick: () => openWatchModal({ keys: mo.keys, title: `${monthName(mo.m)} ${mo.y}` }),
    }, icon('play', 11));
    const countEl = h('span', { class: 'month-count' });
    monthChrome.set(mo.id, { mo, countEl, playBtn });

    const sec = h('section', { class: 'month' },
      h('div', { class: 'month-head' },
        h('h3', {}, `${monthName(mo.m)} ${mo.y}`),
        h('div', { class: 'month-head-right' }, playBtn, countEl),
      ),
      h('div', { class: 'weekdays' }, ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => h('span', {}, d))),
      h('div', { class: 'grid' }, cells),
    );
    monthDomMap.set(mo.id, sec);
    return sec;
  });

  function syncMonthChrome() {
    for (const [id, { mo, countEl, playBtn }] of monthChrome) {
      const moFilled = mo.keys.filter((k) => P.getDay(k)).length;
      countEl.textContent = `${moFilled}/${mo.keys.length}`;
      playBtn.hidden = moFilled === 0;
      const pill = monthPills.get(id);
      if (pill) {
        const isCurrent = id === activeMonthId;
        pill.classList.toggle('active', isCurrent);
        fill(pill,
          h('span', {}, monthName(mo.m, true)),
          moFilled > 0 && !isCurrent ? h('span', { class: 'pill-dot' }) : null,
        );
      }
    }
  }

  function refreshSummary() {
    ({ waitingItems, inboxByDay, waitingDaysCount } = computeWaiting());
    const filled = keys.filter((k) => P.getDay(k)).length;
    const pct = Math.round((filled / length) * 100);
    heroSubEl.textContent = `${filled} of ${length} days · ${pct}% complete`;
    heroProgFill.style.width = `${(filled / length) * 100}%`;
    watchBtn.disabled = filled === 0;
    watchBtn.title = filled ? 'Watch your diary so far' : 'Fill a day first to watch';
    syncMonthChrome();
    renderBannerAndFab();
  }

  refreshSummary();

  const el = h('div', { class: 'calendar' },
    bannerHost,
    h('div', { class: 'months-grid' }, monthEls),
    h('p', { class: 'muted small center cal-end' }, `Diary runs ${startDate} to ${addDays(startDate, length - 1)}`),
  );

  if (scrollTargetEl && focusMonth.id !== months[0]?.id) {
    setTimeout(() => scrollTargetEl.scrollIntoView({ block: 'center', behavior: 'auto' }), 40);
  }

  // Keep cells (including adjacent-day indicators), hero progress, month counts, and Watch button live.
  const onJob = (e) => {
    const { key: k } = e.detail;
    refreshSummary();
    for (const ck of [k, addDays(k, -1), addDays(k, 1)]) {
      const cell = el.querySelector(`.cell[data-key="${ck}"]`);
      if (cell) renderCellContent(cell, ck);
    }
  };
  const onInboxChanged = async () => {
    inbox = await M.datedInboxItems();
    if (!el.isConnected) return;
    refreshSummary();
    for (const k of keys) {
      const cell = el.querySelector(`.cell[data-key="${k}"]`);
      if (cell && !P.getDay(k)) renderCellContent(cell, k);
    }
  };
  window.addEventListener('vd-jobs', onJob);
  window.addEventListener('vd-inbox-changed', onInboxChanged);
  // Add / Google Photos, floating bottom-left. The calendar refreshes itself
  // when the import finishes ('vd-inbox-changed').
  const importFab = importButtons(() => {}, { compact: 'fab' });
  return {
    el,
    fab: [importFab, fab],
    cleanup: () => {
      window.removeEventListener('vd-jobs', onJob);
      window.removeEventListener('vd-inbox-changed', onInboxChanged);
    },
  };
}
