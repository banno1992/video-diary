import * as P from '../project.js';
import * as M from '../media.js';
import { h, errorToast } from '../ui.js';
import { rangeKeys, fromKey, monthName, todayKey, addDays } from '../dates.js';

function setupCard() {
  const input = h('input', { type: 'date', class: 'input', required: true });
  const length = h('select', { class: 'input', value: '365' },
    h('option', { value: '365' }, '365 days (one year)'),
    h('option', { value: '366' }, '366 days (up to and including the first birthday)'));
  return h('section', { class: 'card setup' },
    h('h2', {}, 'Welcome'),
    h('p', {}, 'Which day does the diary start? For a first-year video that is usually the birthday.'),
    h('label', { class: 'field' }, h('span', {}, 'Start date'), input),
    h('label', { class: 'field' }, h('span', {}, 'Length'), length),
    h('button', {
      class: 'btn primary',
      onclick: async () => {
        if (!input.value) return errorToast(new Error('Pick a start date first.'));
        await P.updateSettings({ startDate: input.value, length: Number(length.value) });
        location.hash = '#/';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      },
    }, 'Start my diary'),
    h('p', { class: 'muted small' }, 'You can change this later in Settings. Already backed up on another device? Sign in to Google in ',
      h('a', { href: '#/settings' }, 'Settings'), ' and sync first.'),
  );
}

export async function calendarView() {
  const project = P.get();
  if (!P.isSetUp()) return h('div', { class: 'pad' }, setupCard());

  const { startDate, length } = project.settings;
  const keys = rangeKeys(startDate, length);
  const inbox = await M.inboxItems();
  const inboxByDay = new Map();
  for (const it of inbox) inboxByDay.set(it.dayKey, (inboxByDay.get(it.dayKey) || 0) + 1);
  const filled = keys.filter((k) => P.getDay(k)).length;
  const today = todayKey();

  // group into months
  const months = [];
  for (const k of keys) {
    const d = fromKey(k);
    const id = `${d.getFullYear()}-${d.getMonth()}`;
    if (!months.length || months.at(-1).id !== id) months.push({ id, y: d.getFullYear(), m: d.getMonth(), keys: [] });
    months.at(-1).keys.push(k);
  }

  const missingPast = keys.filter((k) => k < today && !P.getDay(k)).length;
  const summary = h('section', { class: 'summary' },
    h('div', { class: 'stat' }, h('strong', {}, `${filled}`), h('span', {}, ` of ${length} days filled`)),
    h('div', { class: 'progress' }, h('div', { style: { width: `${(filled / length) * 100}%` } })),
    missingPast ? h('p', { class: 'muted small' }, `${missingPast} past day${missingPast === 1 ? '' : 's'} still empty.`) : null,
    inbox.length ? h('a', { class: 'pill', href: '#/inbox' }, `${inbox.length} item${inbox.length === 1 ? '' : 's'} in your inbox`) : null,
  );

  const actions = h('div', { class: 'row wrap cal-actions' },
      keys.includes(today) && !P.getDay(today) ? h('a', { class: 'btn primary', href: `#/day/${today}` }, "Pick today's second") : null,
      h('button', { class: 'btn', onclick: async () => {
        const { nextDayToFill } = await import('./day.js');
        const k = await nextDayToFill('0000-00-00');
        if (k) location.hash = `#/day/${k}`;
        else errorToast(new Error('No days with clips waiting. Share some from Google Photos first.'));
      } }, 'Fill days from inbox ›'));

  let todayEl = null;
  const monthEls = months.map((mo) => {
    const first = fromKey(mo.keys[0]);
    const lead = (first.getDay() + 6) % 7; // Monday first
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h('div', { class: 'cell blank' }));
    for (const k of mo.keys) {
      const day = P.getDay(k);
      const n = inboxByDay.get(k) || 0;
      const cell = h('a', {
        href: `#/day/${k}`,
        class: `cell${day ? ' filled' : ''}${k === today ? ' today' : ''}${k > today ? ' future' : ''}`,
        style: day?.thumb ? { backgroundImage: `url(${day.thumb})` } : null,
        title: k,
      },
      h('span', { class: 'num' }, fromKey(k).getDate()),
      !day && n ? h('span', { class: 'dot', title: `${n} in inbox` }, n) : null,
      day?.kind === 'photos' ? h('span', { class: 'kind' }, '▣') : null);
      if (k === today) todayEl = cell;
      cells.push(cell);
    }
    return h('section', { class: 'month' },
      h('h3', {}, `${monthName(mo.m)} ${mo.y}`),
      h('div', { class: 'weekdays' }, ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => h('span', {}, d))),
      h('div', { class: 'grid' }, cells));
  });

  const el = h('div', { class: 'calendar pad' }, summary, actions, monthEls,
    h('p', { class: 'muted small center' }, `Ends ${addDays(startDate, length - 1)}`));
  if (todayEl) setTimeout(() => todayEl.scrollIntoView({ block: 'center' }), 50);
  return el;
}
