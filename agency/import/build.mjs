// Turn grounded bookings into a schema fragment (see agency/SCHEMA.md):
//   { version, kind:"fragment", bookings:[...], days:[{date, sections:[flights, timeline]}], report }
// Display text is composed here by code from verified fields only; nothing the model
// wrote as free prose ends up next to a time or a price.

import { refInText } from './normalize.mjs';

const WD = ['日', '月', '火', '水', '木', '金', '土'];
const START_LIKE = new Set(['depart', 'arrive', 'pickup', 'start', 'checkin', 'deadline']);

const clone = (x) => JSON.parse(JSON.stringify(x));
const evKey = (e) => `${e.role}|${e.flightNo || ''}`;

/**
 * Merge bookings that share a verified booking number; change notices override earlier values.
 * If a booking lost its ref in grounding (e.g. the model misread it) but its own document
 * contains exactly one ref that another booking verified, that ref is recovered by code,
 * so a change notice still reaches the booking it changes.
 */
export function mergeBookings(bookings, warnings = [], docs = []) {
  const textOf = new Map(docs.map((d) => [d.id, d.text]));
  const known = [...new Set(bookings.map((b) => b.ref).filter(Boolean))];
  for (const b of bookings) {
    if (b.ref || !textOf.has(b.doc)) continue;
    const hits = known.filter((r) => refInText(r, textOf.get(b.doc)));
    if (hits.length === 1) {
      b.ref = hits[0];
      warnings.push({ doc: b.doc, path: 'booking.ref', warning: `ref_recovered_from_document:${hits[0]}` });
    }
  }
  const groups = new Map();
  bookings.forEach((b, i) => {
    const key = b.ref ? `ref:${b.ref}` : `doc:${b.doc}#${i}`;
    if (!b.ref && b.isChangeNotice) warnings.push({ doc: b.doc, path: 'booking', warning: 'change_notice_without_verified_ref_not_linked' });
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  });
  const merged = [];
  for (const b of bookings) linkDeadlinesToFlights(b, warnings);
  for (const list of groups.values()) {
    const ordered = [...list.filter((b) => !b.isChangeNotice), ...list.filter((b) => b.isChangeNotice)];
    const base = clone(ordered[0]);
    base.docs = [base.doc];
    base.history = [];
    for (const other of ordered.slice(1)) {
      if (!base.docs.includes(other.doc)) base.docs.push(other.doc);
      if (other.isChangeNotice) applyChange(base, other);
      else mergeSame(base, other, warnings);
    }
    if (ordered[0].isChangeNotice && ordered.length === 1) base.status = base.status === 'cancelled' ? 'cancelled' : 'changed';
    base.name = base.name || ordered.map((b) => b.name).find(Boolean) || null;
    if (base.type === 'other') base.type = ordered.map((b) => b.type).find((t) => t !== 'other') || 'other';
    delete base.isChangeNotice;
    merged.push(base);
  }
  return merged;
}

/**
 * A flight deadline line ("チェックイン締切は…9:50") often names no flight number. If the same
 * booking has exactly one departure with a verified flight number on that date, attach it.
 * This links two already-verified values; it does not create a new one.
 */
function linkDeadlinesToFlights(b, warnings) {
  if (b.type !== 'flight') return;
  for (const e of b.events) {
    if (e.role !== 'deadline' || e.flightNo || !e.date) continue;
    const deps = b.events.filter((x) => x.role === 'depart' && x.flightNo && x.date === e.date && x.status === 'active');
    if (deps.length === 1) {
      e.flightNo = deps[0].flightNo;
      warnings.push({ doc: b.doc, path: 'booking.events.deadline', warning: `flightNo_linked_from_same_day_departure:${e.flightNo}` });
    }
  }
}

