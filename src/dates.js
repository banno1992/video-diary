// Dates are stored as local 'YYYY-MM-DD' strings so a day never shifts
// because of time zones.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pad = (n) => String(n).padStart(2, '0');

export function toKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function fromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12); // midday avoids DST edge cases
}

export function addDays(key, n) {
  const d = fromKey(key);
  d.setDate(d.getDate() + n);
  return toKey(d);
}

export function diffDays(a, b) {
  return Math.round((fromKey(b) - fromKey(a)) / 86400000);
}

export function todayKey() {
  return toKey(new Date());
}

export function rangeKeys(startKey, length) {
  const out = [];
  for (let i = 0; i < length; i++) out.push(addDays(startKey, i));
  return out;
}

export function monthName(m, short = false) {
  return short ? MONTHS[m].slice(0, 3) : MONTHS[m];
}

export function weekdayName(w, short = false) {
  return short ? WEEKDAYS[w].slice(0, 3) : WEEKDAYS[w];
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// Age between start and date, as "3 months 2 weeks" style text.
export function ageText(startKey, key) {
  const s = fromKey(startKey);
  const d = fromKey(key);
  let months = (d.getFullYear() - s.getFullYear()) * 12 + d.getMonth() - s.getMonth();
  if (d.getDate() < s.getDate()) months--;
  const anchor = new Date(s);
  anchor.setMonth(s.getMonth() + months);
  const days = Math.round((d - anchor) / 86400000);
  const weeks = Math.floor(days / 7);
  const parts = [];
  if (months > 0) parts.push(`${months} month${months === 1 ? '' : 's'}`);
  if (weeks > 0) parts.push(`${weeks} week${weeks === 1 ? '' : 's'}`);
  if (!parts.length) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  return parts.join(' ');
}

// Tokens for the date overlay template.
export const TOKENS = [
  ['{D}', 'day of month (7)'],
  ['{Do}', 'day with suffix (7th)'],
  ['{DD}', 'day, 2 digits (07)'],
  ['{M}', 'month number (2)'],
  ['{MM}', 'month, 2 digits (02)'],
  ['{MMM}', 'short month (Feb)'],
  ['{MMMM}', 'month (February)'],
  ['{YY}', 'year, 2 digits (26)'],
  ['{YYYY}', 'year (2026)'],
  ['{ddd}', 'short weekday (Sat)'],
  ['{dddd}', 'weekday (Saturday)'],
  ['{N}', 'day number from start (1)'],
  ['{age}', 'age (3 months 2 weeks)'],
];

export function formatTemplate(template, key, startKey) {
  const d = fromKey(key);
  const map = {
    D: d.getDate(),
    Do: ordinal(d.getDate()),
    DD: pad(d.getDate()),
    M: d.getMonth() + 1,
    MM: pad(d.getMonth() + 1),
    MMM: monthName(d.getMonth(), true),
    MMMM: monthName(d.getMonth()),
    YY: String(d.getFullYear()).slice(2),
    YYYY: d.getFullYear(),
    ddd: weekdayName(d.getDay(), true),
    dddd: weekdayName(d.getDay()),
    N: startKey ? diffDays(startKey, key) + 1 : '',
    age: startKey ? ageText(startKey, key) : '',
  };
  return template.replace(/\{(Do|DD|D|MMMM|MMM|MM|M|YYYY|YY|dddd|ddd|N|age)\}/g, (_, t) => String(map[t]));
}
