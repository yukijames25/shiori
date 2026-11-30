// Grounding: check every value the model extracted against the original document text.
// A value survives only if (1) its quote is a verbatim substring of the document after
// normalization, (2) the value can be read back out of that quote by code, and
// (3) the words around it in the quote do not contradict its role (e.g. a "departure"
// time that sits next to "締切" or "cancel"). Anything else is reported in `issues`.

import {
  normalize, compact, quoteInSource, findTimes, canonTime, findDates, isISODate,
  findWeekdays, weekdayOf, findPrices, canonCurrency, canonRef, refInText,
} from './normalize.mjs';
import { ROLES, TYPES, PRICE_KINDS } from './prompt.mjs';

// ---------------------------------------------------------------- context cues

const CANCEL_CUES = [/キャンセル/, /取消|取り消し/, /\bcancel/, /\brefund/, /返金/, /no-?shows?/];
const OLD_CUES = [/変更前/, /旧(?:時刻|時間|日時|便)/, /\bbefore (the )?change\b/, /\bpreviously\b/, /\boriginally\b/, /\bold (?:time|date)\b/];
const NEW_CUES = [/変更後/, /\bnew\b/, /\bnow\b/, /\bupdated\b/, /\brevised\b/];
const LIMIT_CUES = [/締切|締め切り/, /\bdeadline\b/, /\bclos(?:e|es|ing)\b/, /\bno later than\b/, /\bby\b/,
  /ラストオーダー|\blast order\b/, /開園|開場|開館|\bopens?\b/, /\d+\s*分前/, /\d+\s*時間前/,
  /\b(?:minutes?|mins?|hours?) before\b/, /\bgate\b/];
const EVENT_CUES = [/出発/, /到着/, /\bdepart/, /\barriv/, /お迎え/, /\bpick-?up\b/, /入場枠|入場/, /\bentry\b/,
  /開始/, /\bstarts?\b/, /チェックイン(?!締)/, /\bcheck-?in\b(?! (?:closes|deadline))/, /チェックアウト/, /\bcheck-?out\b/, /日時/, /\btime\b/, /\bends?\b/, /終了/];
const PRICE_NOT_TOTAL_CUES = [/キャンセル/, /\bcancel/, /取消/, /返金/, /\brefund/, /参考/, /目安/, /(?<![予契節集])約/, /\bapprox/, /\breference\b/, /換算/];

const START_ROLES = new Set(['depart', 'arrive', 'start', 'pickup', 'checkin']);

function lastIndexOfAny(text, cues) {
  let best = -1;
  for (const re of cues) {
    const g = new RegExp(re.source, 'g');
    let m;
    while ((m = g.exec(text))) { if (m.index > best) best = m.index; if (m[0] === '') g.lastIndex++; }
  }
  return best;
}
const hasAny = (text, cues) => cues.some((re) => re.test(text));

/** Split a quote into lines / sentences; context checks only look inside the segment holding the value. */
function segments(quote) {
  return String(quote).split(/\r?\n|。|(?<=\.)\s+/).filter((s) => s.trim());
}

/** Returns null if fine, or a reason string. */
function timeContext(quote, hhmm, role, status) {
  for (const seg of segments(quote)) {
    const n = normalize(seg);
    const hit = findTimes(seg).find((t) => t.hhmm === hhmm);
    if (!hit) continue;
    const before = n.slice(0, hit.index);
    const after = n.slice(hit.end);
    if (status !== 'active') return null;
    if (role !== 'cancel_deadline' && hasAny(n, CANCEL_CUES)) return 'context_conflict:cancellation';
    const oldAt = lastIndexOfAny(before, OLD_CUES);
    if (oldAt >= 0 && lastIndexOfAny(before, NEW_CUES) < oldAt) return 'context_conflict:old_value';
    if (START_ROLES.has(role)) {
      const lim = lastIndexOfAny(before, LIMIT_CUES);
      const ev = lastIndexOfAny(before, EVENT_CUES);
      if (lim >= 0 && lim > ev) return 'context_conflict:deadline_or_opening';
      if (role !== 'checkin' && /^\s*(?:まで|までに)/.test(after)) return 'context_conflict:deadline_or_opening';
    }
    return null;
  }
  return null;
}

