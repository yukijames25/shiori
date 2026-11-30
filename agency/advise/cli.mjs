#!/usr/bin/env node
// 使い方:
//   node agency/advise/cli.mjs trip.json [--profile profile.json] [--events events.json] [--reprompt] [--model NAME] > advised.json
//
// 標準出力：各日に「この日のメモ」を足した trip（そのまま render.mjs に渡せる）。
//           --advice-only を付けると、メモだけ（{days, dropped, meta}）を出す。
// 標準エラー：件数・要確認・トークン・費用のまとめ。
import fs from 'node:fs';
import { advise, mergeAdvice } from './advise.mjs';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const withValue = new Set(['--profile', '--events', '--model']);
const input = args.find((a, i) => !a.startsWith('--') && !withValue.has(args[i - 1]));
if (!input || flag('--help')) {
  console.error('usage: node agency/advise/cli.mjs <trip.json> [--profile profile.json] [--events events.json] [--reprompt] [--model NAME] [--advice-only] > advised.json');
  process.exit(input ? 0 : 2);
}
const read = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''));

try {
  const trip = read(input);
  const advice = await advise(trip, {
    profile: value('--profile') ? read(value('--profile')) : {},
    events: value('--events') ? read(value('--events')) : [],
    reprompt: flag('--reprompt'),
    model: value('--model'),
  });
  const notes = advice.days.flatMap(d => d.notes);
  console.error(`notes: ${notes.length} / needsCheck: ${notes.filter(n => n.needsCheck).length} / dropped: ${advice.dropped.length}`
    + ` / claude runs: ${advice.meta.runs} / tokens in ${advice.meta.usage.input + advice.meta.usage.cacheRead + advice.meta.usage.cacheCreate} out ${advice.meta.usage.output}`
    + ` / cost USD ${advice.meta.costUsd ?? 'n/a'}`);
  for (const d of advice.days) for (const n of d.notes) if (n.needsCheck)
    console.error(`  要確認 ${d.date} 「${n.title}」: ${n.unsupported.map(u => `${u.token} (${u.reason})`).join(', ')}`);
  process.stdout.write(JSON.stringify(flag('--advice-only') ? advice : mergeAdvice(trip, advice), null, 2) + '\n');
} catch (e) {
  console.error('advise failed: ' + e.message);
  process.exit(1);
}