function applyChange(base, ch) {
  const applied = new Set();
  for (const e of ch.events) {
    if (e.status === 'superseded') continue; // the old value quoted in the notice
    const target = base.events.find((x) => x.status === 'active' && evKey(x) === evKey(e));
    applied.add(evKey(e));
    if (e.status === 'cancelled') { if (target) target.status = 'cancelled'; continue; }
    if (target) {
      if (target.date !== e.date || target.time !== e.time) {
        base.history.push({ role: e.role, flightNo: e.flightNo || null,
          before: { date: target.date, time: target.time, doc: target.doc },
          after: { date: e.date, time: e.time, doc: e.doc } });
      }
      Object.assign(target, { date: e.date, time: e.time, doc: e.doc, unverified: e.unverified, place: e.place || target.place });
    } else base.events.push(clone(e));
  }
  // The notice says something changed but its new value failed grounding: the old value
  // must not stay "verified". Same if the notice yielded no usable change at all.
  const lost = (ch.droppedEvents || []).filter((d) => d.status === 'active' && !applied.has(evKey(d)));
  const flagAll = !applied.size && !ch.prices.length && !lost.length; // nothing usable and we do not know what changed
  for (const x of base.events) {
    if (x.status !== 'active') continue;
    const hit = flagAll || lost.some((d) => d.role === x.role && (!d.flightNo || !x.flightNo || d.flightNo === x.flightNo));
    if (hit && !x.changeUnconfirmed) { x.changeUnconfirmed = ch.doc; x.unverified = [...(x.unverified || []), 'change_notice_unconfirmed']; }
  }
  for (const p of ch.prices) {
    const i = base.prices.findIndex((x) => x.kind === p.kind);
    if (i >= 0) base.prices[i] = clone(p); else base.prices.push(clone(p));
  }
  base.notes.push(...clone(ch.notes));
  base.status = ch.status === 'cancelled' ? 'cancelled' : 'changed';
}

function mergeSame(base, other, warnings) {
  for (const e of other.events) {
    const target = base.events.find((x) => evKey(x) === evKey(e) && x.status === e.status);
    if (!target) { base.events.push(clone(e)); continue; }
    if (target.date !== e.date || target.time !== e.time) {
      warnings.push({ doc: other.doc, path: `booking ${base.ref}`, warning: `conflicting_${e.role}_kept_${target.doc}` });
    }
  }
  for (const p of other.prices) if (!base.prices.some((x) => x.kind === p.kind && x.amount === p.amount && x.currency === p.currency)) base.prices.push(clone(p));
  base.notes.push(...clone(other.notes));
}

// ---------------------------------------------------------------- display

