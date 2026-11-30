// Text normalization and value parsers used for grounding.
// Dependency-free (Node 18+). Every function here is pure.

const DASHES = /[‐-―−ーｰ﹣]/g; // hyphens, minus, long vowel marks used as dashes
const TILDES = /[〜〰～~]/g;                     // 〜 〰 ～ ~

/** NFKC (full-width -> half-width), unify dashes/tildes, collapse whitespace, lowercase. */
export function normalize(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(DASHES, '-')
    .replace(TILDES, '~')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** normalize() and then drop all whitespace: robust to line breaks in pasted PDFs. */
export function compact(s) {
  return normalize(s).replace(/ /g, '');
}

/** Is `quote` a verbatim substring of `source` after normalization? */
export function quoteInSource(quote, source) {
  const q = compact(quote);
  if (!q) return false;
  return compact(source).includes(q);
}

// ---------------------------------------------------------------- times

const pad2 = (n) => String(n).padStart(2, '0');

/** All times found in a text, as {hhmm, index, end}. Handles 11:35, 11時35分, 10時, 午後2時, 2:30 PM, 正午. */
export function findTimes(text) {
  const t = normalize(text);
  const out = [];
  const re = /(?:(午前|午後|am|pm)\s*)?(\d{1,2})\s*(?::|時(?!間))\s*(\d{2})?\s*(分)?\s*(am|pm|a\.m\.|p\.m\.)?|(正午)/g;
  let m;
  while ((m = re.exec(t))) {
    if (m[6]) { out.push({ hhmm: '12:00', index: m.index, end: m.index + m[0].length }); continue; }
    const usedColon = /:/.test(m[0]);
    if (usedColon && m[3] === undefined) continue;            // "10:" alone is not a time
    // avoid matching inside longer numbers such as 2026:... or ratios
    const before = t[m.index - 1];
    if (before && /\d/.test(before)) continue;
    let h = Number(m[2]);
    const min = m[3] === undefined ? 0 : Number(m[3]);
    const pre = m[1];
    const suf = (m[5] || '').replace(/\./g, '');
    const mer = pre === '午後' || pre === 'pm' || suf === 'pm' ? 'pm'
      : pre === '午前' || pre === 'am' || suf === 'am' ? 'am' : null;
    if (mer === 'pm' && h < 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
    if (h > 24 || min > 59) continue;
    // a bare "3時" style needs the 時 marker; a colon form needs minutes — both enforced above
    out.push({ hhmm: `${pad2(h)}:${pad2(min)}`, index: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** Canonical HH:MM or null. Accepts "8:15", "08:15", "8時15分". */
export function canonTime(v) {
  const f = findTimes(v);
  return f.length ? f[0].hhmm : null;
}

// ---------------------------------------------------------------- dates

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
const MON_RE = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

export function isValidYMD(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isISODate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  return !!m && isValidYMD(+m[1], +m[2], +m[3]);
}

/**
 * All dates found in a text: {y|null, m, d, ambiguous?, alt?}.
 * y is null when the text has no year (e.g. "3月12日").
 */
export function findDates(text) {
  const t = normalize(text);
  const out = [];
  const push = (y, m, d, extra = {}) => { if (isValidYMD(y ?? 2000, m, d)) out.push({ y, m, d, ...extra }); };
  let m;
  // 2030-03-12, 2030/3/12, 2030.3.12
  const reIso = /(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})/g;
  while ((m = reIso.exec(t))) push(+m[1], +m[2], +m[3]);
  // 2030年3月12日 / 3月12日
  const reJa = /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
  while ((m = reJa.exec(t))) push(m[1] ? +m[1] : null, +m[2], +m[3]);
  // 12 Mar 2030, 12 March 2030, 12MAR30
  const reDMY = new RegExp(`\\b(\\d{1,2})\\s*(${MON_RE})\\.?,?\\s*(\\d{4}|\\d{2})?\\b`, 'g');
  while ((m = reDMY.exec(t))) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : null;
    push(y, MONTHS[m[2]], +m[1]);
  }
  // Sep 8, 2026 / September 8 2026
  const reMDY = new RegExp(`\\b(${MON_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s*(\\d{4})?\\b`, 'g');
  while ((m = reMDY.exec(t))) push(m[3] ? +m[3] : null, MONTHS[m[1]], +m[2]);
  // 3/12 (no year) — Japanese style month/day; and dd/mm/yyyy vs mm/dd/yyyy (ambiguous)
  const reSlash = /(?<![\d/.-])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?![\d/])/g;
  while ((m = reSlash.exec(t))) {
    const a = +m[1], b = +m[2], y = m[3] ? +m[3] : null;
    if (y === null) push(null, a, b);
    else {
      push(y, a, b, a !== b && a <= 12 && b <= 12 ? { ambiguous: true } : {});
      if (a !== b && a <= 12 && b <= 12) push(y, b, a, { ambiguous: true });
      else if (a > 12) push(y, b, a);
    }
  }
  return out;
}

/** Day-of-week hints in a text: 0=Sun..6=Sat, or [] */
export function findWeekdays(text) {
  const t = normalize(text);
  const out = [];
  const ja = /[(（]\s*([日月火水木金土])\s*(?:曜日?)?\s*[)）]|([日月火水木金土])曜日?/g;
  const jaMap = { 日: 0, 月: 1, 火: 2, 水: 3, 木: 4, 金: 5, 土: 6 };
  let m;
  while ((m = ja.exec(t))) out.push(jaMap[m[1] || m[2]]);
  const en = /\b(sun|mon|tue|wed|thu|fri|sat)(?:day|sday|nesday|rsday|urday)?\b/g;
  const enMap = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  while ((m = en.exec(t))) out.push(enMap[m[1]]);
  return out;
}

export function weekdayOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

// ---------------------------------------------------------------- prices

const CUR_TOKENS = [
  ['S$', 'SGD'], ['SGD', 'SGD'], ['US$', 'USD'], ['USD', 'USD'], ['JPY', 'JPY'], ['¥', 'JPY'], ['円', 'JPY'],
  ['EUR', 'EUR'], ['€', 'EUR'], ['GBP', 'GBP'], ['£', 'GBP'], ['MYR', 'MYR'], ['RM', 'MYR'], ['THB', 'THB'], ['฿', 'THB'],
  ['KRW', 'KRW'], ['₩', 'KRW'], ['TWD', 'TWD'], ['NT$', 'TWD'], ['HKD', 'HKD'], ['HK$', 'HKD'], ['AUD', 'AUD'], ['A$', 'AUD'],
  ['$', '$'],
];

function curFrom(tok) {
  if (!tok) return null;
  const up = tok.toUpperCase();
  for (const [k, v] of CUR_TOKENS) if (up === k.toUpperCase()) return v;
  return null;
}

/** All {amount, currency} pairs in a text. currency "$" means an unqualified dollar sign. */
export function findPrices(text) {
  const t = String(text ?? '').normalize('NFKC').replace(/\s+/g, ' ');
  const out = [];
  const curAlt = 'S\\$|US\\$|NT\\$|HK\\$|A\\$|SGD|USD|JPY|EUR|GBP|MYR|THB|KRW|TWD|HKD|AUD|RM|¥|€|£|฿|₩|\\$';
  const num = '(\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(\\d{1,2}))?';
  const pre = new RegExp(`(${curAlt})\\s*${num}`, 'g');
  const post = new RegExp(`${num}\\s*(${curAlt}|円)`, 'g');
  let m;
  const seen = new Set();
  const add = (amtStr, dec, cur, idx) => {
    const amount = Number(amtStr.replace(/,/g, '') + (dec ? '.' + dec : ''));
    const currency = curFrom(cur);
    if (!currency || !Number.isFinite(amount)) return;
    const key = `${idx}:${amount}:${currency}`;
    if (!seen.has(key)) { seen.add(key); out.push({ amount, currency }); }
  };
  while ((m = pre.exec(t))) add(m[2], m[3], m[1], m.index);
  while ((m = post.exec(t))) add(m[1], m[2], m[3], m.index);
  return out;
}

export function canonCurrency(c) {
  const v = curFrom(String(c ?? '').trim());
  return v && v !== '$' ? v : (String(c ?? '').trim().toUpperCase() || null);
}

// ---------------------------------------------------------------- booking refs

/** Canonical form of a booking reference: NFKC, unified dashes, no spaces, upper case. */
export function canonRef(v) {
  return String(v ?? '').normalize('NFKC').replace(DASHES, '-').replace(/\s+/g, '').toUpperCase();
}

/** Does the reference appear in the text as a whole token (not inside a longer alphanumeric run)? */
export function refInText(ref, text) {
  const r = canonRef(ref);
  if (r.length < 3) return false;
  const t = String(text ?? '').normalize('NFKC').replace(DASHES, '-').toUpperCase();
  const esc = r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Z0-9])${esc}([^A-Z0-9]|$)`).test(t);
}
