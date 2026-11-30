#!/usr/bin/env node
// node agency/import/cli.mjs <file1.txt> [file2.txt ...] > fragment.json
//
// Options:
//   --checked YYYY-MM-DD   date written into src.checked (default: today)
//   --keep-unverified      keep times that fail grounding, marked src.kind "ai" (default: drop them)
//   --raw                  include the model's raw extraction in report.raw
// Env:
//   SHIORI_CLAUDE_CMD      JSON array replacing the engine command (default: claude -p --output-format json ...)
//
// The fragment goes to stdout; a short summary of dropped values goes to stderr.

import fs from 'node:fs';
import path from 'node:path';
import { importDocuments } from './index.mjs';
import { isISODate } from './normalize.mjs';

function usage(code) {
  process.stderr.write('usage: node agency/import/cli.mjs [--checked YYYY-MM-DD] [--keep-unverified] [--raw] <file1.txt> [file2.txt ...]\n');
  process.exit(code);
}

const args = process.argv.slice(2);
const files = [];
const opts = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--checked') { opts.checked = args[++i]; if (!isISODate(opts.checked)) { process.stderr.write('--checked needs YYYY-MM-DD\n'); process.exit(2); } }
  else if (a === '--keep-unverified') opts.keepUnverified = true;
  else if (a === '--raw') opts.includeRaw = true;
  else if (a === '-h' || a === '--help') usage(0);
  else if (a.startsWith('--')) { process.stderr.write(`unknown option ${a}\n`); usage(2); }
  else files.push(a);
}
if (!files.length) usage(2);

const docs = [];
const ids = new Set();
for (const f of files) {
  let text;
  try { text = fs.readFileSync(f, 'utf8').replace(/^﻿/, ''); } catch (e) { process.stderr.write(`cannot read ${f}: ${e.message}\n`); process.exit(2); }
  let id = path.basename(f);
  for (let n = 2; ids.has(id); n++) id = `${path.basename(f)}#${n}`;
  ids.add(id);
  docs.push({ id, text });
}

try {
  const fragment = await importDocuments(docs, opts);
  process.stdout.write(JSON.stringify(fragment, null, 2) + '\n');
  const s = fragment.report.stats;
  process.stderr.write(`import: ${fragment.bookings.length} bookings, ${s.verifiedValues} verified values, ${s.ungrounded} ungrounded (${s.dropped} dropped, ${s.markedAi} marked ai), ${s.warnings} warnings\n`);
  for (const u of fragment.report.ungrounded) {
    process.stderr.write(`  - ${u.doc ?? '?'} ${u.field}=${JSON.stringify(u.value)}: ${u.reason} -> ${u.action}\n`);
  }
} catch (e) {
  process.stderr.write(`import failed: ${e.message}\n`);
  process.exit(1);
}
