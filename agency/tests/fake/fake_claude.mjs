#!/usr/bin/env node
// Fake extraction engine with the same I/O contract as `claude -p --output-format json`:
// reads the prompt on stdin, prints a {type:"result", result:"<text>"} envelope on stdout.
//
//   node fake_claude.mjs <canned.json> [--mode=ok|fenced|garbage|error|is_error]
//
// Only the canned documents whose ids appear in the prompt are returned, so batching works.

import fs from 'node:fs';

const [file, modeArg = '--mode=ok'] = process.argv.slice(2);
const mode = modeArg.replace('--mode=', '');

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', () => {
  if (mode === 'error') { process.stderr.write('fake engine: simulated crash\n'); process.exit(3); }
  const ids = new Set([...prompt.matchAll(/<document id="([^"]+)">/g)].map((m) => m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')));
  const canned = JSON.parse(fs.readFileSync(file, 'utf8'));
  const documents = canned.documents.filter((d) => ids.has(d.doc));
  let text = JSON.stringify({ documents });
  if (mode === 'fenced') text = 'Here is the extraction:\n```json\n' + JSON.stringify({ documents }, null, 2) + '\n```\n';
  if (mode === 'garbage') text = 'I could not find any bookings, sorry.';
  const envelope = { type: 'result', subtype: 'success', is_error: mode === 'is_error', result: mode === 'is_error' ? 'simulated API error' : text, total_cost_usd: 0, duration_ms: 1 };
  process.stdout.write(JSON.stringify(envelope));
});
