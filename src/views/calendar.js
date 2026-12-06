import * as P from '../project.js';
import * as M from '../media.js';
import { appState } from '../state.js';
import { h, errorToast } from '../ui.js';
import { icon } from '../icons.js';
import { rangeKeys, fromKey, monthName, weekdayName, todayKey, addDays } from '../dates.js';
import { usedSourceIds } from './inbox.js';
import { openWatchModal } from './watch.js';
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
    placeholder: "e.g. Maya's First Year",
    value: P.get().settings.title === 'Video Diary' ? '' : P.get().settings.title,
  });
  const dateInput = h('input', { type: 'date', class: 'pill-input', required: true, value: todayKey() });
  const lengthSel = h('select', { class: 'pill-input', value: '365' },
    h('option', { value: '365' }, '365 days (one year)'),
    h('option', { value: '366' }, '366 days (inc. first birthday)'),
  );

  return h('section', { class: 'welcome' },
    welcomeIllustration(),
    h('div', { class: 'welcome-copy' },
      h('h1', {}, 'One Second,', h('br'), 'Every Day.'),
      h('p', { class: 'muted' }, 'Collect a single favourite second each day and stitch a year of memories into a keepsake film.'),
    ),
    h('div', { class: 'welcome-form' },
      h('label', { class: 'field' }, h('span', {}, 'Diary name (optional)'), titleInput),
      h('div', { class: 'grid-2' },
        h('label', { class: 'field' }, h('span', {}, 'Start date'), dateInput),
        h('label', { class: 'field' }, h('span', {}, 'Length'), lengthSel),
      ),
    ),
    h('div', { class: 'welcome-cta' },
      h('button', {
        class: 'btn primary full lg',
        onclick: async () => {
          if (!dateInput.value) return errorToast(new Error('Pick a start date first.'));
          await P.updateSettings({
            title: titleInput.value.trim() || 'Video Diary',
            startDate: dateInput.value,
            length: Number(lengthSel.value),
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
  const inbox = await M.inboxItems();
  const used = usedSourceIds();
  const waitingItems = inbox.filter((i) => !used.has(i.id));
  const inboxByDay = new Map();
  for (const it of waitingItems) inboxByDay.set(it.dayKey, (inboxByDay.get(it.dayKey) || 0) + 1);

  const filled = keys.filter((k) => P.getDay(k)).length;
  const pct = Math.round((filled / length) * 100);
  const today = todayKey();
  const todayInRange = keys.includes(today);
  const todayFilled = !!P.getDay(today);
  const todayWaiting = inboxByDay.get(today) || 0;
  const missingPast = keys.filter((k) => k < today && !P.getDay(k)).length;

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
  const focusKey = (appState.lastEditedDay && keys.includes(appState.lastEditedDay))
    ? appState.lastEditedDay
    : (todayInRange ? today : keys[0]);
  const focusDate = fromKey(focusKey);
  const focusMonthId = `${focusDate.getFullYear()}-${focusDate.getMonth()}`;
  const focusMonth = months.find((m) => m.id === focusMonthId) || months[0];

  // ---------- Sage Hero Band ----------
  const heroTitle = h('h2', { class: 'hero-title' }, `${monthName(focusMonth.m)} ${focusMonth.y}`);
  const watchBtn = h('button', {
    class: 'hero-btn',
    disabled: filled === 0,
    title: filled ? 'Watch your diary so far' : 'Fill a day first to watch',
    onclick: () => openWatchModal({ keys, title: project.settings.title || 'Video Diary' }),
  }, icon('play', 14), h('span', {}, 'Watch'));

  const monthPills = new Map();
  const pillStrip = h('div', { class: 'month-pills' }, months.map((mo) => {
    const moFilled = mo.keys.filter((k) => P.getDay(k)).length;
    const isCurrent = mo.id === focusMonth.id;
    const btn = h('button', {
      class: `month-pill${isCurrent ? ' active' : ''}`,
      onclick: () => {
        for (const [id, b] of monthPills) b.classList.toggle('active', id === mo.id);
        heroTitle.textContent = `${monthName(mo.m)} ${mo.y}`;
        monthDomMap.get(mo.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    },
    h('span', {}, monthName(mo.m, true)),
    moFilled > 0 && !isCurrent ? h('span', { class: 'pill-dot' }) : null);
    monthPills.set(mo.id, btn);
    return btn;
  }));

  appState.setHero(
    h('div', { class: 'hero-row' },
      h('div', {},
        h('p', { class: 'hero-sub' }, `${filled} of ${length} days · ${pct}% complete`),
        heroTitle,
      ),
      watchBtn,
    ),
    h('div', { class: 'hero-progress' }, h('div', { style: { width: `${(filled / length) * 100}%` } })),
    pillStrip,
  );

  // ---------- Today / Action Banner inside the Cream Sheet ----------
  const waitingDaysCount = new Set(waitingItems.map((i) => i.dayKey).filter((k) => keys.includes(k) && !P.getDay(k))).size;
  let bannerCard = null;
  if (todayInRange && !todayFilled) {
    const td = fromKey(today);
    const label = `${weekdayName(td.getDay(), true)} ${td.getDate()} ${monthName(td.getMonth(), true)}`;
    bannerCard = h('div', { class: 'card today-banner' },
      h('div', { class: 'today-banner-left' },
        h('span', { class: 'status-dot apricot' }),
        h('div', { class: 'today-banner-text' },
          h('strong', {}, `Today · ${label}`),
          h('span', { class: 'muted small' }, todayWaiting
            ? `${todayWaiting} clip${todayWaiting === 1 ? '' : 's'} waiting in your inbox`
            : missingPast ? `${missingPast} past day${missingPast === 1 ? '' : 's'} still empty` : 'Ready for today\'s second'),
        ),
      ),
      h('a', { class: 'pill-cta apricot', href: `#/day/${today}` }, 'Pick second'),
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
      h('button', {
        class: 'pill-cta sage',
        onclick: async () => {
          const { nextDayToFill } = await import('./day.js');
          const k = await nextDayToFill('0000-00-00');
          if (k) location.hash = `#/day/${k}`;
        },
      }, 'Fill next ›'),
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

  // ---------- Months Grid ----------
  let scrollTargetEl = null;
  const monthDomMap = new Map();

  const monthEls = months.map((mo) => {
    const first = fromKey(mo.keys[0]);
    const lead = (first.getDay() + 6) % 7; // Monday first
    const moFilled = mo.keys.filter((k) => P.getDay(k)).length;
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h('div', { class: 'cell blank' }));
    for (const k of mo.keys) {
      const pend = J.pendingDays().get(k);
      const day = P.getDay(k) || (pend ? { thumb: pend.thumb } : null);
      const n = inboxByDay.get(k) || 0;
      const isPastEmpty = !day && k < today;
      const cell = h('a', {
        href: `#/day/${k}`,
        'data-key': k,
        class: `cell${day ? ' filled' : ''}${pend ? ' saving' : ''}${isPastEmpty ? ' missed' : ''}${k === today ? ' today' : ''}${k > today ? ' future' : ''}`,
        title: k,
      },
      day?.thumb ? h('img', { src: day.thumb, alt: '', class: 'cell-img', loading: 'lazy' }) : null,
      day ? h('div', { class: 'cell-scrim', 'aria-hidden': 'true' }) : null,
      pend ? h('span', { class: 'cell-saving', 'aria-label': 'Saving' }) : null,
      h('span', { class: 'num' }, fromKey(k).getDate()),
      !day && n ? h('span', { class: 'dot', title: `${n} waiting in inbox` }, n) : null,
      day?.kind === 'photos' ? h('span', { class: 'kind', title: 'Photo day' }, icon('photos', 12)) : null);
      if (k === focusKey) scrollTargetEl = cell;
      cells.push(cell);
    }
    const sec = h('section', { class: 'month' },
      h('div', { class: 'month-head' },
        h('h3', {}, `${monthName(mo.m)} ${mo.y}`),
        h('div', { class: 'month-head-right' },
          moFilled > 0 && h('button', {
            class: 'month-play',
            title: `Watch ${monthName(mo.m)}`,
            onclick: () => openWatchModal({ keys: mo.keys, title: `${monthName(mo.m)} ${mo.y}` }),
          }, icon('play', 11)),
          h('span', { class: 'month-count' }, `${moFilled}/${mo.keys.length}`),
        ),
      ),
      h('div', { class: 'weekdays' }, ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => h('span', {}, d))),
      h('div', { class: 'grid' }, cells),
    );
    monthDomMap.set(mo.id, sec);
    return sec;
  });

  // ---------- Floating Olive "+" FAB (matching Reference Screen 2) ----------
  const fabLabel = waitingDaysCount > 0
    ? `Fill (${waitingDaysCount})`
    : (todayInRange && !todayFilled ? 'Today' : 'Add clip');
  const fab = h('button', {
    class: 'sheet-fab',
    title: waitingDaysCount > 0 ? 'Fill next day from inbox' : (todayInRange && !todayFilled ? "Pick today's second" : 'Add media to inbox'),
    onclick: async () => {
      if (todayInRange && !todayFilled) {
        location.hash = `#/day/${today}`;
        return;
      }
      if (waitingDaysCount > 0) {
        const { nextDayToFill } = await import('./day.js');
        const k = await nextDayToFill('0000-00-00');
        if (k) { location.hash = `#/day/${k}`; return; }
      }
      location.hash = '#/inbox';
    },
  }, icon('plus', 18), h('span', {}, fabLabel));

  const el = h('div', { class: 'calendar' },
    bannerCard,
    h('div', { class: 'months-grid' }, monthEls),
    h('p', { class: 'muted small center cal-end' }, `Diary runs ${startDate} to ${addDays(startDate, length - 1)}`),
  );

  if (scrollTargetEl && focusMonth.id !== months[0]?.id) {
    setTimeout(() => scrollTargetEl.scrollIntoView({ block: 'center', behavior: 'auto' }), 40);
  }
  // When a background save finishes, update that day's square in place.
  const onJob = (e) => {
    const { key: k, state } = e.detail;
    if (state === 'queued') return;
    const cell = el.querySelector(`.cell[data-key="${k}"]`);
    if (!cell) return;
    cell.classList.remove('saving');
    cell.querySelector('.cell-saving')?.remove();
    const day = P.getDay(k);
    const img = cell.querySelector('.cell-img');
    if (day?.thumb && img) img.src = day.thumb;
    if (!day) {
      cell.classList.remove('filled');
      img?.remove();
      cell.querySelector('.cell-scrim')?.remove();
    }
  };
  window.addEventListener('vd-jobs', onJob);
  return { el, fab, cleanup: () => window.removeEventListener('vd-jobs', onJob) };
}