function dateContext(quote, status, role) {
  if (status !== 'active') return null;
  for (const seg of segments(quote)) {
    if (!findDates(seg).length) continue;
    const n = normalize(seg);
    if (role !== 'cancel_deadline' && hasAny(n, CANCEL_CUES)) return 'context_conflict:cancellation';
    if (hasAny(n, OLD_CUES) && !hasAny(n, NEW_CUES)) return 'context_conflict:old_value';
  }
  return null;
}

// ---------------------------------------------------------------- field checks

function isQV(x) { return x && typeof x === 'object' && 'value' in x; }

/** Every run of digits in `text` must also be a digit run in `quote`. */
function digitsGrounded(text, quote) {
  const q = new Set((String(quote).normalize('NFKC').match(/\d+/g) || []).map((d) => String(Number(d))));
  return (String(text).normalize('NFKC').match(/\d+/g) || []).every((d) => q.has(String(Number(d))));
}

function checkQuote(qv, src) {
  if (!isQV(qv) || qv.value === null || qv.value === undefined || qv.value === '') return 'empty';
  if (typeof qv.quote !== 'string' || !qv.quote.trim()) return 'missing_quote';
  if (!quoteInSource(qv.quote, src)) return 'quote_not_in_source';
  return null;
}

export function checkTime(qv, src, role = 'start', status = 'active') {
  const e = checkQuote(qv, src); if (e) return { reason: e };
  const v = canonTime(String(qv.value));
  if (!v || !/^\d{1,2}:\d{2}$/.test(String(qv.value).normalize('NFKC').trim())) return { reason: 'invalid_format' };
  if (!findTimes(qv.quote).some((t) => t.hhmm === v)) return { reason: 'value_not_in_quote' };
  const c = timeContext(qv.quote, v, role, status);
  if (c) return { reason: c };
  return { value: v };
}

export function checkDate(qv, src, status = 'active', role = 'start') {
  const e = checkQuote(qv, src); if (e) return { reason: e };
  const v = String(qv.value).trim();
  if (!isISODate(v)) return { reason: 'invalid_format' };
  const [y, m, d] = v.split('-').map(Number);
  const found = findDates(qv.quote);
  const warnings = [];
  let ok = found.some((f) => f.y === y && f.m === m && f.d === d && !f.ambiguous);
  if (!ok && found.some((f) => f.y === y && f.m === m && f.d === d && f.ambiguous)) { ok = true; warnings.push('ambiguous_day_month'); }
  if (!ok && found.some((f) => f.y === null && f.m === m && f.d === d)) {
    // year not written next to the date: it must be written somewhere else in the same document
    const yearInDoc = findDates(src).some((f) => f.y === y) || new RegExp(`(^|\\D)${y}\\s*年`).test(src.normalize('NFKC'));
    if (!yearInDoc) return { reason: 'year_not_in_document' };
    ok = true; warnings.push('year_inferred_from_document');
  }
  if (!ok) return { reason: 'value_not_in_quote' };
  const wds = findWeekdays(qv.quote);
  if (wds.length && !wds.includes(weekdayOf(v))) warnings.push('weekday_mismatch_in_source');
  const c = dateContext(qv.quote, status, role);
  if (c) return { reason: c };
  return { value: v, warnings };
}

export function checkPrice(p, src) {
  const qv = p && p.amount;
  const e = checkQuote(qv, src); if (e) return { reason: e };
  const amount = Number(String(qv.value).normalize('NFKC').replace(/[,\s]/g, ''));
  if (!Number.isFinite(amount)) return { reason: 'invalid_format' };
  const cur = canonCurrency(p.currency);
  const found = findPrices(qv.quote);
  const warnings = [];
  let ok = found.some((f) => f.amount === amount && f.currency === cur);
  if (!ok && found.some((f) => f.amount === amount && f.currency === '$')) { ok = true; warnings.push('ambiguous_dollar_sign'); }
  if (!ok) return { reason: found.some((f) => f.amount === amount) ? 'currency_not_in_quote' : 'value_not_in_quote' };
  if ((p.kind === 'total' || p.kind === 'per_person')) {
    const seg = segments(qv.quote).find((s) => findPrices(s).some((f) => f.amount === amount)) || qv.quote;
    if (hasAny(normalize(seg), PRICE_NOT_TOTAL_CUES)) return { reason: 'context_conflict:not_a_charge' };
  }
  return { value: { amount, currency: cur }, warnings };
}