const mdw = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${m}/${d}（${WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}）`; };
const fmtAmount = (p) => `${p.currency} ${p.amount.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(p.amount) ? 0 : 2 })}`;

function src(doc, checked, unverified, changeDoc = null) {
  if (changeDoc) return { kind: 'ai', ref: `${doc}（変更通知 ${changeDoc} の新しい値を原文で確認できず。要確認）`, checked };
  return unverified
    ? { kind: 'ai', ref: `${doc}（原文で確認できなかった値を含む）`, checked }
    : { kind: 'booking', ref: doc, checked };
}

function titleFor(b, e) {
  const name = b.name || '';
  const fl = e.flightNo || '';
  switch (e.role) {
    case 'depart': return [fl, e.place, '発'].filter(Boolean).join(' ');
    case 'arrive': return [fl, e.place, '着'].filter(Boolean).join(' ');
    case 'deadline': return b.type === 'flight' ? `搭乗手続きの締切${fl ? `（${fl}）` : ''}` : `締切${name ? `（${name}）` : ''}`;
    case 'checkin': return `チェックイン${name ? ` ${name}` : ''}`;
    case 'checkout': return `チェックアウト${name ? ` ${name}` : ''}`;
    case 'pickup': return `お迎え${name ? `（${name}）` : ''}`;
    case 'start': return b.type === 'restaurant' ? `${name || 'レストラン'} 予約` : b.type === 'ticket' ? `${name || '施設'} 入場` : `${name || '予定'} 開始`;
    case 'end': return `${name || '予定'} 終了`;
    default: return e.label || name || e.role;
  }
}

function noteFor(b, e) {
  const parts = [];
  if (b.ref) parts.push(`予約番号 ${b.ref}`);
  if (e.place && !['depart', 'arrive'].includes(e.role)) parts.push(e.place);
  const h = b.history.find((x) => x.role === e.role && (x.flightNo || '') === (e.flightNo || ''));
  if (h) parts.push(`変更：${h.before.time ?? '—'}（${h.before.doc}）→ ${h.after.time ?? '—'}（${h.after.doc}）`);
  if (e.changeUnconfirmed) parts.push(`変更通知（${e.changeUnconfirmed}）あり：新しい値を原文で確認できず。要確認`);
  else if (e.unverified?.length) parts.push('時刻は原文で確認できていない（未確認）');
  return parts.join(' / ');
}

/**
 * @param {object[]} merged  output of mergeBookings
 * @param {{checked:string}} opts
 */
export function buildFragment(merged, opts) {
  const checked = opts.checked;
  const days = new Map();
  const day = (date) => { if (!days.has(date)) days.set(date, { date, flights: [], timeline: [] }); return days.get(date); };

  const bookings = merged.map((b, i) => ({
    id: `bk${i + 1}`,
    type: b.type,
    status: b.status,
    name: b.name,
    ref: b.ref,
    docs: b.docs,
    events: b.events.map((e) => ({ role: e.role, status: e.status, flightNo: e.flightNo, place: e.place, date: e.date, time: e.time, src: src(e.doc, checked, e.unverified?.length, e.changeUnconfirmed) })),
    prices: b.prices.map((p) => ({ kind: p.kind, label: p.label, amount: p.amount, currency: p.currency, src: src(p.doc, checked, false) })),
    notes: b.notes.map((n) => ({ text: n.text, src: src(n.doc, checked, false) })),
    history: b.history,
    src: { kind: 'booking', ref: b.docs.join(', '), checked },
  }));

  for (const b of merged) {
    if (b.status === 'cancelled') continue;
    const active = b.events.filter((e) => e.status === 'active' && e.role !== 'cancel_deadline' && e.date);
    // flights section: one line per leg
    if (b.type === 'flight') {
      const legs = new Map();
      for (const e of active) {
        if (!['depart', 'arrive'].includes(e.role)) continue;
        const k = e.flightNo || '?';
        if (!legs.has(k)) legs.set(k, {});
        legs.get(k)[e.role] = e;
      }
      const ordered = [...legs.entries()].filter(([, l]) => l.depart).sort((a, b2) => (a[1].depart.date + (a[1].depart.time || '')).localeCompare(b2[1].depart.date + (b2[1].depart.time || '')));
      ordered.forEach(([fno, l], i) => {
        const tag = ordered.length === 1 ? 'フライト' : i === 0 ? '往路' : i === ordered.length - 1 ? '復路' : '乗継';
        const dep = l.depart, arr = l.arrive;
        const arrDate = arr && arr.date !== dep.date ? `${mdw(arr.date)} ` : '';
        const title = `**${fno === '?' ? '便名不明' : fno}** ${mdw(dep.date)} ${dep.place ? dep.place + ' ' : ''}**${dep.time || '時刻不明'}**` +
          (arr ? ` → ${arrDate}${arr.place ? arr.place + ' ' : ''}**${arr.time || '時刻不明'}**` : '');
        const unv = [dep, arr].some((x) => x && x.unverified?.length);
        const srcDoc = dep.doc === (arr?.doc ?? dep.doc) ? dep.doc : `${dep.doc}, ${arr.doc}`;
        day(dep.date).flights.push({ tag, title, note: b.ref ? `予約番号 ${b.ref}` : '', src: src(srcDoc, checked, unv, dep.changeUnconfirmed || arr?.changeUnconfirmed) });
      });
      if (b.ref && ordered.length) {
        const first = ordered[0][1].depart;
        day(first.date).flights.push({ tag: '予約', title: `${b.name || 'フライト'}／予約番号 **${b.ref}**`, note: '', src: src(b.docs.join(', '), checked, false) });
      }
    }
    for (const e of active) {
      if (!e.time) continue;
      day(e.date).timeline.push({ time: e.time, title: titleFor(b, e), note: noteFor(b, e), hi: START_LIKE.has(e.role), src: src(e.doc, checked, e.unverified?.length, e.changeUnconfirmed) });
    }
  }

  const outDays = [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => {
    const sections = [];
    if (d.flights.length) sections.push({ kind: 'flights', title: 'フライト（手配済み）', open: true, items: d.flights });
    if (d.timeline.length) {
      d.timeline.sort((a, b) => a.time.localeCompare(b.time));
      sections.push({ kind: 'timeline', title: '手配済みの予定', open: true, items: d.timeline });
    }
    return { date: d.date, sections };
  });
  return { bookings, days: outDays };
}
