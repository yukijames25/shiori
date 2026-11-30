#!/usr/bin/env node
// Validate itinerary JSON against agency/SCHEMA.md.
//
//   node agency/validate.mjs <trip.json> [--strict] [--json]
//   import { validate } from './agency/validate.mjs';  validate(trip) -> { errors: [], warnings: [] }
//
// Each issue is { path, message }. Exit code: 0 = no errors, 1 = errors, 2 = file unreadable / not JSON.
// --strict turns src.kind "ai" (unverified) from a warning into an error.
// Also accepts the importer's output ({ kind: "fragment", bookings, days }).
// Dependency-free, Node 18+.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SECTION_KINDS = ['timeline', 'route', 'flights', 'bookings', 'meals', 'legs', 'notes', 'budget', 'promo', 'checklist'];
export const SRC_KINDS = ['booking', 'official', 'timetable', 'user', 'ai'];
const MODES = ['transit', 'walking', 'driving'];
const BOOKING_STATUS = ['confirmed', 'changed', 'cancelled'];

const TIME_FIELD = /^\s*(\d{1,2})[:：](\d{2})\s*$/;
const TIME_IN_TEXT = /(?<![\d.])(\d{1,2})[:：]([0-5]\d)(?!\d)/;
const PRICE_IN_TEXT = /(S\$|US\$|NT\$|HK\$|\$|¥|￥|€|£|\b(?:SGD|JPY|USD|EUR|GBP|MYR|THB|KRW|TWD|HKD|AUD)\b)\s?\d|\d[\d,.]*\s?(?:円|ドル|元|ウォン|バーツ)/;
const BOOKING_KEYWORD = /(予約番号|予約\s*No\.?|予約ID|確認番号|管理番号|booking\s*(?:ref(?:erence)?|id|no\.?|number|code)|reservation\s*(?:no\.?|number|id|code)|confirmation\s*(?:no\.?|number|code)|\bPNR\b)\s*[:：#]?\s*(?:\*\*)?\s*#?([A-Za-z0-9][A-Za-z0-9-]{3,})/gi;
const BOOKING_HASH = /#([A-Za-z]*\d[A-Za-z0-9-]*|[A-Za-z]+-\d[A-Za-z0-9-]*)/g;

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isStr = (x) => typeof x === 'string' && x.trim() !== '';

export function isISODate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Extract booking-number-like tokens from free text. */
export function findBookingRefs(text) {
  const t = String(text ?? '').normalize('NFKC');
  const out = new Set();
  let m;
  const k = new RegExp(BOOKING_KEYWORD.source, 'gi');
  while ((m = k.exec(t))) if (/\d/.test(m[2]) || /^[A-Z0-9]{5,8}$/.test(m[2])) out.add(m[2].toUpperCase());
  const h = new RegExp(BOOKING_HASH.source, 'g');
  while ((m = h.exec(t))) if (m[1].length >= 4) out.add(m[1].toUpperCase());
  return [...out];
}

/**
 * @param {object} trip
 * @param {{strict?: boolean}} opts
 * @returns {{errors: {path:string,message:string}[], warnings: {path:string,message:string}[]}}
 */
export function validate(trip, opts = {}) {
  const errors = [];
  const warnings = [];
  const err = (p, m) => errors.push({ path: p, message: m });
  const warn = (p, m) => warnings.push({ path: p, message: m });
  const textRefs = [];          // { ref, path, sourced }
  const bookingRefs = new Set(); // refs that appear on booking-sourced items

  if (!isObj(trip)) { err('$', 'top level must be a JSON object'); return { errors, warnings }; }
  const fragment = trip.kind === 'fragment';

  // ------------------------------------------------------------ helpers
  function checkSrc(src, p, { required = false, why = '' } = {}) {
    if (src === undefined || src === null) {
      if (required) err(p, `has ${why} but no src (where was this checked?)`);
      return false;
    }
    if (!isObj(src)) { err(`${p}.src`, 'src must be an object { kind, ref, checked }'); return false; }
    if (!SRC_KINDS.includes(src.kind)) err(`${p}.src.kind`, `unknown src kind ${JSON.stringify(src.kind)} (use ${SRC_KINDS.join(' | ')})`);
    if (!isStr(src.ref)) warn(`${p}.src.ref`, 'src.ref is empty: say where the value was checked');
    if (src.checked === undefined) warn(`${p}.src.checked`, 'src.checked is missing');
    else if (!isISODate(src.checked)) err(`${p}.src.checked`, `bad date ${JSON.stringify(src.checked)} (YYYY-MM-DD)`);
    if (src.kind === 'ai') (opts.strict ? err : warn)(`${p}.src`, `unverified value (src.kind "ai")${why ? ` — ${why}` : ''}`);
    return true;
  }

  function checkCoord(at, p, required = false) {
    if (at === undefined || at === null) { if (required) err(p, 'coordinates are required [lat, lng]'); return; }
    if (!Array.isArray(at) || at.length !== 2 || !at.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      err(p, `coordinates must be [lat, lng] numbers, got ${JSON.stringify(at)}`); return;
    }
    const [lat, lng] = at;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      const swapped = lng >= -90 && lng <= 90 && lat >= -180 && lat <= 180;
      err(p, `coordinates out of range ${JSON.stringify(at)}${swapped ? ' — looks like [lng, lat]; the schema is [lat, lng]' : ''}`);
      return;
    }
    if (lat === 0 && lng === 0) warn(p, 'coordinates are [0, 0] (placeholder?)');
  }

  function checkDate(v, p, required = true) {
    if (v === undefined || v === null || v === '') { if (required) err(p, 'date is required (YYYY-MM-DD)'); return false; }
    if (!isISODate(v)) { err(p, `bad date ${JSON.stringify(v)} (YYYY-MM-DD, real calendar date)`); return false; }
    return true;
  }

  function req(obj, key, p, label = key) {
    if (obj[key] === undefined || obj[key] === null || (typeof obj[key] === 'string' && !obj[key].trim())) { err(`${p}.${key}`, `missing required field "${label}"`); return false; }
    return true;
  }

  function textOf(item, keys) { return keys.map((k) => (typeof item[k] === 'string' ? item[k] : '')).join(' '); }

  /**
   * この項目の時刻・金額は「予定・見積もり」か？（true なら出典がなくてもエラーにしない）
   * 例：「07:15 起床・朝食」「土産物 S$30〜45」は自分たちで決めた予定・見積もり。
   *     「08:10 ZZ301 発」「入館料 880円」は外の事実なので出典が要る。
   */
function isPlanned(item) {
    if (item.planned === true) return true;
    if (item.line || item.from || item.hours) return false;
    const text = `${item.title ?? ''} ${item.name ?? ''} ${item.label ?? ''} ${item.note ?? ''} ${item.desc ?? ''}`;
    const isTransit = /(便|線|駅|空港|バス|新幹線|特急|フェリー|乗換|[A-Z]{2}\d{2,4}|[駅港]発|[駅港]着)/.test(text);
    if (item.time) return !isTransit && /^(起床|就寝|朝食|昼食|夕食|休憩|自由行動|散策|集合|出発|到着)/.test(text.trim());
    return /[〜~～]|約|目安|前後/.test(`${item.price ?? ''} ${item.amount ?? ''} ${text}`);
  }

  /** item-level fact check: structured time/price needs src; free-text time/price without src is a warning. */
  function factItem(item, p, { timeKeys = [], priceKeys = [], textKeys = [] }) {
    const hasSrc = item.src !== undefined && item.src !== null;
    let why = '';
    for (const k of timeKeys) {
      const v = item[k];
      if (typeof v !== 'string' || !v.trim()) continue;
      const m = TIME_FIELD.exec(v);
      if (m) {
        if (+m[1] > 24 || +m[2] > 59) err(`${p}.${k}`, `bad time ${JSON.stringify(v)}`);
        why = why || `a time (${k}: ${v})`;
      } else if (TIME_IN_TEXT.test(v)) why = why || `a time (${k}: ${v})`;
      else if (k === 'time') warn(`${p}.${k}`, `time ${JSON.stringify(v)} is not HH:MM`);
    }
    for (const k of priceKeys) {
      const v = item[k];
      if ((typeof v === 'number') || (typeof v === 'string' && /\d/.test(v))) why = why || `a price (${k}: ${v})`;
    }
    checkSrc(item.src, p, { required: !!why && !isPlanned(item), why });
    if (!hasSrc && !why) {
      const t = textOf(item, textKeys);
      if (TIME_IN_TEXT.test(t)) warn(p, 'text mentions a time but the item has no src');
      else if (PRICE_IN_TEXT.test(t)) warn(p, 'text mentions a price but the item has no src');
    }
    for (const k of textKeys) if (typeof item[k] === 'string') scanRefs(item[k], `${p}.${k}`, item.src);
  }

  function scanRefs(text, p, src) {
    for (const ref of findBookingRefs(text)) {
      const sourced = isObj(src) && src.kind === 'booking';
      if (sourced) bookingRefs.add(ref);
      textRefs.push({ ref, path: p, sourced });
    }
  }

  // ------------------------------------------------------------ top level
  if (trip.version === undefined) err('version', 'missing required field "version"');
  else if (trip.version !== 1) warn('version', `version ${JSON.stringify(trip.version)} (this validator knows version 1)`);

  let start = null, end = null;
  if (!fragment) {
    if (!isObj(trip.agency)) err('agency', 'missing required object "agency"');
    else req(trip.agency, 'name', 'agency');
    if (!isObj(trip.trip)) err('trip', 'missing required object "trip"');
    else {
      const t = trip.trip;
      req(t, 'title', 'trip');
      if (checkDate(t.start, 'trip.start')) start = t.start;
      if (checkDate(t.end, 'trip.end')) end = t.end;
      if (start && end && start > end) err('trip', `start ${start} is after end ${end}`);
      if (!isStr(t.timezone)) warn('trip.timezone', 'timezone is missing');
      if (t.currency !== undefined) {
        if (!isObj(t.currency)) err('trip.currency', 'currency must be an object');
        else {
          const c = t.currency;
          if (c.rate !== undefined) {
            if (typeof c.rate !== 'number' || !(c.rate > 0)) err('trip.currency.rate', `rate must be a positive number, got ${JSON.stringify(c.rate)}`);
            // Same currency on both sides: rate 1 is an identity, not a looked-up fact.
            const identity = isStr(c.local) && c.local === c.home && c.rate === 1;
            if (isStr(c.local) && c.local === c.home && c.rate !== 1) err('trip.currency.rate', `local and home are both ${c.local}, so rate must be 1`);
            if (!identity) checkSrc(c.rateSrc, 'trip.currency.rateSrc', { required: true, why: 'an exchange rate' });
          }
        }
      }
      if (t.base !== undefined) {
        if (!isObj(t.base)) err('trip.base', 'base must be an object');
        else { req(t.base, 'name', 'trip.base'); checkCoord(t.base.at, 'trip.base.at'); }
      }
      if (t.rev !== undefined && !isObj(t.rev)) err('trip.rev', 'rev must be { version, note }');
    }
  }

  // ------------------------------------------------------------ bookings (importer output, optional)
  if (trip.bookings !== undefined) {
    if (!Array.isArray(trip.bookings)) err('bookings', 'bookings must be an array');
    else trip.bookings.forEach((b, i) => {
      const p = `bookings[${i}]`;
      if (!isObj(b)) { err(p, 'booking must be an object'); return; }
      if (b.status !== undefined && !BOOKING_STATUS.includes(b.status)) err(`${p}.status`, `unknown status ${JSON.stringify(b.status)}`);
      if (b.ref !== undefined && b.ref !== null) {
        if (!isStr(b.ref)) err(`${p}.ref`, 'ref must be a string');
        else if (!isObj(b.src) || b.src.kind !== 'booking') err(`${p}.ref`, 'booking number without a booking src');
        else bookingRefs.add(String(b.ref).normalize('NFKC').toUpperCase());
      }
      checkSrc(b.src, p, { required: b.ref !== undefined && b.ref !== null, why: 'a booking number' });
      (Array.isArray(b.events) ? b.events : []).forEach((e, j) => {
        const ep = `${p}.events[${j}]`;
        if (!isObj(e)) { err(ep, 'event must be an object'); return; }
        checkDate(e.date, `${ep}.date`);
        factItem(e, ep, { timeKeys: ['time'] });
      });
      (Array.isArray(b.prices) ? b.prices : []).forEach((pr, j) => {
        const pp = `${p}.prices[${j}]`;
        if (!isObj(pr)) { err(pp, 'price must be an object'); return; }
        if (typeof pr.amount !== 'number' || !Number.isFinite(pr.amount)) err(`${pp}.amount`, 'amount must be a number');
        if (!isStr(pr.currency)) err(`${pp}.currency`, 'currency is required');
        checkSrc(pr.src, pp, { required: true, why: 'a price' });
      });
    });
  }

  // ------------------------------------------------------------ days
  if (!Array.isArray(trip.days)) err('days', 'missing required array "days"');
  else {
    if (!fragment && !trip.days.length) err('days', 'days is empty');
    const seen = new Set();
    let prev = null;
    trip.days.forEach((day, di) => {
      const p = `days[${di}]`;
      if (!isObj(day)) { err(p, 'day must be an object'); return; }
      if (checkDate(day.date, `${p}.date`)) {
        if (seen.has(day.date)) warn(`${p}.date`, `duplicate day ${day.date}`);
        seen.add(day.date);
        if (prev && day.date < prev) warn(`${p}.date`, `days are not in date order (${day.date} after ${prev})`);
        prev = day.date;
        if (start && end && (day.date < start || day.date > end)) err(`${p}.date`, `${day.date} is outside the trip ${start}..${end}`);
      }
      if (!fragment) {
        if (!isStr(day.label)) warn(`${p}.label`, 'label is missing');
        if (!isStr(day.title)) warn(`${p}.title`, 'title is missing');
      }
      if (typeof day.now === 'string') scanRefs(day.now, `${p}.now`, null);
      if (day.chips !== undefined && !(Array.isArray(day.chips) && day.chips.every((c) => typeof c === 'string'))) err(`${p}.chips`, 'chips must be an array of strings');
      if (day.routeLink !== undefined) {
        const r = day.routeLink;
        if (!isObj(r)) err(`${p}.routeLink`, 'routeLink must be an object');
        else {
          checkCoord(r.from, `${p}.routeLink.from`, true);
          checkCoord(r.to, `${p}.routeLink.to`, true);
          if (r.mode !== undefined && !MODES.includes(r.mode)) err(`${p}.routeLink.mode`, `unknown mode ${JSON.stringify(r.mode)}`);
          if (r.via !== undefined) (Array.isArray(r.via) ? r.via : [r.via]).forEach((v, k) => checkCoord(v, `${p}.routeLink.via[${k}]`, true));
        }
      }
      if (day.map !== undefined) {
        const m = day.map;
        if (!isObj(m)) err(`${p}.map`, 'map must be an object');
        else {
          const pins = new Set();
          (Array.isArray(m.pins) ? m.pins : []).forEach((pin, k) => {
            const pp = `${p}.map.pins[${k}]`;
            if (!isObj(pin)) { err(pp, 'pin must be an object'); return; }
            req(pin, 'n', pp);
            if (pin.n !== undefined) { if (pins.has(String(pin.n))) warn(`${pp}.n`, `duplicate pin number ${pin.n}`); pins.add(String(pin.n)); }
            checkCoord(pin.at, `${pp}.at`, true);
          });
          (Array.isArray(m.lines) ? m.lines : []).forEach((ln, k) => {
            const lp = `${p}.map.lines[${k}]`;
            if (!isObj(ln)) { err(lp, 'line must be an object'); return; }
            for (const end2 of ['from', 'to']) if (!pins.has(String(ln[end2]))) err(`${lp}.${end2}`, `line refers to pin ${JSON.stringify(ln[end2])} which does not exist`);
          });
        }
      }
      if (!Array.isArray(day.sections)) err(`${p}.sections`, 'missing required array "sections"');
      else day.sections.forEach((s, si) => checkSection(s, `${p}.sections[${si}]`));
    });
  }

  if (trip.memo !== undefined) {
    if (!isObj(trip.memo)) err('memo', 'memo must be an object');
    else if (!Array.isArray(trip.memo.sections)) err('memo.sections', 'missing required array "sections"');
    else trip.memo.sections.forEach((s, si) => checkSection(s, `memo.sections[${si}]`));
  }

  // ------------------------------------------------------------ sections
  function checkSection(s, p) {
    if (!isObj(s)) { err(p, 'section must be an object'); return; }
    if (!isStr(s.kind)) { err(`${p}.kind`, 'missing required field "kind"'); return; }
    if (!SECTION_KINDS.includes(s.kind)) { err(`${p}.kind`, `unknown section kind ${JSON.stringify(s.kind)} (known: ${SECTION_KINDS.join(', ')})`); return; }
    if (!fragment && !isStr(s.title)) warn(`${p}.title`, 'title is missing');
    const arr = (key) => {
      if (!Array.isArray(s[key])) { err(`${p}.${key}`, `${s.kind} section needs an array "${key}"`); return []; }
      return s[key];
    };
    const objItems = (key, fn) => arr(key).forEach((it, i) => {
      const ip = `${p}.${key}[${i}]`;
      if (!isObj(it)) { err(ip, 'item must be an object'); return; }
      fn(it, ip);
    });
    switch (s.kind) {
      case 'timeline':
        objItems('items', (it, ip) => { req(it, 'title', ip); factItem(it, ip, { timeKeys: ['time'], textKeys: ['title', 'note'] }); });
        break;
      case 'flights':
      case 'bookings': // SCHEMA.md: same shape as flights, used for the booking summary
        objItems('items', (it, ip) => { req(it, 'title', ip); factItem(it, ip, { timeKeys: ['title', 'note'], textKeys: ['title', 'note', 'tag'] }); });
        break;
      case 'route':
        objItems('steps', (st, ip) => {
          if (st.type === 'stop') req(st, 'name', ip);
          else if (st.type === 'leg') req(st, 'line', ip);
          else err(`${ip}.type`, `step type must be "stop" or "leg", got ${JSON.stringify(st.type)}`);
          factItem(st, ip, { textKeys: ['name', 'sub', 'tip', 'line', 'dir', 'facts'] });
        });
        break;
      case 'meals':
        objItems('cands', (c, ip) => {
          req(c, 'name', ip);
          checkCoord(c.at, `${ip}.at`);
          if (c.mode !== undefined && !MODES.includes(c.mode)) err(`${ip}.mode`, `unknown mode ${JSON.stringify(c.mode)}`);
          factItem(c, ip, { timeKeys: ['hours'], priceKeys: ['price'], textKeys: ['name', 'tag', 'desc'] });
        });
        break;
      case 'legs':
        objItems('legs', (l, ip) => {
          req(l, 'title', ip);
          checkCoord(l.from, `${ip}.from`, true);
          checkCoord(l.to, `${ip}.to`, true);
          if (l.mode !== undefined && !MODES.includes(l.mode)) err(`${ip}.mode`, `unknown mode ${JSON.stringify(l.mode)}`);
          factItem(l, ip, { textKeys: ['title', 'note', 'dist'] });
        });
        break;
      case 'notes':
      case 'checklist':
        arr('items').forEach((t, i) => {
          if (typeof t !== 'string') { err(`${p}.items[${i}]`, 'item must be a string'); return; }
          scanRefs(t, `${p}.items[${i}]`, null);
        });
        if (typeof s.tip === 'string') scanRefs(s.tip, `${p}.tip`, null);
        break;
      case 'budget':
        objItems('items', (it, ip) => { req(it, 'label', ip); factItem(it, ip, { priceKeys: ['amount'], textKeys: ['label', 'note'] }); });
        break;
      case 'promo':
        req(s, 'head', p);
        checkCoord(s.at, `${p}.at`);
        if (s.mode !== undefined && !MODES.includes(s.mode)) err(`${p}.mode`, `unknown mode ${JSON.stringify(s.mode)}`);
        if (s.offer !== undefined) {
          if (!isObj(s.offer)) err(`${p}.offer`, 'offer must be { label, href }');
          else {
            req(s.offer, 'href', `${p}.offer`);
            if (isStr(s.offer.href) && !/^(https?:|mailto:|tel:)/i.test(s.offer.href.trim())) err(`${p}.offer.href`, `href must start with https:, http:, mailto: or tel:, got ${JSON.stringify(s.offer.href.slice(0, 40))}`);
          }
        }
        factItem(s, p, { textKeys: ['head', 'body'] });
        (Array.isArray(s.notes) ? s.notes : []).forEach((t, i) => typeof t === 'string' && scanRefs(t, `${p}.notes[${i}]`, s.src));
        break;
    }
  }

  // ------------------------------------------------------------ booking numbers in text
  for (const r of textRefs) {
    if (r.sourced) continue;
    if (bookingRefs.has(r.ref)) warn(r.path, `booking number ${r.ref} is mentioned without a src (it is booking-sourced elsewhere in the trip)`);
    else err(r.path, `booking number ${r.ref} appears in text without a booking src`);
  }

  return { errors, warnings };
}

// ---------------------------------------------------------------- CLI
function isMain() {
  if (!process.argv[1]) return false;
  const a = path.resolve(fileURLToPath(import.meta.url));
  const b = path.resolve(process.argv[1]);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (isMain()) {
  const args = process.argv.slice(2);
  const strict = args.includes('--strict');
  const asJson = args.includes('--json');
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) { process.stderr.write('usage: node agency/validate.mjs <trip.json> [--strict] [--json]\n'); process.exit(2); }
  let trip;
  try { trip = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); }
  catch (e) { process.stderr.write(`cannot read ${file} as JSON: ${e.message}\n`); process.exit(2); }
  const res = validate(trip, { strict });
  if (asJson) process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  else {
    for (const e of res.errors) process.stdout.write(`ERROR ${e.path}: ${e.message}\n`);
    for (const w of res.warnings) process.stdout.write(`warn  ${w.path}: ${w.message}\n`);
    process.stdout.write(`${path.basename(file)}: ${res.errors.length} error(s), ${res.warnings.length} warning(s)\n`);
  }
  process.exit(res.errors.length ? 1 : 0);
}