export function checkRef(qv, src) {
  const e = checkQuote(qv, src); if (e) return { reason: e };
  const v = canonRef(qv.value).replace(/^#/, '');
  if (!/^[A-Z0-9][A-Z0-9\-/.]{2,}$/.test(v)) return { reason: 'invalid_format' };
  if (!refInText(v, qv.quote)) return { reason: 'value_not_in_quote' };
  if (!refInText(v, src)) return { reason: 'value_not_in_source_as_token' };
  return { value: v };
}

export function checkFlightNo(qv, src) {
  const e = checkQuote(qv, src); if (e) return { reason: e };
  const v = canonRef(qv.value);
  const m = /^([A-Z0-9]{2})(\d{1,4})$/.exec(v);
  if (!m) return { reason: 'invalid_format' };
  const re = new RegExp(`(^|[^A-Z0-9])${m[1]}\\s*0*${Number(m[2])}(?!\\d)`);
  const q = String(qv.quote).normalize('NFKC').toUpperCase();
  if (!re.test(q)) return { reason: 'value_not_in_quote' };
  return { value: `${m[1]}${Number(m[2])}` };
}

/** name / place: the value itself must be in the document. */
export function checkVerbatimText(qv, src) {
  const e = checkQuote(qv, src); if (e) return { reason: e };
  const v = String(qv.value).trim();
  if (!quoteInSource(v, src)) return { reason: 'value_not_in_source' };
  return { value: v };
}

/** notes: may paraphrase, but every number must come from the quote. */
export function checkNote(qv, src) {
  const e = checkQuote(qv, src); if (e) return { reason: e };
  const v = String(qv.value).trim();
  if (!digitsGrounded(v, qv.quote)) return { reason: 'number_not_in_quote' };
  return { value: v };
}

// ---------------------------------------------------------------- whole extraction

/**
 * @param {object} extraction  parsed model output {documents:[...]}
 * @param {{id:string,text:string}[]} docs
 * @param {{keepUnverified?:boolean}} opts
 * @returns {{bookings:object[], issues:object[], warnings:object[]}}
 */
export function groundExtraction(extraction, docs, opts = {}) {
  const issues = [];
  const warnings = [];
  const bookings = [];
  const byId = new Map(docs.map((d) => [d.id, d]));
  const list = Array.isArray(extraction?.documents) ? extraction.documents : [];
  if (!Array.isArray(extraction?.documents)) issues.push({ doc: null, path: 'documents', field: 'documents', reason: 'model_output_has_no_documents_array', action: 'none' });

  const report = (doc, path, field, qv, reason, action) => {
    issues.push({ doc, path, field, value: isQV(qv) ? qv.value : qv, quote: isQV(qv) ? qv.quote ?? null : null, reason, action });
  };
  const warn = (doc, path, list) => { for (const w of list || []) warnings.push({ doc, path, warning: w }); };

  list.forEach((d, di) => {
    const doc = byId.get(d?.doc);
    if (!doc) { issues.push({ doc: d?.doc ?? null, path: `documents[${di}]`, field: 'doc', reason: 'unknown_document_id', action: 'dropped' }); return; }
    const src = doc.text;
    (Array.isArray(d.bookings) ? d.bookings : []).forEach((b, bi) => {
      const P = `documents[${di}].bookings[${bi}]`;
      const out = {
        doc: doc.id,
        type: TYPES.includes(b?.type) ? b.type : 'other',
        status: b?.status === 'cancelled' ? 'cancelled' : 'confirmed',
        isChangeNotice: !!b?.isChangeNotice || d.docType === 'change',
        name: null, ref: null, events: [], prices: [], notes: [],
        droppedEvents: [], // events the model claimed but grounding rejected (used to flag change notices)
      };
      if (b?.name) {
        const r = checkVerbatimText(b.name, src);
        if (r.reason) { if (r.reason !== 'empty') report(doc.id, `${P}.name`, 'name', b.name, r.reason, 'dropped'); } else out.name = r.value;
      }
      if (b?.ref) {
        const r = checkRef(b.ref, src);
        if (r.reason) { if (r.reason !== 'empty') report(doc.id, `${P}.ref`, 'ref', b.ref, r.reason, 'dropped'); } else out.ref = r.value;
      }
      (Array.isArray(b?.events) ? b.events : []).forEach((ev, ei) => {
        const EP = `${P}.events[${ei}]`;
        const role = ROLES.includes(ev?.role) ? ev.role : null;
        if (!role) { report(doc.id, `${EP}.role`, 'role', ev?.role ?? null, 'unknown_role', 'dropped'); return; }
        const status = ['cancelled', 'superseded'].includes(ev?.status) ? ev.status : 'active';
        const e = { role, status, label: null, flightNo: null, place: null, date: null, time: null, doc: doc.id, unverified: [] };
        if (typeof ev?.label === 'string' && ev.label.trim()) {
          if (/\d/.test(ev.label.normalize('NFKC'))) warnings.push({ doc: doc.id, path: `${EP}.label`, warning: 'label_with_digits_ignored' });
          else e.label = ev.label.trim().slice(0, 40);
        }
        if (ev?.flightNo) {
          const r = checkFlightNo(ev.flightNo, src);
          if (r.reason) { if (r.reason !== 'empty') report(doc.id, `${EP}.flightNo`, 'flightNo', ev.flightNo, r.reason, 'dropped'); } else e.flightNo = r.value;
        }
        if (ev?.place) {
          const r = checkVerbatimText(ev.place, src);
          if (r.reason) { if (r.reason !== 'empty') report(doc.id, `${EP}.place`, 'place', ev.place, r.reason, 'dropped'); } else e.place = r.value;
        }
        const rd = checkDate(ev?.date, src, status, role);
        if (rd.reason) {
          report(doc.id, `${EP}.date`, 'date', ev?.date ?? null, rd.reason, 'event_dropped');
          out.droppedEvents.push({ role, status, flightNo: e.flightNo });
          return;
        }
        e.date = rd.value; warn(doc.id, `${EP}.date`, rd.warnings);
        if (ev?.time) {
          const rt = checkTime(ev.time, src, role, status);
          if (rt.reason) {
            if (rt.reason === 'empty') { /* no time given: date-only event */ }
            else if (opts.keepUnverified && rt.reason !== 'invalid_format' && canonTime(String(ev.time.value))) {
              e.time = canonTime(String(ev.time.value)); e.unverified.push('time');
              report(doc.id, `${EP}.time`, 'time', ev.time, rt.reason, 'marked_ai');
            } else {
              report(doc.id, `${EP}.time`, 'time', ev.time, rt.reason, 'event_dropped');
              out.droppedEvents.push({ role, status, flightNo: e.flightNo });
              return;
            }
          } else e.time = rt.value;
        }
        out.events.push(e);
      });
      (Array.isArray(b?.prices) ? b.prices : []).forEach((p, pi) => {
        const PP = `${P}.prices[${pi}]`;
        const r = checkPrice(p, src);
        if (r.reason) { report(doc.id, `${PP}.amount`, 'price', p?.amount ?? null, r.reason, 'dropped'); return; }
        warn(doc.id, PP, r.warnings);
        out.prices.push({
          kind: PRICE_KINDS.includes(p.kind) ? p.kind : 'total',
          label: typeof p.label === 'string' && !/\d/.test(p.label.normalize('NFKC')) ? p.label.trim().slice(0, 40) : null,
          amount: r.value.amount, currency: r.value.currency, doc: doc.id,
        });
      });
      (Array.isArray(b?.notes) ? b.notes : []).forEach((n, ni) => {
        const r = checkNote(typeof n === 'string' ? { value: n, quote: null } : n, src);
        if (r.reason) { report(doc.id, `${P}.notes[${ni}]`, 'note', n, r.reason, 'dropped'); return; }
        out.notes.push({ text: r.value, doc: doc.id });
      });
      bookings.push(out);
    });
  });
  return { bookings, issues, warnings };
}

export { compact };
