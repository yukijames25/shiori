#!/usr/bin/env node
// Real-engine measurement (NOT part of run_tests.mjs; it calls the real `claude` CLI and costs money).
//
//   node agency/tests/measure.mjs <label>
//
// Imports all agency/tests/docs/*.txt in one engine call, scores the fragment against
// answer_key.json and writes agency/tests/results/<label>.json (raw model output included).
// Set SHIORI_CLAUDE_CMD to measure something else (e.g. the fake engine).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importDocuments, fragmentFromExtraction } from '../import/index.mjs';
import { validate } from '../validate.mjs';
import { score } from './score.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const label = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : `run_${Date.now()}`;
const DOCS_DIR = path.join(HERE, 'docs');
const key = JSON.parse(fs.readFileSync(path.join(HERE, 'answer_key.json'), 'utf8'));
const docs = fs.readdirSync(DOCS_DIR).filter((f) => f.endsWith('.txt')).sort().map((f) => ({ id: f, text: fs.readFileSync(path.join(DOCS_DIR, f), 'utf8') }));

/** Was a dropped value actually correct according to the answer key? (= a false rejection) */
function classifyDrops(issues) {
  return issues.map((u) => {
    const exps = key.expected.filter((e) => e.docs.includes(u.doc));
    let correctValue = false;
    const v = u.value;
    if (u.field === 'time') correctValue = exps.some((e) => e.events.some((x) => x.time === String(v).padStart(5, '0')));
    if (u.field === 'date') correctValue = exps.some((e) => e.events.some((x) => x.date === v));
    if (u.field === 'price') correctValue = exps.some((e) => e.prices.some((x) => x.amount === Number(v)));
    if (u.field === 'ref') correctValue = exps.some((e) => e.ref === String(v).normalize('NFKC').toUpperCase());
    return { ...u, valueAppearsInKey: correctValue };
  });
}

// --from results/<x>.json : re-run grounding/merge/scoring with the CURRENT code on a saved
// raw model output, without calling the engine again (used after code fixes; labelled as such).
const fromIdx = process.argv.indexOf('--from');
const t0 = Date.now();
let frag;
if (fromIdx > 0) {
  const saved = JSON.parse(fs.readFileSync(process.argv[fromIdx + 1], 'utf8'));
  frag = fragmentFromExtraction(saved.fragment.report.raw, docs, { checked: '2030-03-05' });
  frag.report.raw = saved.fragment.report.raw;
  frag.report.engine = [{ ...saved.fragment.report.engine[0], rescoredFrom: path.basename(process.argv[fromIdx + 1]), cost_usd: 0 }];
} else {
  frag = await importDocuments(docs, { checked: '2030-03-05', includeRaw: true });
}
const ms = Date.now() - t0;
const s = score(frag, key);
const v = validate(frag);
const drops = classifyDrops(frag.report.ungrounded);

const summary = {
  label,
  at: new Date().toISOString(),
  engine: frag.report.engine,
  wallMs: ms,
  facts: { total: s.total, correct: s.correct, accuracy: Number(s.accuracy.toFixed(3)) },
  missing: s.missing,
  wrong: s.wrong,
  mustNotHits: s.mustNotHits,
  wrongVerified: s.wrongVerified,
  extras: s.extras,
  ungrounded: drops,
  ungroundedCount: drops.length,
  ungroundedButValueInKey: drops.filter((d) => d.valueAppearsInKey).length,
  validate: { errors: v.errors.length, warnings: v.warnings.length },
  perBooking: s.perBooking,
};

fs.mkdirSync(path.join(HERE, 'results'), { recursive: true });
fs.writeFileSync(path.join(HERE, 'results', `${label}.json`), JSON.stringify({ summary, fragment: frag }, null, 2));

console.log(`${label}: ${s.correct}/${s.total} facts correct (${(s.accuracy * 100).toFixed(1)}%), wrong-but-verified ${s.wrongVerified}, ungrounded caught ${drops.length} (of which value appears in key: ${summary.ungroundedButValueInKey}), ${(ms / 1000).toFixed(1)} s, cost $${frag.report.engine.map((e) => e.cost_usd ?? 0).reduce((a, b) => a + b, 0).toFixed(3)}`);
for (const m of s.missing) console.log(`  missing  ${m.fact} (expected ${m.expected})`);
for (const w of s.wrong) console.log(`  WRONG    ${w.fact}: expected ${w.expected}, got ${w.got} ${w.verified ? '[VERIFIED]' : '[unverified]'}`);
for (const h of s.mustNotHits) console.log(`  MUST-NOT ${h.why}: ${h.got}`);
for (const d of drops) console.log(`  dropped  ${d.doc} ${d.field}=${JSON.stringify(d.value)} ${d.reason}${d.valueAppearsInKey ? '  <- value is in the key (possible false rejection)' : ''}`);
for (const e of s.extras) console.log(`  extra    ${e}`);
console.log(`  validate: ${v.errors.length} errors, ${v.warnings.length} warnings`);
