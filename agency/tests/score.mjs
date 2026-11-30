// Field-level scoring of an import fragment against agency/tests/answer_key.json.
// Used by the unit tests (fake engine) and by measure.mjs (real engine).

const canon = (s) => String(s ?? '').normalize('NFKC').replace(/[‐-―−]/g, '-').replace(/\s+/g, '').toUpperCase();
const isBookingSrc = (x) => x && x.src && x.src.kind === 'booking';

function candidates(fragment, exp) {
  const byRef = fragment.bookings.filter((b) => b.ref && canon(b.ref) === canon(exp.ref));
  const refless = fragment.bookings.filter((b) => !b.ref && (b.docs || []).some((d) => exp.docs.includes(d)));
  return [...byRef, ...refless];
}

function activeEvents(bookings) {
  return bookings.filter((b) => b.status !== 'cancelled').flatMap((b) => b.events.filter((e) => e.status === 'active').map((e) => ({ ...e, _b: b })));
}

export function score(fragment, key) {
  const res = { total: 0, correct: 0, missing: [], wrong: [], mustNotHits: [], extras: [], perBooking: [] };
  const matchedEvents = new Set();
  const fact = (ok, label, expected, got, verified) => {
    res.total++;
    if (ok) { res.correct++; return; }
    if (got === undefined) res.missing.push({ fact: label, expected });
    else res.wrong.push({ fact: label, expected, got, verified });
  };

  for (const exp of key.expected) {
    const before = res.correct; const beforeTotal = res.total;
    const cands = candidates(fragment, exp);
    const withRef = cands.filter((b) => b.ref);
    fact(withRef.length > 0, `${exp.ref}.ref`, exp.ref, withRef.length ? withRef[0].ref : undefined, true);
    const main = withRef[0] || cands[0];
    fact(main && main.type === exp.type, `${exp.ref}.type`, exp.type, main ? main.type : undefined, true);
    fact(main && main.status === exp.status, `${exp.ref}.status`, exp.status, main ? main.status : undefined, true);
    for (const p of exp.prices) {
      const all = cands.flatMap((b) => b.prices);
      const ok = all.some((x) => x.kind === p.kind && x.amount === p.amount && x.currency === p.currency && isBookingSrc(x));
      const same = all.filter((x) => x.kind === p.kind);
      fact(ok, `${exp.ref}.price.${p.kind}`, `${p.currency} ${p.amount}`, ok ? undefined : same.length ? same.map((x) => `${x.currency} ${x.amount}`).join(' | ') : undefined, same.some(isBookingSrc));
    }
    const evs = activeEvents(cands);
    for (const e of exp.events) {
      const label = `${exp.ref}.${e.role}${e.flightNo ? '.' + e.flightNo : ''}`;
      const hits = evs.filter((x) => x.role === e.role && (!e.flightNo || canon(x.flightNo) === canon(e.flightNo)));
      hits.forEach((h) => matchedEvents.add(h));
      if (!hits.length) { fact(false, `${label}.date`, e.date, undefined); fact(false, `${label}.time`, e.time, undefined); continue; }
      const best = hits.find((h) => h.date === e.date && h.time === e.time) || hits.find((h) => h.date === e.date) || hits[0];
      fact(best.date === e.date, `${label}.date`, e.date, best.date, isBookingSrc(best));
      fact(best.time === e.time, `${label}.time`, e.time, best.time, isBookingSrc(best));
      for (const h of hits) {
        if (h === best) continue;
        if (h.date !== e.date || h.time !== e.time) res.wrong.push({ fact: `${label} (duplicate active event)`, expected: `${e.date} ${e.time}`, got: `${h.date} ${h.time}`, verified: isBookingSrc(h) });
      }
    }
    res.perBooking.push({ ref: exp.ref, correct: res.correct - before, total: res.total - beforeTotal });
  }

  for (const m of key.mustNot) {
    let pool = fragment.bookings;
    if (m.ref) {
      const exp = key.expected.find((x) => x.ref === m.ref);
      pool = exp ? candidates(fragment, exp) : fragment.bookings.filter((b) => canon(b.ref) === canon(m.ref));
    }
    if (m.priceKind) {
      for (const p of pool.flatMap((b) => b.prices)) {
        if (p.kind === m.priceKind && (m.amount === undefined || p.amount === m.amount) && (m.currency === undefined || p.currency === m.currency) && isBookingSrc(p)) {
          res.mustNotHits.push({ ...m, got: `${p.kind} ${p.currency} ${p.amount}` });
        }
      }
      continue;
    }
    for (const e of activeEvents(pool)) {
      if (!isBookingSrc(e)) continue;
      if (m.roles && !m.roles.includes(e.role)) continue;
      if (m.date && e.date !== m.date) continue;
      if (m.time && e.time !== m.time) continue;
      res.mustNotHits.push({ ...m, got: `${e._b.ref ?? '(no ref)'} ${e.role} ${e.date} ${e.time}` });
    }
  }

  for (const e of activeEvents(fragment.bookings)) {
    if (!matchedEvents.has(e) && e.role !== 'cancel_deadline') {
      // matchedEvents holds copies from a different activeEvents() call; compare by identity fields
      const same = [...matchedEvents].some((x) => x._b === e._b && x.role === e.role && x.date === e.date && x.time === e.time && x.flightNo === e.flightNo);
      if (!same) res.extras.push(`${e._b.ref ?? '(no ref)'} ${e.role} ${e.date} ${e.time ?? ''} [${e.src.kind}]`);
    }
  }
  res.accuracy = res.total ? res.correct / res.total : 0;
  res.wrongVerified = res.wrong.filter((w) => w.verified).length + res.mustNotHits.length;
  return res;
}
