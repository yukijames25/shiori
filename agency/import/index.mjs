// Booking confirmations (plain text) -> schema fragment with grounded values.
//
//   import { importDocuments } from './agency/import/index.mjs';
//   const fragment = await importDocuments([{ id: 'flight.txt', text }], { checked: '2030-02-21' });
//
// Pipeline: prompt (prompt.mjs) -> headless Claude (claude.mjs) -> grounding in code
// (ground.mjs) -> merge by booking number + change notices -> fragment (build.mjs).

import { buildPrompt } from './prompt.mjs';
import { callEngine } from './claude.mjs';
import { groundExtraction } from './ground.mjs';
import { mergeBookings, buildFragment } from './build.mjs';

export { buildPrompt } from './prompt.mjs';
export { groundExtraction } from './ground.mjs';
export { mergeBookings, buildFragment } from './build.mjs';

const MAX_CHARS_PER_CALL = 60000;

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Split documents into batches that fit one engine call. */
export function batches(docs, max = MAX_CHARS_PER_CALL) {
  const out = []; let cur = []; let n = 0;
  for (const d of docs) {
    if (cur.length && n + d.text.length > max) { out.push(cur); cur = []; n = 0; }
    cur.push(d); n += d.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Grounding + merge + build, without calling the engine (used by tests and by importDocuments). */
export function fragmentFromExtraction(extraction, docs, opts = {}) {
  const checked = opts.checked || today();
  const g = groundExtraction(extraction, docs, opts);
  const merged = mergeBookings(g.bookings, g.warnings, docs);
  const { bookings, days } = buildFragment(merged, { checked });
  const valueCount = bookings.reduce((n, b) => n + (b.ref ? 1 : 0) + b.prices.length +
    b.events.reduce((m, e) => m + 1 + (e.time ? 1 : 0) + (e.flightNo ? 1 : 0), 0), 0);
  return {
    version: 1,
    kind: 'fragment',
    bookings,
    days,
    report: {
      checked,
      documents: docs.map((d) => ({ id: d.id, chars: d.text.length })),
      stats: {
        verifiedValues: valueCount,
        ungrounded: g.issues.length,
        dropped: g.issues.filter((i) => i.action !== 'marked_ai').length,
        markedAi: g.issues.filter((i) => i.action === 'marked_ai').length,
        warnings: g.warnings.length,
        changes: bookings.reduce((n, b) => n + b.history.length, 0),
      },
      ungrounded: g.issues,
      warnings: g.warnings,
    },
  };
}

/**
 * @param {{id:string,text:string}[]} docs
 * @param {{checked?:string, keepUnverified?:boolean, cmd?:string[], timeoutMs?:number}} opts
 */
export async function importDocuments(docs, opts = {}) {
  const all = { documents: [] };
  const engine = [];
  for (const batch of batches(docs)) {
    const res = await callEngine(buildPrompt(batch), opts);
    if (Array.isArray(res.data?.documents)) all.documents.push(...res.data.documents);
    engine.push({ docs: batch.map((d) => d.id), ...res.meta });
  }
  const fragment = fragmentFromExtraction(all, docs, opts);
  fragment.report.engine = engine;
  if (opts.includeRaw) fragment.report.raw = all;
  return fragment;
}
